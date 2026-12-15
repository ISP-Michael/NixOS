// OpenCode v2 plugin: минимальный «Computer Use» мост для Hyprland/Wayland.
//
// Всё только по вызову инструмента: никаких фоновых watcher'ов, опроса окон
// и переключения рабочих столов. Наблюдение (state/screenshot) — read-only;
// синтетический ввод и запуск требуют confirm: true, а при активном окне на
// активном столе — ещё allowActive: true (плюс permission assert, если API
// его предоставляет). Скриншоты отправляют экран в API модели — только явно.

import { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs"
import { basename, join } from "node:path"

const TMP_DIR = "/tmp/opencode"
const SHOT_MAX = 8
const SHOT_TTL_MS = 60 * 60 * 1000
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const DOTOOL_MISSING =
  "dotool не найден в PATH (пакет добавлен в конфиг, но до пересборки/ребута может отсутствовать). Действие мышью не выполнено."

const MUTATING_ACTIONS = new Set([
  "desktop.click",
  "desktop.type",
  "desktop.key",
  "desktop.launch",
  "desktop.move",
  "desktop.scroll",
])

// --- процесс и PATH --------------------------------------------------------

function findInPath(name) {
  const dirs = String(process.env.PATH || "").split(":").filter(Boolean)
  for (const dir of dirs) {
    const full = join(dir, name)
    try {
      accessSync(full, constants.X_OK)
      return full
    } catch {}
  }
  return null
}

function requireTool(name) {
  const path = findInPath(name)
  if (!path) throw new Error(`${name} не найден в PATH`)
  return path
}

function sessionEnv() {
  const env = { ...process.env }
  if (!env.XDG_RUNTIME_DIR) env.XDG_RUNTIME_DIR = `/run/user/${process.getuid?.() ?? 1000}`
  try {
    if (!env.HYPRLAND_INSTANCE_SIGNATURE) {
      const hypr = readdirSync(join(env.XDG_RUNTIME_DIR, "hypr")).filter(Boolean).sort()[0]
      if (hypr) env.HYPRLAND_INSTANCE_SIGNATURE = hypr
    }
  } catch {}
  try {
    if (!env.WAYLAND_DISPLAY) {
      const wl = readdirSync(env.XDG_RUNTIME_DIR).find((n) => /^wayland-\d+$/.test(n))
      if (wl) env.WAYLAND_DISPLAY = wl
    }
  } catch {}
  return env
}

function runCmd(cmd, args, options = {}) {
  const { input, timeout = 5000, signal, maxBytes = 4 * 1024 * 1024 } = options
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(cmd, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: sessionEnv(),
        shell: false,
      })
    } catch (error) {
      reject(error)
      return
    }

    let stdout = ""
    let stderr = ""
    let outBytes = 0
    let settled = false
    let timer

    const cleanup = () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const kill = () => {
      try {
        child.kill("SIGKILL")
      } catch {}
    }
    const onAbort = () => {
      kill()
      finish(reject, new Error("действие отменено"))
    }

    timer = setTimeout(() => {
      kill()
      finish(reject, new Error(`${basename(cmd)}: таймаут ${timeout} мс`))
    }, timeout)

    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })
    }

    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      outBytes += Buffer.byteLength(chunk)
      if (outBytes > maxBytes) {
        kill()
        finish(reject, new Error(`${basename(cmd)}: слишком большой вывод (> ${maxBytes} байт)`))
        return
      }
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 16_000) stderr += chunk
    })
    child.stdin.on("error", () => {})
    child.on("error", (error) => finish(reject, new Error(`${basename(cmd)}: ${error.message}`)))
    child.on("close", (code, sig) => {
      if (code === 0) {
        finish(resolve, { stdout, stderr })
        return
      }
      const detail = (stderr || stdout).trim().slice(0, 600)
      finish(
        reject,
        new Error(
          `${basename(cmd)} завершился с ошибкой (${sig || code})${detail ? `: ${detail}` : ""}`,
        ),
      )
    })

    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

// --- Hyprland: чтение состояния -------------------------------------------

async function hyprJson(command, signal) {
  const hyprctl = requireTool("hyprctl")
  const { stdout } = await runCmd(hyprctl, ["-j", command], { timeout: 3000, signal })
  const text = stdout.trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`hyprctl -j ${command}: некорректный JSON`)
  }
}

async function readState(signal) {
  const [monitors, workspaces, clients, activeRaw] = await Promise.all([
    hyprJson("monitors", signal),
    hyprJson("workspaces", signal),
    hyprJson("clients", signal),
    hyprJson("activewindow", signal).catch(() => null),
  ])

  const monitorList = Array.isArray(monitors) ? monitors.filter((m) => m && !m.disabled) : []
  const workspaceList = Array.isArray(workspaces) ? workspaces : []
  const clientList = Array.isArray(clients) ? clients : []
  const activeWindow = activeRaw && activeRaw.address ? activeRaw : null
  const focusedMonitor = monitorList.find((m) => m.focused) || monitorList[0] || null
  if (!focusedMonitor) {
    throw new Error("Hyprland: нет активного монитора (Hyprland не запущен или hyprctl не отвечает?)")
  }

  const activeWorkspaceId = focusedMonitor.activeWorkspace?.id ?? activeWindow?.workspace?.id ?? null
  const visibleWorkspaceIds = new Set()
  if (activeWorkspaceId !== undefined && activeWorkspaceId !== null) {
    visibleWorkspaceIds.add(activeWorkspaceId)
  }
  if (activeWindow?.workspace?.id !== undefined) visibleWorkspaceIds.add(activeWindow.workspace.id)

  return {
    monitors: monitorList,
    workspaces: workspaceList,
    clients: clientList,
    activeWindow,
    focusedMonitor,
    activeWorkspaceId,
    activeWorkspaceName: focusedMonitor.activeWorkspace?.name ?? String(activeWorkspaceId ?? "?"),
    visibleWorkspaceIds,
    screen: {
      x: focusedMonitor.x ?? 0,
      y: focusedMonitor.y ?? 0,
      width: focusedMonitor.width,
      height: focusedMonitor.height,
    },
  }
}

// --- форматирование --------------------------------------------------------

function oneLine(text, max = 100) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
}

function wsLabel(ws) {
  if (!ws) return "?"
  return ws.name ?? String(ws.id ?? "?")
}

