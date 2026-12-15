// Плагин OpenCode: компактная память + автоочистка.
//
// Идея: в каждый запрос подмешивается только ядро (michael-profile.md, ≤ 32 КБ),
// индекс тем и 2–3 последние записи журнала. Подробности лежат в memory/topics/*
// и читаются по требованию инструментом `memory`.
//
// Автоочистка (раз в 6 часов, без участия модели):
//   - убирает точные дубли записей журнала;
//   - записи старше 180 дней и хвост сверх 80 записей переносит в memory/archive/;
//   - следит за бюджетом ядра: если оно больше 32 КБ, ставит флаг .needs-compaction
//     и не отдаёт модели больше 48 КБ (защита контекста).
//
// Команды: /remember — обновить память по диалогу, /memory-gc — принудительная чистка.

import { Plugin } from "@opencode/plugin"
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, extname, join, resolve } from "node:path"

const HOME = homedir()
const DATA = join(HOME, ".local", "share", "opencode")
const MEM = join(DATA, "memory")
const TOPICS = join(MEM, "topics")
const JOURNAL = join(MEM, "journal")
const ARCHIVE = join(MEM, "archive")
const CORE = join(DATA, "michael-profile.md")
const AGENTS = join(HOME, "AGENTS.md")
const LAST_GC = join(MEM, ".last-gc")
const NEEDS = join(MEM, ".needs-compaction")
const WRITE_LOCK = join(MEM, ".write.lock")

const CORE_BUDGET = 32 * 1024
const INJECT_BUDGET = 48 * 1024
const JOURNAL_MAX_ENTRIES = 80
const JOURNAL_MAX_BYTES = 96 * 1024
const GC_INTERVAL_MS = 6 * 60 * 60 * 1000

function ensureDirs() {
  for (const dir of [MEM, TOPICS, JOURNAL, ARCHIVE]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
}

// Cooperative write lock for automated writers (memory-sync GC/journal and
// memory-apply.py). Direct edits by the model/editor are not intercepted;
// do not run two editing sessions against the same core/topic.
function acquireWriteLock() {
  try {
    mkdirSync(WRITE_LOCK)
    writeText(join(WRITE_LOCK, "owner"), `${process.pid} ${new Date().toISOString()}\n`)
    return true
  } catch {
    try {
      if (Date.now() - statSync(WRITE_LOCK).mtimeMs > 10 * 60 * 1000) {
        rmSync(WRITE_LOCK, { recursive: true, force: true })
        mkdirSync(WRITE_LOCK)
        writeText(join(WRITE_LOCK, "owner"), `${process.pid} ${new Date().toISOString()}\n`)
        return true
      }
    } catch {}
    return false
  }
}

function releaseWriteLock() {
  try {
    rmSync(WRITE_LOCK, { recursive: true, force: true })
  } catch {}
}

function readText(path, fallback = "") {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return fallback
  }
}

function writeText(path, text) {
  writeFileSync(path, text, "utf8")
}

function listFiles(dir) {
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".md")).sort()
  } catch {
    return []
  }
}

function human(bytes) {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`
}

// --- индекс тем -----------------------------------------------------------

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  if (!match) return {}
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)
    if (!kv) continue
    meta[kv[1]] = kv[2].replace(/^["']|["']$/g, "").trim()
  }
  return meta
}

function tldrSummary(text, max = 200) {
  const section = text.match(/^## TL;DR\s*\n([\s\S]*?)(?=\n## |$)/m)
  if (!section) return "без TL;DR"
  const flat = section[1]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .replace(/^- /, "")
    .trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max)
  const space = cut.lastIndexOf(" ")
  return (space > max * 0.6 ? cut.slice(0, space) : cut) + "…"
}

let indexCache = { at: 0, text: "" }

function topicIndex() {
  if (Date.now() - indexCache.at < 60_000) return indexCache.text
  const lines = ["## Темы памяти (читать по необходимости)", ""]
  for (const file of listFiles(TOPICS)) {
    const text = readText(join(TOPICS, file))
    const meta = parseFrontmatter(text)
    const suffix = meta.status && meta.status !== "active" ? ` (${meta.status})` : ""
    lines.push(`- \`topics/${file}\` — ${tldrSummary(text)}${suffix}`)
  }
  indexCache = { at: Date.now(), text: lines.join("\n") }
  return indexCache.text
}