function formatGeometry(client) {
  const at = Array.isArray(client.at) ? client.at : [0, 0]
  const size = Array.isArray(client.size) ? client.size : [0, 0]
  return `${size[0]}x${size[1]}+${at[0]}+${at[1]}`
}

function sortClients(clients, activeWorkspaceId) {
  return [...clients].sort((a, b) => {
    const aa = a.workspace?.id === activeWorkspaceId ? 0 : 1
    const bb = b.workspace?.id === activeWorkspaceId ? 0 : 1
    if (aa !== bb) return aa - bb
    const an = Number(a.workspace?.id)
    const bn = Number(b.workspace?.id)
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn
    const al = String(a.workspace?.name ?? a.workspace?.id ?? "")
    const bl = String(b.workspace?.name ?? b.workspace?.id ?? "")
    if (al !== bl) return al.localeCompare(bl)
    return (a.focusHistoryID ?? 999) - (b.focusHistoryID ?? 999)
  })
}

function describeWindow(client, state) {
  const active = state.activeWindow?.address === client.address ? " ACTIVE" : ""
  const flags = []
  if (client.floating) flags.push("floating")
  if (client.fullscreen) flags.push("fullscreen")
  if (client.hidden) flags.push("hidden")
  if (client.mapped === false) flags.push("unmapped")
  return (
    `ws${wsLabel(client.workspace)} ${client.address} ${client.class || "?"} ` +
    `«${oneLine(client.title, 80)}» ${formatGeometry(client)}` +
    `${flags.length ? ` [${flags.join(",")}]` : ""}${active}`
  )
}

function formatState(state, cursor, limit) {
  const lines = []
  const monitors = state.monitors
    .map(
      (m) =>
        `${m.name} ${m.width}x${m.height}+${m.x ?? 0}+${m.y ?? 0} scale=${m.scale ?? 1}` +
        `${m.focused ? " focused" : ""}`,
    )
    .join("; ")
  lines.push(`Мониторы: ${monitors}`)
  lines.push(
    `Активный воркспейс: ${state.activeWorkspaceName} (id=${state.activeWorkspaceId}); ` +
      `курсор: ${cursor || "неизвестно"}`,
  )

  const tools = ["hyprctl", "dotool", "wtype", "grim", "magick"]
    .map((name) => `${name}=${findInPath(name) ? "да" : "НЕТ"}`)
    .join(", ")
  lines.push(`Инструменты: ${tools}`)
  if (!findInPath("dotool")) {
    lines.push(
      "Внимание: dotool не в PATH — desktop_click/move/scroll сейчас вернут ошибку " +
        "(появится после пересборки/ребута).",
    )
  }

  if (state.activeWindow) {
    const w = state.activeWindow
    lines.push(
      `Активное окно: ${w.address} class=${w.class || "?"} ws=${wsLabel(w.workspace)} ` +
        `${formatGeometry(w)} pid=${w.pid ?? "?"} «${oneLine(w.title, 100)}»`,
    )
  } else {
    lines.push("Активное окно: нет")
  }

  const wsLines = state.workspaces.map(
    (w) =>
      `${w.name ?? w.id}${w.id === state.activeWorkspaceId ? " (active)" : ""}: ` +
      `${w.windows ?? 0} окн.${w.hasfullscreen ? " [fullscreen]" : ""}`,
  )
  lines.push(`Воркспейсы: ${wsLines.length ? wsLines.join("; ") : "нет"}`)

  const sorted = sortClients(state.clients, state.activeWorkspaceId)
  const shown = sorted.slice(0, limit)
  lines.push(`Окна (всего ${sorted.length}, показано ${shown.length}):`)
  for (const client of shown) lines.push(`- ${describeWindow(client, state)}`)
  if (sorted.length > shown.length) {
    lines.push(`… ещё ${sorted.length - shown.length} (увеличь limit, макс 100)`)
  }
  return lines.join("\n")
}

// --- окна, точки, guard'ы --------------------------------------------------

function windowCandidates(clients) {
  return clients
    .slice(0, 8)
    .map(
      (c) =>
        `${c.address} ws${wsLabel(c.workspace)} ${c.class || "?"} «${oneLine(c.title, 40)}»`,
    )
    .join("; ")
}

function matchWindow(clients, selector) {
  const raw = String(selector ?? "").trim()
  if (!raw) throw new Error("Пустой селектор окна")
  const lower = raw.toLowerCase()
  let matches = []

  if (raw.startsWith("class:")) {
    const value = raw.slice(6).trim().toLowerCase()
    matches = clients.filter((c) => String(c.class || "").toLowerCase() === value)
  } else if (raw.startsWith("title:")) {
    const value = raw.slice(6).trim().toLowerCase()
    matches = clients.filter((c) => String(c.title || "").toLowerCase().includes(value))
  } else if (raw.startsWith("0x")) {
    matches = clients.filter((c) => String(c.address || "").toLowerCase() === lower)
  } else if (/^\d+$/.test(raw)) {
    matches = clients.filter((c) => String(c.pid) === raw)
  } else {
    matches = clients.filter(
      (c) =>
        String(c.class || "").toLowerCase() === lower ||
        String(c.title || "").toLowerCase().includes(lower),
    )
  }

  if (matches.length === 1) return matches[0]
  if (matches.length === 0) {
    const list = windowCandidates(clients)
    throw new Error(`Окно «${raw}» не найдено.${list ? ` Окна: ${list}` : " Список окон пуст."}`)
  }
  throw new Error(
    `Окно «${raw}» неоднозначно (${matches.length}): ${windowCandidates(matches)}. ` +
      "Укажи точный адрес 0x...",
  )
}

function ensureWindowOnActive(state, client) {
  if (client.mapped === false) {
    throw new Error(`Окно ${client.address} (${client.class || "?"}) не отображено (mapped=false)`)
  }
  if (client.hidden) {
    throw new Error(`Окно ${client.address} (${client.class || "?"}) скрыто (hidden=true)`)
  }
  const wsId = client.workspace?.id
  if (!state.visibleWorkspaceIds.has(wsId)) {
    throw new Error(
      `Окно ${client.address} (${client.class || "?"}) на workspace ${wsLabel(client.workspace)}, ` +
        `активный — ${state.activeWorkspaceName}. Wayland/dotool не умеет ввод/снимок в фоновое окно ` +
        "без переключения стола; стол не переключаю.",
    )
  }
  return client
}

function validateScreenPoint(state, x, y) {
  const s = state.screen
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new Error("x и y должны быть целыми числами (логические пиксели экрана)")
  }
  if (x < s.x || y < s.y || x >= s.x + s.width || y >= s.y + s.height) {
    throw new Error(
      `Точка (${x},${y}) вне активного монитора ${state.focusedMonitor.name} ` +
        `${s.width}x${s.height}+${s.x}+${s.y}`,
    )
  }
  return { x, y }
}

function resolvePoint(state, input) {
  const hasX = input.x !== undefined || input.y !== undefined
  const hasWindow = input.window !== undefined && input.window !== ""
  if (hasX && hasWindow) throw new Error("Укажи либо x/y, либо window, не оба сразу")
  if (hasX) {
    if (input.x === undefined || input.y === undefined) throw new Error("Нужны оба поля x и y")
    const { x, y } = validateScreenPoint(state, input.x, input.y)
    return { x, y, source: "экран", client: null }
  }
  if (hasWindow) {
    const client = ensureWindowOnActive(state, matchWindow(state.clients, input.window))
    const at = Array.isArray(client.at) ? client.at : [0, 0]
    const size = Array.isArray(client.size) ? client.size : [0, 0]
    if (size[0] <= 0 || size[1] <= 0) {
      throw new Error(`У окна ${client.address} нулевой размер`)
    }
    const x = Math.floor(at[0] + size[0] / 2)
    const y = Math.floor(at[1] + size[1] / 2)
    const point = validateScreenPoint(state, x, y)
    return {
      ...point,
      source: `центр окна ${client.address} ${client.class || "?"} «${oneLine(client.title, 40)}»`,
      client,
    }
  }
  throw new Error("Нужны координаты x и y или селектор window")
}

function activeGuard(state) {
  const aw = state.activeWindow
  const activeClients = state.clients.filter(
    (c) =>
      c.mapped !== false &&
      !c.hidden &&
      state.visibleWorkspaceIds.has(c.workspace?.id),
  )
  if (!aw && activeClients.length === 0) return null
  const who = aw || activeClients[0]
  const label =
    `${who.class || "?"} («${oneLine(who.title, 60)}») на workspace ${wsLabel(who.workspace)} ` +
    `(${who.address})`
  return (
    `На активном столе сейчас ${label}. Синтетический ввод может уйти в это окно. ` +
    "Для осознанного теста повтори с allowActive: true."
  )
}

function activeTargetBlocker(state, target) {
  const active = state.activeWindow
  if (target !== undefined) {
    const expected = matchWindow(state.clients, target)
    if (!active || active.address !== expected.address) {
      const now = active
        ? `${active.address} ${active.class || "?"} «${oneLine(active.title, 50)}»`
        : "нет активного окна"
      return (
        `Целевое окно ${expected.address} (${expected.class || "?"}) не в фокусе; сейчас: ${now}. ` +
        "wtype пишет только в фокус, фокус не переключаю."
      )
    }
  }
  if (!active) {
    return "Нет активного окна — wtype некуда вводить (или ввод сработает как глобальный хоткей)."
  }
  return null
}

function mouseFraction(state, x, y) {
  const s = state.screen
  const fx = Math.min(1, Math.max(0, (x - s.x) / s.width))
  const fy = Math.min(1, Math.max(0, (y - s.y) / s.height))
  return { fx: fx.toFixed(6), fy: fy.toFixed(6) }
}

function requireConfirm(input, toolName, extra = "") {
  if (input.confirm === true) return
  throw new Error(
    `${toolName}: нужно явное подтверждение пользователя — confirm: true` +
      `${extra ? ` и ${extra}` : ""}. Для предпросмотра без действия — dryRun: true.`,
  )
}

async function assertPermission(ctx, context, action, resources, metadata) {
  if (typeof ctx?.permission?.assert !== "function") return false
  const request = {
    action,
    resources: resources.map((r) => String(r)),
  }
  if (context?.sessionID) request.sessionID = context.sessionID
  if (context?.agent) request.agent = context.agent
  if (metadata) request.metadata = metadata
  if (context?.messageID && context?.id) {
    request.source = {
      type: "tool",
      messageID: context.messageID,
      id: context.id,
    }
  }
  try {
    await ctx.permission.assert(request)
    return true
  } catch (error) {
    throw new Error(`Действие ${action} отклонено permission-системой: ${error?.message || error}`)
  }
}

// --- скриншоты -------------------------------------------------------------

function cleanupShots(keepPath = null) {
  let names = []
  try {
    names = readdirSync(TMP_DIR)
  } catch {
    return
  }
  const now = Date.now()
  const files = []
  for (const name of names) {
    if (!name.startsWith("desktop-") || !/\.(jpg|jpeg|png)$/i.test(name)) continue
    const path = join(TMP_DIR, name)
    let info
    try {
      info = statSync(path)
    } catch {
      continue
    }
    if (!info.isFile()) continue
    if (name.startsWith("desktop-tmp-")) {
      if (now - info.mtimeMs > 5 * 60 * 1000 && path !== keepPath) {
        try {
          unlinkSync(path)
        } catch {}
      }
      continue
    }
    if (now - info.mtimeMs > SHOT_TTL_MS && path !== keepPath) {
      try {
        unlinkSync(path)
      } catch {}
      continue
    }
    files.push({ path, mtimeMs: info.mtimeMs })
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const item of files.slice(SHOT_MAX)) {
    if (item.path === keepPath) continue
    try {
      unlinkSync(item.path)
    } catch {}
  }
}

function parseRegion(raw) {
  const match = String(raw ?? "")
    .trim()
    .match(/^(-?\d+)\s*,\s*(-?\d+)\s+(\d+)x(\d+)$/)
  if (!match) {
    throw new Error('region должен быть строкой вида "x,y WxH", например "100,100 800x600"')
  }
  const region = {
    x: Number(match[1]),
    y: Number(match[2]),
    w: Number(match[3]),
    h: Number(match[4]),
  }
  if (region.w <= 0 || region.h <= 0) throw new Error("region: ширина и высота должны быть > 0")
  return region
}