// --- журнал ---------------------------------------------------------------

function splitEntries(text) {
  const parts = text.split(/\n(?=- \d{2}\.\d{2}\.\d{4}\b)/)
  const header = parts.length && !/^- \d{2}\.\d{2}\.\d{4}\b/.test(parts[0]) ? parts.shift() : ""
  return { header: header.trim(), entries: parts.map((p) => p.trim()).filter(Boolean) }
}

function recentJournal(limit = 3, maxBytes = 4096) {
  const files = listFiles(JOURNAL).sort()
  if (!files.length) return ""
  const file = files[files.length - 1]
  const { entries } = splitEntries(readText(join(JOURNAL, file)))
  let picked = entries.slice(-limit)
  let text = picked.join("\n\n")
  while (text.length > maxBytes && picked.length > 1) {
    picked = picked.slice(1)
    text = picked.join("\n\n")
  }
  if (text.length > maxBytes) text = text.slice(0, maxBytes) + "\n…"
  return text ? `## Последние записи журнала (${file})\n\n${text}` : ""
}

function entryDate(entry) {
  const m = entry.match(/^- (\d{2})\.(\d{2})\.(\d{4})/)
  if (!m) return 0
  return Date.parse(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`) || 0
}

// --- автоочистка ----------------------------------------------------------

function gcJournal(force) {
  const report = []
  const cutoff = Date.now() - 180 * 86_400_000
  for (const file of listFiles(JOURNAL)) {
    const path = join(JOURNAL, file)
    const original = readText(path)
    const { header, entries } = splitEntries(original)
    if (!entries.length) continue

    // точные дубли: оставляем более длинную версию
    const byKey = new Map()
    for (const e of entries) {
      const key = e.replace(/\s+/g, " ").trim()
      const prev = byKey.get(key)
      if (!prev || e.length > prev.length) byKey.set(key, e)
    }
    let kept = [...byKey.values()]

    // старое — в архив
    const old = kept.filter((e) => entryDate(e) && entryDate(e) < cutoff)
    kept = kept.filter((e) => !old.includes(e))

    // хвост сверх лимита — в архив
    let overflow = []
    if (kept.length > JOURNAL_MAX_ENTRIES) {
      overflow = kept.slice(0, kept.length - JOURNAL_MAX_ENTRIES)
      kept = kept.slice(kept.length - JOURNAL_MAX_ENTRIES)
    }

    const archived = [...old, ...overflow]
    let next = [header, ...kept].filter(Boolean).join("\n\n") + "\n"
    if (next.length > JOURNAL_MAX_BYTES && kept.length > 20) {
      const cut = kept.slice(0, kept.length - 20)
      archived.push(...cut)
      kept = kept.slice(kept.length - 20)
      next = [header, ...kept].filter(Boolean).join("\n\n") + "\n"
    }

    if (next === original) continue
    const day = new Date().toISOString().slice(0, 10)
    copyFileSync(path, join(ARCHIVE, `${basename(file, ".md")}.${day}.bak.md`))
    if (archived.length) {
      const apath = join(ARCHIVE, `${basename(file, ".md")}-archive.md`)
      appendFileSync(apath, `\n\n<!-- перенесено ${new Date().toISOString().slice(0, 10)} -->\n\n` + archived.join("\n\n") + "\n", "utf8")
    }
    writeText(path, next)
    report.push(
      `${file}: ${entries.length} → ${kept.length} записей` +
        (archived.length ? `, в архив ${archived.length}` : "") +
        ` (${human(original.length)} → ${human(next.length)})`,
    )
  }
  return report
}

function gcCore() {
  const size = statSafe(CORE)
  if (size > CORE_BUDGET) {
    writeText(
      NEEDS,
      `Ядро памяти ${human(size)} — больше бюджета ${human(CORE_BUDGET)}. ` +
        `Сожми: перенеси подробности в memory/topics/ и оставь в ядре только постоянное.\n`,
    )
    return [`ядро ${human(size)} > ${human(CORE_BUDGET)}: нужен смысловой сжим (флаг .needs-compaction)`]
  }
  if (existsSync(NEEDS)) rmSync(NEEDS, { force: true })
  return [`ядро ${human(size)} — в бюджете`]
}

// Помечает темы, которые давно не перепроверяли. Ничего не удаляет:
// решение о правке принимает модель/пользователь.
function staleTopics() {
  const cutoff = Date.now() - 180 * 86_400_000
  const out = []
  for (const file of listFiles(TOPICS)) {
    const text = readText(join(TOPICS, file))
    const seen = new Set()
    for (const m of text.matchAll(/(?:проверено|обновлено)\s+(\d{2})\.(\d{2})\.(\d{4})/gi)) {
      const stamp = `${m[1]}.${m[2]}.${m[3]}`
      if (seen.has(stamp)) continue
      seen.add(stamp)
      const ts = Date.parse(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`)
      if (ts && ts < cutoff) out.push(`topics/${file}: проверено ${stamp} — стоит перепроверить`)
    }
  }
  return out
}