function validateRegion(state, region) {
  const s = state.screen
  if (
    region.x < s.x ||
    region.y < s.y ||
    region.x + region.w > s.x + s.width ||
    region.y + region.h > s.y + s.height
  ) {
    throw new Error(
      `region ${region.x},${region.y} ${region.w}x${region.h} выходит за активный монитор ` +
        `${s.width}x${s.height}+${s.x}+${s.y}`,
    )
  }
  return region
}

// --- инструменты -----------------------------------------------------------

async function toolState(input, context) {
  const limit = Number.isInteger(input.limit) ? Math.min(100, Math.max(1, input.limit)) : 25
  const state = await readState(context?.signal)
  let cursor = ""
  try {
    const hyprctl = requireTool("hyprctl")
    const result = await runCmd(hyprctl, ["cursorpos"], {
      timeout: 2000,
      signal: context?.signal,
    })
    cursor = result.stdout.trim()
  } catch {}
  return { content: formatState(state, cursor, limit) }
}

async function toolScreenshot(input, context) {
  const state = await readState(context?.signal)
  const target = String(input.target || "screen")
  let region
  let description

  if (target === "screen") {
    region = {
      x: state.screen.x,
      y: state.screen.y,
      w: state.screen.width,
      h: state.screen.height,
    }
    description = `весь активный экран ${state.focusedMonitor.name}`
  } else if (target === "region") {
    region = validateRegion(state, parseRegion(input.region))
    description = `область ${region.x},${region.y} ${region.w}x${region.h}`
  } else if (target === "window") {
    const client = ensureWindowOnActive(state, matchWindow(state.clients, input.window))
    const at = Array.isArray(client.at) ? client.at : [0, 0]
    const size = Array.isArray(client.size) ? client.size : [0, 0]
    if (size[0] <= 0 || size[1] <= 0) {
      throw new Error(`У окна ${client.address} нулевой размер`)
    }
    const s = state.screen
    const x1 = Math.max(s.x, at[0])
    const y1 = Math.max(s.y, at[1])
    const x2 = Math.min(s.x + s.width, at[0] + size[0])
    const y2 = Math.min(s.y + s.height, at[1] + size[1])
    if (x2 <= x1 || y2 <= y1) {
      throw new Error(`Окно ${client.address} не пересекается с активным монитором`)
    }
    region = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
    description =
      `область окна ${client.address} ${client.class || "?"} «${oneLine(client.title, 40)}» ` +
      `(${formatGeometry(client)}); это снимок области экрана, а не изолированного содержимого окна`
  } else {
    throw new Error('target должен быть "screen", "region" или "window"')
  }

  const grim = requireTool("grim")
  const magick = requireTool("magick")
  cleanupShots()
  mkdirSync(TMP_DIR, { recursive: true })

  const stamp = Date.now()
  const nonce = Math.random().toString(36).slice(2, 8)
  const tmp = join(TMP_DIR, `desktop-tmp-${process.pid}-${stamp}-${nonce}.png`)
  const out = join(TMP_DIR, `desktop-${stamp}-${nonce}.jpg`)

  const scale = Number.isFinite(input.scale) ? Math.min(1, Math.max(0.1, input.scale)) : 0.67
  const quality = Number.isInteger(input.quality) ? Math.min(90, Math.max(40, input.quality)) : 72
  const factor = Math.min(scale, 1600 / Math.max(region.w, region.h))
  const outW = Math.max(1, Math.round(region.w * factor))
  const outH = Math.max(1, Math.round(region.h * factor))

  const grimArgs = []
  if (input.cursor === true) grimArgs.push("-c")
  grimArgs.push("-g", `${region.x},${region.y} ${region.w}x${region.h}`, "-t", "png", tmp)

  try {
    await runCmd(grim, grimArgs, { timeout: 10_000, signal: context?.signal })
    await runCmd(
      magick,
      [tmp, "-resize", `${outW}x${outH}!`, "-strip", "-quality", String(quality), out],
      { timeout: 15_000, signal: context?.signal },
    )
  } finally {
    rmSync(tmp, { force: true })
  }

  let info
  try {
    info = statSync(out)
  } catch {
    throw new Error("Скриншот не сохранился (нет выходного файла)")
  }
  if (!info.isFile() || info.size === 0) {
    rmSync(out, { force: true })
    throw new Error("Скриншот пустой")
  }
  if (info.size > MAX_IMAGE_BYTES) {
    rmSync(out, { force: true })
    throw new Error(
      `JPEG слишком большой (${info.size} байт > ${MAX_IMAGE_BYTES}); уменьши scale/quality`,
    )
  }

  cleanupShots(out)
  const b64 = readFileSync(out).toString("base64")
  const text = [
    `Скриншот сохранён: ${out} (file://${out})`,
    `Режим: ${target}; ${description}; ${region.w}x${region.h} → ${outW}x${outH} JPEG q${quality}, ${info.size} байт.`,
    "⚠️ Снимок экрана приложен к ответу и уходит в API модели. Старые снимки в /tmp/opencode чистятся автоматически (лимит 8).",
  ].join("\n")

  return {
    content: [
      { type: "text", text },
      {
        type: "file",
        uri: `data:image/jpeg;base64,${b64}`,
        mime: "image/jpeg",
        name: basename(out),
      },
    ],
  }
}

async function toolClick(ctx, input, context) {
  const dryRun = input.dryRun === true
  const state = await readState(context?.signal)
  const point = resolvePoint(state, input)

  const button = String(input.button || "left")
  if (!["left", "right", "middle"].includes(button)) {
    throw new Error('button: "left", "right" или "middle"')
  }
  const count = input.count === undefined ? 1 : input.count
  if (!Number.isInteger(count) || count < 1 || count > 3) throw new Error("count: целое 1..3")

  const { fx, fy } = mouseFraction(state, point.x, point.y)
  const lines = [`mouseto ${fx} ${fy}`]
  for (let i = 0; i < count; i++) lines.push(`click ${button}`)
  const script = lines.join("\n") + "\n"

  const blockers = []
  const guard = activeGuard(state)
  if (guard && input.allowActive !== true) blockers.push(guard)
  const dotool = findInPath("dotool")
  if (!dotool) blockers.push(DOTOOL_MISSING)
  const targetText = `${point.source}: (${point.x},${point.y})`

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_click — ничего не выполнено",
        `Цель: ${targetText}; кнопка=${button}×${count}`,
        "Скрипт для dotool (stdin):",
        script.trimEnd(),
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_click", "allowActive: true при активном окне")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.click",
    [`screen:${point.x},${point.y}`, `button:${button}`],
    { x: point.x, y: point.y, button, count, window: point.client?.address },
  )
  await runCmd(dotool, [], { input: script, timeout: 5000, signal: context?.signal })
  return {
    content: `desktop_click: ${button}×${count} в (${point.x},${point.y}) — ${point.source}; скрипт dotool выполнен.`,
  }
}