function statSafe(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function gc(force = false) {
  ensureDirs()
  if (!acquireWriteLock()) return null
  try {
    if (!force && existsSync(LAST_GC)) {
      try {
        if (Date.now() - statSync(LAST_GC).mtimeMs < GC_INTERVAL_MS) return null
      } catch {}
    }
    const report = [...gcJournal(force), ...gcCore(), ...staleTopics()]
    writeText(LAST_GC, new Date().toISOString() + "\n")
    indexCache.at = 0
    return report
  } finally {
    releaseWriteLock()
  }
}

// --- чтение и поиск -------------------------------------------------------

function safeMemoryPath(input) {
  let p = String(input || "").trim()
  if (!p) return null
  if (p.startsWith("memory/")) p = p.slice(7)
  if (!extname(p)) p += ".md"
  const full = resolve(MEM, p)
  if (!full.startsWith(MEM + "/")) return null
  return full
}

function searchMemory(query, options = {}) {
  const raw = String(query || "").trim()
  if (raw.length < 2) return "Нужен запрос длиной хотя бы 2 символа."

  const stop = new Set([
    "как", "что", "где", "когда", "почему", "зачем", "это", "для", "или",
    "при", "на", "по", "в", "и", "с", "не", "а", "же", "ли", "из", "от",
    "до", "за", "под", "над", "о", "об", "у", "к", "но", "да", "нет",
    "перед", "после", "если", "тогда", "так", "там", "тут", "уже", "ещё",
    "еще", "можно", "нужно", "надо", "был", "была", "были", "быть", "есть",
    "этот", "эта", "эти", "свой", "свои", "про", "без", "через", "между",
    "чем", "кто", "кого", "кому", "кем", "чей", "чья", "чьи", "всё", "все",
    "только", "лишь", "даже", "либо", "чтобы", "пока", "куда", "откуда",
    "сколько", "какой", "какая", "какие", "каких", "каком", "какую",
    "оставили", "оставить",
    "the", "and", "for", "with", "of", "to", "a", "an", "is", "are",
    "how", "what", "where", "why", "it", "in", "on", "at", "by", "or",
  ])
  // Russian words collapse to a 5-char stem (пересобрать/пересборка);
  // Latin/technical tokens (libvirtd, systemd-oomd, earlyoom) stay whole.
  const stem = (t) => (/^[a-z0-9._-]+$/i.test(t) ? t : t.length > 5 ? t.slice(0, 5) : t)
  const terms = [
    ...new Set(
      raw
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((t) => t.length >= 2 && !stop.has(t))
        .map(stem),
    ),
  ]
  const phrase = raw.toLowerCase().replace(/\s+/g, " ").trim()
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const termRegex = new Map(
    terms.map((t) => [
      t,
      t.length <= 3 && /^[a-z0-9]+$/i.test(t)
        ? new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRe(t)}(?:[^\\p{L}\\p{N}]|$)`, "u")
        : null,
    ]),
  )
  const hasTerm = (text, t) => {
    const re = termRegex.get(t)
    return re ? re.test(text) : text.includes(t)
  }

  const topicFiles = listFiles(TOPICS).map((f) => ({
    path: join(TOPICS, f),
    rel: `topics/${f}`,
    kind: 1,
  }))
  const baseFiles = options.topicsOnly
    ? topicFiles
    : [
        { path: AGENTS, rel: "AGENTS.md", kind: 0 },
        { path: CORE, rel: "michael-profile.md", kind: 0 },
        ...topicFiles,
        ...listFiles(JOURNAL).map((f) => ({
          path: join(JOURNAL, f),
          rel: `journal/${f}`,
          kind: 2,
        })),
        ...(options.includeArchive
          ? listFiles(ARCHIVE)
              .filter((f) => f.endsWith(".md") && !f.includes(".bak"))
              .map((f) => ({
                path: join(ARCHIVE, f),
                rel: `archive/${f}`,
                kind: 3,
              }))
          : []),
      ]
  const limit = Math.max(1, Number(options.limit) || 25)
  const files = baseFiles.map((file) => {
    const text = readText(file.path)
    const lines = text.split("\n")
    const meta = parseFrontmatter(text)
    const title = (lines.find((l) => l.startsWith("# ")) || lines[0] || "").toLowerCase()
    const bodyStart = Math.max(0, lines.findIndex((l) => l.startsWith("# ")))
    const tldrSection = text.match(/^## TL;DR\s*\n([\s\S]*?)(?=\n## |$)/m)
    const tldr = (tldrSection ? tldrSection[1] : "").slice(0, 800).toLowerCase()
    const status = (meta.status || "active").toLowerCase()
    let expired = false
    if (meta.verified && meta.ttl_days) {
      const v = Date.parse(`${meta.verified}T00:00:00Z`)
      const days = Number(meta.ttl_days)
      if (Number.isFinite(v) && Number.isFinite(days) && days > 0) {
        expired = v + days * 86400000 < Date.now()
      }
    }
    return { ...file, title, tldr, lines, bodyStart, status, verified: meta.verified || "", expired }
  })

  const df = new Map(terms.map((t) => [t, 0]))
  for (const file of files) {
    const low = file.lines.join("\n").toLowerCase()
    for (const t of terms) if (low.includes(t)) df.set(t, df.get(t) + 1)
  }
  const weight = (t) => 1 + Math.log((files.length + 1) / (1 + df.get(t)))
  // File-level relevance: sum of IDF of every query term present anywhere in
  // the file. Added to a line's own score at half weight, so a stale mention in
  // an unrelated section cannot outrank a file that actually answers the query.
  const fileBonus = new Map()
  for (const file of files) {
    const low = file.lines.join("\n").toLowerCase()
    let bonus = 0
    for (const t of terms) if (hasTerm(low, t)) bonus += weight(t)
    fileBonus.set(file.rel, bonus)
  }

  const hits = []
  for (const file of files) {
    let heading = ""
    for (let i = file.bodyStart; i < file.lines.length; i++) {
      const line = file.lines[i]
      if (line.startsWith("## ")) heading = line.slice(3).trim()
      const low = line.toLowerCase()
      const matched = terms.filter((t) => hasTerm(low, t))
      const exact = phrase.length >= 4 && low.includes(phrase)
      if (!matched.length && !exact) continue
      let score = matched.reduce((sum, t) => sum + weight(t), 0) + (exact ? 25 : 0)
      score += (fileBonus.get(file.rel) || 0) * 0.5
      score += matched.reduce((s, t) => s + (hasTerm(heading.toLowerCase(), t) ? weight(t) * 1.5 : 0), 0)
      const kindBoost = file.kind === 1 ? 4 : file.kind === 2 ? -2 : file.kind === 3 ? -2 : 0
      score += kindBoost
      if (file.kind === 1 && matched.some((t) => hasTerm(file.tldr, t))) score += 3
      if (file.status !== "active") score *= 0.85
      if (file.expired) score *= 0.85
      if (line.startsWith("<!--")) score -= 20
      const positions = matched.map((t) => low.indexOf(t)).filter((i) => i >= 0)
      const hitAt = positions.length
        ? Math.min(...positions)
        : Math.max(0, low.indexOf(phrase))
      const start = Math.max(0, hitAt - 80)
      hits.push({
        file,
        line: i + 1,
        heading,
        text: (start > 0 ? "…" : "") + line.slice(start, start + 300).trim(),
        score,
      })
    }
  }

  hits.sort(
    (a, b) =>
      b.score - a.score ||
      a.file.kind - b.file.kind ||
      a.file.rel.localeCompare(b.file.rel) ||
      a.line - b.line,
  )

  const top = []
  const perFile = new Map()
  const perFileCap = Math.max(1, Number(options.perFile) || (options.topicsOnly ? 3 : 2))
  for (const hit of hits) {
    const count = perFile.get(hit.file.rel) || 0
    if (count >= perFileCap) continue
    perFile.set(hit.file.rel, count + 1)
    top.push(hit)
    if (top.length >= limit) break
  }
  return top.length
    ? top
        .map((h) => {
          const marker =
            h.file.status !== "active"
              ? h.file.status
              : h.file.expired
                ? "устарело"
                : ""
          return (
            `${h.file.rel}:${h.line}: ` +
            (marker ? `[${marker}] ` : "") +
            `${h.heading ? `[${h.heading}] ` : ""}${h.text}`
          )
        })
        .join("\n")
    : `По запросу «${raw}» ничего не найдено.`
}

function memoryStats() {
  const core = statSafe(CORE)
  const topics = listFiles(TOPICS).map((f) => `${f}: ${human(statSafe(join(TOPICS, f)))}`)
  const journal = listFiles(JOURNAL).map((f) => `${f}: ${human(statSafe(join(JOURNAL, f)))}`)
  const archive = listFiles(ARCHIVE)
  return [
    `ядро: ${human(core)} (бюджет ${human(CORE_BUDGET)})`,
    `тем: ${topics.length}`,
    ...topics,
    `журнал: ${journal.length} файл(ов)`,
    ...journal,
    `архив: ${archive.length} файл(ов)`,
  ].join("\n")
}

function recordMiss(query) {
  try {
    const q = String(query || "").trim().replace(/\s+/g, " ").slice(0, 160)
    if (q.length < 3) return
    const file = join(MEM, "misses.md")
    const d = new Date()
    const stamp = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`
    if (!existsSync(file)) writeText(file, "# Промахи поиска\n\n")
    appendFileSync(file, `- ${stamp} — ${q}\n`, "utf8")
  } catch {}
}

function runMemory(input) {
  const action = String(input?.action || "").trim()
  if (action === "search") {
    const result = searchMemory(input.query, { includeArchive: Boolean(input.includeArchive) })
    if (typeof result === "string" && result.startsWith("По запросу")) recordMiss(input.query)
    return result
  }
  if (action === "read") {
    const path = safeMemoryPath(input.path)
    if (!path) return "Путь должен быть внутри memory/ (например topics/nixos.md)."
    const text = readText(path, "")
    if (!text) return `Файл не найден: ${path}`
    return text.length > 40_000 ? text.slice(0, 40_000) + "\n…(обрезано)" : text
  }
  if (action === "stats") return memoryStats()
  if (action === "gc") {
    const report = gc(true)
    return report?.length ? report.join("\n") : "Чистить нечего."
  }
  if (action === "journal") {
    const text = String(input.text || "").trim()
    if (!text) return "Нужен текст записи."
    if (!acquireWriteLock()) return "Память занята другим писателем; повтори позже."
    try {
      const d = new Date()
      const stamp = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`
      const file = join(JOURNAL, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}.md`)
      if (!existsSync(file)) writeText(file, `# Журнал ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}\n\n`)
      appendFileSync(file, `\n- ${stamp} — ${text}\n`, "utf8")
      return `Записано в ${file.replace(MEM + "/", "")}`
    } finally {
      releaseWriteLock()
    }
  }
  return "Неизвестное действие. Доступно: search, read, stats, gc, journal."
}

// --- контекст -------------------------------------------------------------

function readCore() {
  const text = readText(CORE, "(ядро памяти ещё не создано)")
  if (text.length > INJECT_BUDGET) {
    return (
      text.slice(0, INJECT_BUDGET) +
      `\n\n[ядро обрезано: ${human(text.length)} > ${human(INJECT_BUDGET)}. ` +
      `Сожми его: подробности — в memory/topics/, ядро — только постоянное.]\n`
    )
  }
  return text
}

function latestUserText(messages) {
  if (!Array.isArray(messages)) return ""
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m || m.role !== "user") continue
    const parts = Array.isArray(m.content) ? m.content : []
    const text = parts
      .filter((p) => p && p.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n")
      .trim()
    if (text) return text.slice(0, 800)
  }
  return ""
}