async function toolMove(ctx, input, context) {
  const dryRun = input.dryRun === true
  const state = await readState(context?.signal)
  const point = resolvePoint(state, input)
  const { fx, fy } = mouseFraction(state, point.x, point.y)
  const script = `mouseto ${fx} ${fy}\n`

  const blockers = []
  const guard = activeGuard(state)
  if (guard && input.allowActive !== true) blockers.push(guard)
  const dotool = findInPath("dotool")
  if (!dotool) blockers.push(DOTOOL_MISSING)

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_move — ничего не выполнено",
        `Цель: ${point.source}: (${point.x},${point.y})`,
        "Скрипт для dotool (stdin):",
        script.trimEnd(),
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_move", "allowActive: true при активном окне")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.move",
    [`screen:${point.x},${point.y}`],
    { x: point.x, y: point.y, window: point.client?.address },
  )
  await runCmd(dotool, [], { input: script, timeout: 5000, signal: context?.signal })

  let after = ""
  try {
    const hyprctl = requireTool("hyprctl")
    const result = await runCmd(hyprctl, ["cursorpos"], {
      timeout: 2000,
      signal: context?.signal,
    })
    after = result.stdout.trim()
  } catch {}
  return {
    content:
      `desktop_move: курсор перемещён в (${point.x},${point.y}) — ${point.source}` +
      `${after ? `; hyprctl cursorpos: ${after}` : ""}.`,
  }
}

async function toolScroll(ctx, input, context) {
  const dryRun = input.dryRun === true
  const state = await readState(context?.signal)

  const direction = String(input.direction || "")
  if (!["up", "down", "left", "right"].includes(direction)) {
    throw new Error('direction: "up", "down", "left" или "right"')
  }
  const amount = input.amount === undefined ? 1 : input.amount
  if (!Number.isInteger(amount) || amount < 1 || amount > 10) {
    throw new Error("amount: целое 1..10")
  }

  const hasPoint =
    input.x !== undefined || input.y !== undefined || (input.window !== undefined && input.window !== "")
  const point = hasPoint ? resolvePoint(state, input) : null
  const lines = []
  if (point) {
    const { fx, fy } = mouseFraction(state, point.x, point.y)
    lines.push(`mouseto ${fx} ${fy}`)
  }
  if (direction === "up") lines.push(`wheel ${amount}`)
  else if (direction === "down") lines.push(`wheel -${amount}`)
  else if (direction === "right") lines.push(`hwheel ${amount}`)
  else lines.push(`hwheel -${amount}`)
  const script = lines.join("\n") + "\n"

  const blockers = []
  const guard = activeGuard(state)
  if (guard && input.allowActive !== true) blockers.push(guard)
  const dotool = findInPath("dotool")
  if (!dotool) blockers.push(DOTOOL_MISSING)
  const targetText = point
    ? `${point.source}: (${point.x},${point.y})`
    : "текущая позиция курсора"

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_scroll — ничего не выполнено",
        `Цель: ${targetText}; direction=${direction}, amount=${amount}`,
        "Скрипт для dotool (stdin):",
        script.trimEnd(),
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_scroll", "allowActive: true при активном окне")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.scroll",
    [
      `screen:${point ? `${point.x},${point.y}` : "cursor"}`,
      `direction:${direction}`,
    ],
    { direction, amount, x: point?.x, y: point?.y, window: point?.client?.address },
  )
  await runCmd(dotool, [], { input: script, timeout: 5000, signal: context?.signal })
  return {
    content: `desktop_scroll: ${direction}×${amount} — ${targetText}; скрипт dotool выполнен.`,
  }
}

async function toolType(ctx, input, context) {
  const text = input.text
  if (typeof text !== "string" || text.length === 0) {
    throw new Error("desktop_type: нужен непустой text")
  }
  if (text.length > 4000) {
    throw new Error("desktop_type: text длиннее 4000 символов — разбей на части")
  }
  if (text.includes("\0")) throw new Error("desktop_type: NUL-символ недопустим")

  const dryRun = input.dryRun === true
  const state = await readState(context?.signal)
  const active = state.activeWindow
  const blockers = []
  const targetBlocker = activeTargetBlocker(state, input.target)
  if (targetBlocker) blockers.push(targetBlocker)
  const guard = activeGuard(state)
  if (guard && input.allowActive !== true) blockers.push(guard)
  const wtype = findInPath("wtype")
  if (!wtype) blockers.push("wtype не найден в PATH")

  const activeText = active
    ? `${active.address} ${active.class || "?"} «${oneLine(active.title, 50)}»`
    : "нет активного окна"

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_type — ничего не введено",
        `Цель (фокус): ${activeText}`,
        `Текст: ${text.length} симв., начало: ${JSON.stringify(text.slice(0, 120))}`,
        "Команда: wtype - (текст через stdin, UTF-8)",
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_type", "allowActive: true при активном окне")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.type",
    [`window:${active?.address ?? "none"}`, `chars:${text.length}`],
    { chars: text.length, window: active?.address, preview: text.slice(0, 80) },
  )
  await runCmd(wtype, ["-"], { input: text, timeout: 15_000, signal: context?.signal })
  return {
    content: `desktop_type: введено ${text.length} симв. через wtype в ${activeText}.`,
  }
}

const MODIFIER_MAP = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  shift: "shift",
  super: "logo",
  logo: "logo",
  win: "logo",
  meta: "logo",
}

const KEY_ALIASES = {
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  space: "space",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "Page_Up",
  pagedown: "Page_Down",
}

function parseCombo(raw) {
  const input = String(raw ?? "").trim()
  if (!input) {
    throw new Error("desktop_key: нужна комбинация combo, например ctrl+shift+t или Return")
  }
  if (input.length > 80) throw new Error("desktop_key: слишком длинная комбинация")
  const parts = input.split("+").map((part) => part.trim())
  if (parts.some((part) => !part)) throw new Error("desktop_key: пустая часть в комбинации")

  const keyRaw = parts.pop()
  const mods = []
  for (const part of parts) {
    const mod = MODIFIER_MAP[part.toLowerCase()]
    if (!mod) {
      throw new Error(
        `desktop_key: неизвестный модификатор «${part}» (ctrl, alt, shift, super/logo/win)`,
      )
    }
    if (!mods.includes(mod)) mods.push(mod)
  }

  let key = keyRaw.length === 1 ? keyRaw : KEY_ALIASES[keyRaw.toLowerCase()] || keyRaw
  if (!/^[A-Za-z0-9_]+$/.test(key) || key.length > 40) {
    throw new Error(
      `desktop_key: ключ «${keyRaw}» не похож на keysym (буква, цифра, Return, Escape, F5, Tab, ...)`,
    )
  }
  const orderedMods = ["ctrl", "alt", "shift", "logo"].filter((mod) => mods.includes(mod))
  return {
    mods: orderedMods,
    key,
    display: [...orderedMods, key].join("+"),
  }
}

async function toolKey(ctx, input, context) {
  const parsed = parseCombo(input.combo)
  const dryRun = input.dryRun === true
  const state = await readState(context?.signal)
  const active = state.activeWindow
  const blockers = []
  const targetBlocker = activeTargetBlocker(state, input.target)
  if (targetBlocker) blockers.push(targetBlocker)
  const guard = activeGuard(state)
  if (guard && input.allowActive !== true) blockers.push(guard)
  const wtype = findInPath("wtype")
  if (!wtype) blockers.push("wtype не найден в PATH")

  const args = []
  for (const mod of parsed.mods) args.push("-M", mod)
  args.push("-k", parsed.key)
  for (const mod of [...parsed.mods].reverse()) args.push("-m", mod)

  const activeText = active
    ? `${active.address} ${active.class || "?"} «${oneLine(active.title, 50)}»`
    : "нет активного окна"

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_key — ничего не нажато",
        `Цель (фокус): ${activeText}`,
        `Комбинация: ${parsed.display}`,
        `Команда: wtype ${args.map((part) => JSON.stringify(part)).join(" ")}`,
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_key", "allowActive: true при активном окне")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.key",
    [`window:${active?.address ?? "none"}`, `combo:${parsed.display}`],
    { combo: parsed.display, window: active?.address },
  )
  await runCmd(wtype, args, { timeout: 5000, signal: context?.signal })
  return { content: `desktop_key: отправлено ${parsed.display} через wtype в ${activeText}.` }
}

function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'"
}

function validateLaunchInput(input) {
  const app = input.app
  if (typeof app !== "string" || !app.trim()) {
    throw new Error("desktop_launch: нужен app (имя или путь исполняемого файла)")
  }
  if (app.length > 300) throw new Error("desktop_launch: app слишком длинный")
  if (/[\0\r\n\t]/.test(app)) {
    throw new Error("desktop_launch: в app недопустимы управляющие символы/перевод строки")
  }
  const args = input.args === undefined ? [] : input.args
  if (!Array.isArray(args)) throw new Error("desktop_launch: args должен быть массивом строк")
  if (args.length > 20) throw new Error("desktop_launch: максимум 20 аргументов")
  for (const arg of args) {
    if (typeof arg !== "string") throw new Error("desktop_launch: args — только строки")
    if (arg.length > 500) throw new Error("desktop_launch: аргумент слишком длинный")
    if (/[\0\r\n]/.test(arg)) {
      throw new Error("desktop_launch: в args недопустимы NUL/переводы строк")
    }
  }
  const command = [app, ...args].map(shellQuote).join(" ")
  if (command.length > 2500) throw new Error("desktop_launch: команда слишком длинная")
  return { app, args, command }
}

async function toolLaunch(ctx, input, context) {
  const dryRun = input.dryRun === true
  const { app, args, command } = validateLaunchInput(input)
  const state = await readState(context?.signal)

  const occupied = new Map()
  for (const ws of state.workspaces) {
    if (typeof ws.id !== "number") continue
    if ((ws.windows ?? 0) > 0) occupied.set(ws.id, ws.windows)
  }
  for (const client of state.clients) {
    const id = client.workspace?.id
    if (typeof id === "number" && !occupied.has(id)) occupied.set(id, 1)
  }

  const activeId = state.activeWorkspaceId
  let requested = input.workspace
  if (typeof requested === "string" && /^\d+$/.test(requested.trim())) {
    requested = Number(requested.trim())
  }

  let workspace
  const blockers = []
  if (requested !== undefined) {
    if (!Number.isInteger(requested) || requested < 1 || requested > 99) {
      throw new Error("desktop_launch: workspace — целое 1..99")
    }
    workspace = requested
    if (workspace === activeId) {
      blockers.push(`воркспейс ${workspace} активный — открывать приложение на активном столе нельзя`)
    }
    if (occupied.has(workspace) && input.allowOccupied !== true) {
      blockers.push(
        `воркспейс ${workspace} уже занят (${occupied.get(workspace)} окн.); ` +
          "выбери пустой или allowOccupied: true",
      )
    }
  } else {
    for (let candidate = 1; candidate <= 10; candidate++) {
      if (candidate === activeId) continue
      if (occupied.has(candidate)) continue
      workspace = candidate
      break
    }
    if (workspace === undefined) {
      const busy = [...occupied.keys()].sort((a, b) => a - b).join(", ") || "нет"
      throw new Error(
        `desktop_launch: нет пустого неактивного воркспейса среди 1..10 ` +
          `(заняты: ${busy}; активный: ${activeId}). Укажи workspace явно.`,
      )
    }
  }

  const workspaceArg = `${workspace} silent`
  const expression = `hl.dsp.exec_cmd(${JSON.stringify(command)}, { workspace = ${JSON.stringify(workspaceArg)} })`
  if (!findInPath("hyprctl")) blockers.push("hyprctl не найден в PATH")

  const plan = [
    `Приложение: ${app}${args.length ? ` (args: ${JSON.stringify(args)})` : ""}`,
    `Воркспейс: ${workspace} (${workspaceArg}); активный сейчас: ${activeId}`,
    `Команда с shell-экранированием: ${command}`,
    `hyprctl dispatch: ${expression}`,
  ]

  if (dryRun) {
    return {
      content: [
        "DRY-RUN desktop_launch — ничего не запущено",
        ...plan,
        blockers.length
          ? `Блокеры для реального запуска:\n- ${blockers.join("\n- ")}`
          : "Блокеров нет; для реального запуска нужен confirm: true.",
      ].join("\n"),
    }
  }

  requireConfirm(input, "desktop_launch")
  if (blockers.length) throw new Error(blockers.join("\n"))
  await assertPermission(
    ctx,
    context,
    "desktop.launch",
    [`workspace:${workspace}`, `app:${app}`],
    { app, argsCount: args.length, workspace, expression },
  )

  const hyprctl = requireTool("hyprctl")
  const result = await runCmd(hyprctl, ["dispatch", expression], {
    timeout: 5000,
    signal: context?.signal,
  })
  const output = (result.stdout || result.stderr || "").trim()
  if (
    output &&
    !/^ok\b/i.test(output) &&
    /error|invalid|failed|unknown|no such|parse/i.test(output)
  ) {
    throw new Error(`hyprctl dispatch не принял запуск: ${output.slice(0, 400)}`)
  }
  return {
    content: [
      `desktop_launch: отправлен запуск на воркспейс ${workspace} silent (фокус/стол не переключаются).`,
      `Команда: ${command}`,
      output ? `hyprctl: ${output.slice(0, 300)}` : "hyprctl: (пустой ответ)",
      "Окно может появиться не сразу; плагин не watcher и не проверяет его появление.",
    ].join("\n"),
  }
}