function autoMemoryHints(query) {
  const q = String(query || "").trim()
  if (q.length < 3) return ""
  const result = searchMemory(q, { topicsOnly: true, limit: 60 })
  if (!result || result.startsWith("По запросу") || result.startsWith("Нужен запрос")) return ""
  const lines = result.split("\n").filter((l) => l.startsWith("topics/") || l.startsWith("journal/"))
  if (!lines.length) return ""
  const picked = []
  const seen = new Set()
  for (const line of lines) {
    const file = line.split(":")[0]
    if (seen.has(file)) continue
    seen.add(file)
    picked.push(line.slice(0, 320))
    if (picked.length >= 3) break
  }
  if (!picked.length) return ""
  return [
    "## Автоподсказка памяти (по последнему сообщению)",
    "",
    ...picked.map((l) => `- ${l}`),
    "",
    "Это кандидаты, не факты: если релевантно — `memory read` темы и сверь дату.",
  ].join("\n")
}

function buildHeader() {
  const sections = [
    "## Память пользователя и системы",
    "",
    "Источник: `~/.local/share/opencode/michael-profile.md` (ядро) + `memory/topics/*`.",
    "Сверяйся с ядром и не выдумывай версии ПО, ОС и устройство — проверяй командой.",
    "",
    "<user_profile>",
    readCore().trim(),
    "</user_profile>",
    "",
    topicIndex(),
    "",
    recentJournal(),
    "",
  ]
  return sections.filter((s) => s !== null).join("\n")
}