// --- схемы -----------------------------------------------------------------

const windowProp = (description) => ({
  type: "string",
  description,
})

const confirmProp = {
  type: "boolean",
  description:
    "Явное подтверждение пользователя на действие (обязательно true для реального выполнения; dryRun не требует).",
}

const dryRunProp = {
  type: "boolean",
  description: "Предпросмотр без действия: показать цель/скрипт/guard-блокеры и ничего не делать.",
  default: false,
}

const allowActiveProp = {
  type: "boolean",
  description:
    "Разрешить действие, когда на активном столе есть окно (ввод/клик может уйти в него). " +
    "По умолчанию false — защита от вмешательства в чужую работу.",
  default: false,
}

export default Plugin.define({
  id: "desktop-use",
  async setup(ctx) {
    let permHook
    if (ctx?.permission?.hook) {
      permHook = await ctx.permission.hook("evaluate", (event) => {
        if (!event?.action || !MUTATING_ACTIONS.has(event.action)) return
        if (event.effect === "deny") return
        event.effect = "ask"
        if (!event.message) {
          event.message = "desktop-use: подтверди синтетический ввод/запуск на рабочем столе"
        }
      })
    }

    const toolReg = await ctx.tool.transform((editor) => {
      editor.add({
        name: "desktop_state",
        description:
          "Read-only наблюдение за рабочим столом Hyprland/Wayland: мониторы и геометрия, " +
          "активный воркспейс, окна, активное окно, курсор, наличие hyprctl/dotool/wtype/grim/magick. " +
          "Ничего не меняет и не переключает фокус; можно вызывать свободно.",
        input: {
          type: "object",
          properties: {
            limit: {
              type: "integer",
              minimum: 1,
              maximum: 100,
              description: "Сколько окон показать (по умолчанию 25, максимум 100).",
            },
          },
          additionalProperties: false,
        },
        execute: async (input, context) => toolState(input, context),
      })

      editor.add({
        name: "desktop_screenshot",
        description:
          "Снимок экрана Hyprland через grim → JPEG в /tmp/opencode/desktop-*.jpg, приложенный к ответу " +
          "как изображение (плюс путь и file:// URI). ⚠️ Содержимое экрана отправляется в API модели — " +
          "вызывать только по явной просьбе/разрешению пользователя; не делать grim по чужому экрану. " +
          "Режимы: screen (по умолчанию), region (\"x,y WxH\"), window (область окна на активном воркспейсе; " +
          "это снимок экрана, не изолированное окно). scale 0.1..1 (по умолчанию 0.67), quality 40..90. " +
          "Старые снимки чистит (TTL 1 ч, лимит 8), временные PNG удаляет.",
        input: {
          type: "object",
          properties: {
            target: {
              type: "string",
              enum: ["screen", "region", "window"],
              default: "screen",
              description: "Что снимать.",
            },
            region: {
              type: "string",
              description: 'Для target=region: "x,y WxH" в логических пикселях, например "100,100 800x600".',
            },
            window: windowProp(
              "Для target=window: селектор окна (адрес 0x..., class:<имя>, title:<подстрока> или class/заголовок). " +
                "Окно должно быть на активном/видимом воркспейсе; стол плагин не переключает.",
            ),
            scale: {
              type: "number",
              minimum: 0.1,
              maximum: 1,
              default: 0.67,
              description:
                "Масштаб итогового JPEG (0.1..1; 0.67 ≈ 1286×724 для 1920×1080; максимум стороны 1600).",
            },
            quality: {
              type: "integer",
              minimum: 40,
              maximum: 90,
              default: 72,
              description: "Качество JPEG для magick.",
            },
            cursor: {
              type: "boolean",
              default: false,
              description: "Включить курсор в снимок (grim -c).",
            },
          },
          additionalProperties: false,
        },
        execute: async (input, context) => toolScreenshot(input, context),
      })

      editor.add({
        name: "desktop_click",
        description:
          "Синтетический клик мышью через dotool (uinput) в координаты экрана x/y или в центр окна window. " +
          "Только для явного теста/просьбы: требует confirm: true; если на активном столе есть окно — ещё " +
          "allowActive: true. dryRun: true показывает цель, скрипт dotool и guard-блокеры без действия. " +
          "Wayland не умеет кликать в фоновое/чужое окно: окно должно быть на активном воркспейсе, " +
          "стол/фокус плагин не переключает. dotool должен быть в PATH (до ребута может отсутствовать — " +
          "вернёт понятную ошибку).",
        input: {
          type: "object",
          properties: {
            x: { type: "integer", description: "Экранная координата X (логические пиксели активного монитора)." },
            y: { type: "integer", description: "Экранная координата Y." },
            window: windowProp(
              "Селектор окна для клика в его центр (вместо x/y). Окно должно быть видимо на активном воркспейсе.",
            ),
            button: {
              type: "string",
              enum: ["left", "right", "middle"],
              default: "left",
              description: "Кнопка мыши.",
            },
            count: {
              type: "integer",
              minimum: 1,
              maximum: 3,
              default: 1,
              description: "Сколько кликов подряд (1..3).",
            },
            confirm: confirmProp,
            dryRun: dryRunProp,
            allowActive: allowActiveProp,
          },
          additionalProperties: false,
        },
        options: { permission: "desktop.click" },
        execute: async (input, context) => toolClick(ctx, input, context),
      })

      editor.add({
        name: "desktop_type",
        description:
          "Синтетический ввод UTF-8 текста через wtype в СФОКУСИРОВАННОЕ окно (Wayland не умеет в фон). " +
          "Только осознанный тест/явная просьба: требует confirm: true и allowActive: true при активном окне; " +
          "target проверяет, что в фокусе ожидаемое окно; dryRun: true — предпросмотр без ввода. " +
          "Зависит от раскладки и фокуса — текст уйдёт в активное окно.",
        input: {
          type: "object",
          properties: {
            text: {
              type: "string",
              description: "Текст для ввода (UTF-8, до 4000 символов).",
            },
            target: windowProp(
              "Необязательный селектор окна: если в фокусе не оно — отказ (фокус плагин не переключает).",
            ),
            confirm: confirmProp,
            dryRun: dryRunProp,
            allowActive: allowActiveProp,
          },
          required: ["text"],
          additionalProperties: false,
        },
        options: { permission: "desktop.type" },
        execute: async (input, context) => toolType(ctx, input, context),
      })

      editor.add({
        name: "desktop_key",
        description:
          "Синтетическая клавиша/комбинация через wtype -M/-k в сфокусированное окно (например ctrl+shift+t, " +
          "alt+F4, Return, Escape). Только осознанный тест: требует confirm: true и allowActive: true при " +
          "активном окне; target проверяет фокус; dryRun: true — предпросмотр. Осторожно: глобальные хоткеи " +
          "Hyprland тоже срабатывают.",
        input: {
          type: "object",
          properties: {
            combo: {
              type: "string",
              description:
                'Комбинация через +: "ctrl+shift+t", "alt+F4", "Return", "Escape". Модификаторы: ' +
                "ctrl, alt, shift, super/logo/win; ключ — keysym (a, 1, Return, Escape, F5, Tab, BackSpace...).",
            },
            target: windowProp(
              "Необязательный селектор окна: если в фокусе не оно — отказ (фокус плагин не переключает).",
            ),
            confirm: confirmProp,
            dryRun: dryRunProp,
            allowActive: allowActiveProp,
          },
          required: ["combo"],
          additionalProperties: false,
        },
        options: { permission: "desktop.key" },
        execute: async (input, context) => toolKey(ctx, input, context),
      })

      editor.add({
        name: "desktop_launch",
        description:
          "Запуск приложения через hyprctl dispatch 'hl.dsp.exec_cmd(...)' с workspace N silent на пустом " +
          "неактивном воркспейсе; фокус не крадёт и стол не переключает. Требует confirm: true; " +
          "app + args экранируются для shell (не shell-строка). Активный воркспейс запрещён всегда; занятый — " +
          "только с allowOccupied: true. dryRun: true показывает выражение и блокеры. Не watcher: появление " +
          "окна не проверяет.",
        input: {
          type: "object",
          properties: {
            app: {
              type: "string",
              description:
                "Исполняемый файл/команда (одно слово или путь), например kitty или /run/current-system/sw/bin/kitty.",
            },
            args: {
              type: "array",
              items: { type: "string" },
              description: "Аргументы приложения (каждый отдельно; shell-экранируются).",
            },
            workspace: {
              type: "integer",
              minimum: 1,
              maximum: 99,
              description:
                "Неактивный воркспейс для запуска (silent). Если не указан — первый пустой неактивный 1..10.",
            },
            allowOccupied: {
              type: "boolean",
              default: false,
              description: "Разрешить явно указанный занятый воркспейс (активный запрещён всегда).",
            },
            confirm: confirmProp,
            dryRun: dryRunProp,
          },
          required: ["app"],
          additionalProperties: false,
        },
        options: { permission: "desktop.launch" },
        execute: async (input, context) => toolLaunch(ctx, input, context),
      })

      editor.add({
        name: "desktop_move",
        description:
          "Перемещение курсора через dotool (mouseto в процентах 0..1) на координаты x/y или в центр окна. " +
          "Может вызвать hover-эффекты; требует confirm: true и allowActive: true при активном окне; " +
          "dryRun: true — предпросмотр. dotool должен быть в PATH.",
        input: {
          type: "object",
          properties: {
            x: { type: "integer", description: "Экранная координата X." },
            y: { type: "integer", description: "Экранная координата Y." },
            window: windowProp("Селектор окна для перемещения в его центр (вместо x/y)."),
            confirm: confirmProp,
            dryRun: dryRunProp,
            allowActive: allowActiveProp,
          },
          additionalProperties: false,
        },
        options: { permission: "desktop.move" },
        execute: async (input, context) => toolMove(ctx, input, context),
      })

      editor.add({
        name: "desktop_scroll",
        description:
          "Прокрутка колесом мыши через dotool (wheel/hwheel) в точке x/y, центре окна или под текущим " +
          "курсором. Требует confirm: true и allowActive: true при активном окне; dryRun: true — предпросмотр. " +
          "dotool должен быть в PATH.",
        input: {
          type: "object",
          properties: {
            direction: {
              type: "string",
              enum: ["up", "down", "left", "right"],
              description: "Направление прокрутки (up/down — wheel, left/right — hwheel).",
            },
            amount: {
              type: "integer",
              minimum: 1,
              maximum: 10,
              default: 1,
              description: "Сколько шагов колеса (1..10).",
            },
            x: { type: "integer", description: "Необязательная экранная координата X." },
            y: { type: "integer", description: "Необязательная экранная координата Y." },
            window: windowProp("Необязательный селектор окна (центр окна вместо x/y)."),
            confirm: confirmProp,
            dryRun: dryRunProp,
            allowActive: allowActiveProp,
          },
          required: ["direction"],
          additionalProperties: false,
        },
        options: { permission: "desktop.scroll" },
        execute: async (input, context) => toolScroll(ctx, input, context),
      })
    })

    return () => {
      void permHook?.dispose?.()
      void toolReg?.dispose?.()
    }
  },
})