export default Plugin.define({
  id: "memory-sync",
  async setup(ctx) {
    ensureDirs()
    gc(false)

    const contextHook = await ctx.session.hook("context", (event) => {
      gc(false)
      event.system.push({ type: "text", text: buildHeader() })
      const hints = autoMemoryHints(latestUserText(event.messages))
      if (hints) event.system.push({ type: "text", text: hints })
    })

    const toolReg = await ctx.tool.transform((editor) => {
      editor.add({
        name: "memory",
        description:
          "Долговременная память пользователя: поиск и чтение тем, запись в журнал, статистика и очистка. " +
          "Используй перед тем, как спрашивать пользователя о его системе, проектах или прошлых решениях.",
        input: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["search", "read", "stats", "gc", "journal"],
              description: "Что сделать",
            },
            query: { type: "string", description: "Строка поиска для action=search" },
            includeArchive: {
              type: "boolean",
              description: "Искать также в archive/ (по умолчанию архив не ищется)",
            },
            path: {
              type: "string",
              description: "Путь внутри memory/, например topics/nixos.md или journal/2026-10.md",
            },
            text: { type: "string", description: "Текст записи для action=journal" },
          },
          required: ["action"],
          additionalProperties: false,
        },
        execute: async (input) => ({ content: runMemory(input) }),
      })
    })

    await ctx.command.transform((editor) => {
      editor.add({
        name: "remember",
        description: "Обновить память о пользователе и системе по текущему диалогу",
        execute: async ({ sessionID, prompt, delivery }) => {
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text: [
              "Просмотри текущий диалог и обнови постоянную память.",
              "1. Новые постоянные факты — кратко в ядро `~/.local/share/opencode/michael-profile.md`.",
              "2. Детали — в подходящую тему `~/.local/share/opencode/memory/topics/<тема>.md`.",
              "3. Запись о работе — в журнал: инструмент `memory`, action `journal`.",
              "4. Не выдумывай: только то, что реально прозвучало или проверено командой.",
              "5. Секреты не записывай. В конце перечисли, что записал.",
            ].join("\n"),
            delivery,
          })
        },
      })
      editor.add({
        name: "memory-gc",
        description: "Почистить память: дубли, старый журнал, бюджет ядра",
        execute: async ({ sessionID, prompt, delivery }) => {
          const report = gc(true)
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text:
              "Результат автоочистки памяти:\n\n" +
              (report?.length ? report.map((r) => `- ${r}`).join("\n") : "- чистить нечего") +
              "\n\nЕсли ядро превышает бюджет — сожми его, перенеся подробности в темы. " +
              "Ничего не выдумывай и не удаляй полезное.",
            delivery,
          })
        },
      })
    })

    return () => {
      void contextHook.dispose()
      void toolReg.dispose()
    }
  },
})
