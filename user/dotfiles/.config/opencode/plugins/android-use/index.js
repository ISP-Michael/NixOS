// OpenCode v2 plugin: Android-телефон через ADB (TECNO KM6, Android 15).
//
// Принципы:
//   - только execFile с argv-массивом, никакого host-shell и склейки строк;
//   - `adb shell` сам НЕ экранирует аргументы (склеивает через пробел), поэтому
//     пользовательский текст попадает на устройство только через shellQuote()
//     и только в `input text`; остальные команды — фиксированные argv;
//   - ввод/запуск/установка/скриншот проходят через ctx.permission.assert
//     (action "android"), чтобы их можно было запретить или спрашивать правилом;
//   - android_shell — только read-only allowlist, без произвольных команд;
//   - никаких watcher'ов и фоновых процессов.
//
// Проверено на Android 15: uiautomator dump работает, topResumedActivity и
// mScreenState=ON парсятся. Несколько устройств — параметр serial.

import { Plugin } from "@opencode/plugin"
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const ADB_BIN = process.env.ADB_BIN || "adb"
const SHOT_DIR = "/tmp/opencode"
const SHOT_KEEP = 10
const DEFAULT_TIMEOUT = 20_000
const DUMP_TIMEOUT = 40_000
const INSTALL_TIMEOUT = 180_000
const MAX_BUFFER = 8 * 1024 * 1024
const DUMP_TTL_MS = 120_000

const DUMP_ATTEMPTS = [
  ["uiautomator", "dump", "/sdcard/window_dump.xml"],
  ["uiautomator", "dump", "--compressed", "/sdcard/window_dump.xml"],
  ["uiautomator", "dump", "/data/local/tmp/window_dump.xml"],
  ["uiautomator", "dump", "--compressed", "/data/local/tmp/window_dump.xml"],
]

const DUMPSYS_ALLOW = new Set([
  "activity",
  "alarm",
  "audio",
  "battery",
  "bluetooth_manager",
  "connectivity",
  "display",
  "input",
  "media_session",
  "notification",
  "package",
  "power",
  "settings",
  "telephony.registry",
  "usage",
  "wifi",
  "window",
])

const KEY_ALIASES = new Map([
  ["APP_SWITCH", "APP_SWITCH"],
  ["BACK", "BACK"],
  ["CAMERA", "CAMERA"],
  ["DEL", "DEL"],
  ["DELETE", "DEL"],
  ["DPAD_CENTER", "DPAD_CENTER"],
  ["DPAD_DOWN", "DPAD_DOWN"],
  ["DPAD_LEFT", "DPAD_LEFT"],
  ["DPAD_RIGHT", "DPAD_RIGHT"],
  ["DPAD_UP", "DPAD_UP"],
  ["ENTER", "ENTER"],
  ["ESC", "ESCAPE"],
  ["ESCAPE", "ESCAPE"],
  ["HOME", "HOME"],
  ["MENU", "MENU"],
  ["MUTE", "MUTE"],
  ["NOTIFICATION", "NOTIFICATION"],
  ["PAGE_DOWN", "PAGE_DOWN"],
  ["PAGE_UP", "PAGE_UP"],
  ["POWER", "POWER"],
  ["RECENTS", "APP_SWITCH"],
  ["SEARCH", "SEARCH"],
  ["SLEEP", "SLEEP"],
  ["SPACE", "SPACE"],
  ["TAB", "TAB"],
  ["VOLUME_DOWN", "VOLUME_DOWN"],
  ["VOLUME_UP", "VOLUME_UP"],
  ["WAKE", "WAKEUP"],
  ["WAKEUP", "WAKEUP"],
])

const PACKAGE_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/
const SERIAL_PROP = {
  type: "string",
  description: "Serial из `adb devices`; нужен только если подключено несколько устройств",
}

const lastDumps = new Map()

// --- adb ------------------------------------------------------------------

function adb(args, options = {}) {
  const {
    timeout = DEFAULT_TIMEOUT,
    signal,
    maxBuffer = MAX_BUFFER,
    encoding = "utf8",
  } = options
  return new Promise((resolve, reject) => {
    execFile(
      ADB_BIN,
      args,
      {
        encoding,
        timeout,
        maxBuffer,
        signal,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr })
          return
        }
        if (error.code === "ENOENT") {
          reject(new Error("adb не найден в PATH. Проверь `which adb` (android-tools)."))
          return
        }
        if (error.name === "AbortError") {
          reject(new Error("ADB-команда отменена."))
          return
        }
        if (error.killed) {
          reject(new Error(`ADB не ответил за ${timeout} мс: ${args.slice(0, 2).join(" ")}`))
          return
        }
        const detail =
          String(stderr || "").trim() ||
          String(stdout || "").trim() ||
          String(error.message || error)
        reject(new Error(`adb ${args.slice(0, 2).join(" ")}: ${detail}`))
      },
    )
  })
}

function shell(serial, args, options = {}) {
  return adb(["-s", serial, "shell", ...args], options)
}

// --- устройства ------------------------------------------------------------

export function parseDevices(stdout) {
  const devices = []
  for (const line of String(stdout || "").split(/\r?\n/).slice(1)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("*")) continue
    const match = trimmed.match(
      /^(\S+)\s+(device|offline|unauthorized|recovery|sideload|bootloader|host|no permissions)\b(.*)$/,
    )
    if (!match) continue
    const [, serial, state, remainder] = match
    const meta = {}
    for (const item of remainder.trim().split(/\s+/)) {
      const at = item.indexOf(":")
      if (at > 0) meta[item.slice(0, at)] = item.slice(at + 1)
    }
    devices.push({ serial, state, ...meta })
  }
  return devices
}

function describeDevices(devices) {
  if (!devices.length) return "нет"
  return devices
    .map((device) => {
      const model = device.model || device.product || "?"
      return `${device.serial} (${device.state}, ${model})`
    })
    .join(", ")
}

export function selectDevice(devices, serial) {
  if (serial) {
    const found = devices.find((device) => device.serial === serial)
    if (!found) {
      throw new Error(
        `Устройство ${serial} не найдено. Подключены: ${describeDevices(devices)}.`,
      )
    }
    if (found.state !== "device") {
      throw new Error(
        `Устройство ${serial} в состоянии ${found.state}. Разблокируй телефон и подтверди «Отладку по USB».`,
      )
    }
    return found
  }

  const ready = devices.filter((device) => device.state === "device")
  if (ready.length === 1) return ready[0]
  if (ready.length > 1) {
    throw new Error(
      `Подключено несколько устройств: ${describeDevices(ready)}. Передай serial в параметрах.`,
    )
  }
  if (devices.length) {
    throw new Error(
      `Телефон не готов: ${describeDevices(devices)}. Разблокируй экран и подтверди отладку по USB.`,
    )
  }
  throw new Error(
    "Нет подключённых устройств: `adb devices -l` пуст. Проверь кабель и «Отладку по USB».",
  )
}

async function listDevices(signal) {
  const { stdout } = await adb(["devices", "-l"], { timeout: 10_000, signal })
  return parseDevices(stdout)
}

async function pickDevice(serial, signal) {
  return selectDevice(await listDevices(signal), serial)
}

// --- UI dump ---------------------------------------------------------------

export function decodeXml(value) {
  return String(value || "").replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi,
    (match, entity) => {
      const lower = entity.toLowerCase()
      if (lower === "amp") return "&"
      if (lower === "lt") return "<"
      if (lower === "gt") return ">"
      if (lower === "quot") return '"'
      if (lower === "apos") return "'"
      const code = lower.startsWith("#x")
        ? Number.parseInt(lower.slice(2), 16)
        : Number.parseInt(lower.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match
      return String.fromCodePoint(code)
    },
  )
}

function parseBounds(value) {
  const match = String(value || "").match(/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/)
  if (!match) return null
  const [x1, y1, x2, y2] = match.slice(1).map(Number)
  return {
    x1,
    y1,
    x2,
    y2,
    cx: Math.round((x1 + x2) / 2),
    cy: Math.round((y1 + y2) / 2),
  }
}

export function parseUiXml(xml) {
  const text = String(xml || "")
  if (!text.includes("<hierarchy")) return null
  const rotationMatch = text.match(/<hierarchy[^>]*\brotation="(-?\d+)"/)
  const nodes = []
  for (const tag of text.matchAll(/<node\b([^>]*)>/g)) {
    const attrs = {}
    for (const pair of tag[1].matchAll(/([\w:-]+)="([^"]*)"/g)) {
      attrs[pair[1]] = decodeXml(pair[2])
    }
    nodes.push({
      index: nodes.length,
      text: attrs.text || "",
      desc: attrs["content-desc"] || "",
      id: attrs["resource-id"] || "",
      cls: attrs.class || "",
      pkg: attrs.package || "",
      bounds: attrs.bounds || "",
      rect: parseBounds(attrs.bounds),
      clickable: attrs.clickable === "true",
      longClickable: attrs["long-clickable"] === "true",
      scrollable: attrs.scrollable === "true",
      enabled: attrs.enabled !== "false",
      focused: attrs.focused === "true",
      selected: attrs.selected === "true",
    })
  }
  return {
    rotation: rotationMatch ? Number(rotationMatch[1]) : null,
    nodes,
  }
}

async function dumpUiXml(serial, signal) {
  const failures = []
  for (const args of DUMP_ATTEMPTS) {
    const path = args[args.length - 1]
    try {
      const { stdout, stderr } = await shell(serial, args, {
        timeout: DUMP_TIMEOUT,
        signal,
      })
      const answer = `${stdout}\n${stderr}`
      if (/error|could not|failed|not found/i.test(answer)) {
        failures.push(`${args.join(" ")}: ${answer.trim().slice(0, 160)}`)
        continue
      }
      const xml = await adb(["-s", serial, "exec-out", "cat", path], {
        timeout: 20_000,
        signal,
        maxBuffer: MAX_BUFFER,
      })
      if (!String(xml.stdout).includes("<hierarchy")) {
        failures.push(`${args.join(" ")}: файл ${path} пуст или не XML`)
        continue
      }
      return String(xml.stdout)
    } catch (error) {
      failures.push(`${args.join(" ")}: ${error.message}`)
    }
  }
  throw new Error(
    "Не удалось снять UI-дамп (uiautomator). " +
      "Если экран заблокирован или открыт защищённый экран — разблокируй и повтори. " +
      failures.join("; "),
  )
}

async function getUiDump(serial, options = {}) {
  const { refresh = false, signal } = options
  const cached = lastDumps.get(serial)
  if (!refresh && cached && Date.now() - cached.at < DUMP_TTL_MS) return cached
  const xml = await dumpUiXml(serial, signal)
  const parsed = parseUiXml(xml)
  if (!parsed) {
    throw new Error("uiautomator вернул файл без <hierarchy>; UI-дамп не разобрать.")
  }
  const state = { serial, at: Date.now(), ...parsed }
  lastDumps.set(serial, state)
  return state
}

function clip(value, max = 80) {
  const flat = String(value || "").replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function compactWm(text) {
  return String(text || "")
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim()
      if (trimmed.startsWith("Physical size: ")) return trimmed.slice(15)
      if (trimmed.startsWith("Physical density: ")) return trimmed.slice(18)
      if (trimmed.startsWith("Override size: ")) return `override ${trimmed.slice(15)}`
      if (trimmed.startsWith("Override density: ")) return `override ${trimmed.slice(18)}`
      return trimmed
    })
    .filter(Boolean)
    .join(", ")
}

function invalidateUi(serial) {
  lastDumps.delete(serial)
}

function nodeInteresting(node) {
  return Boolean(
    node.text ||
      node.desc ||
      node.id ||
      node.clickable ||
      node.scrollable ||
      node.focused,
  )
}

function formatNode(node) {
  const parts = [`[${node.index}]`, node.cls.split(".").pop() || "?"]
  if (node.text) parts.push(`text="${clip(node.text)}"`)
  if (node.desc) parts.push(`desc="${clip(node.desc)}"`)
  if (node.id) parts.push(`id=${node.id}`)
  if (node.bounds) parts.push(node.bounds)
  if (node.clickable) parts.push("clickable")
  if (node.scrollable) parts.push("scrollable")
  if (!node.enabled) parts.push("disabled")
  if (node.focused) parts.push("focused")
  return parts.join(" ")
}

function findNode(nodes, input) {
  if (input.index !== undefined && input.index !== null && input.index !== "") {
    const index = Number(input.index)
    if (!Number.isInteger(index) || index < 0 || index >= nodes.length) {
      throw new Error(`index=${input.index} вне диапазона 0..${nodes.length - 1}.`)
    }
    const node = nodes[index]
    if (!node.rect) throw new Error(`У элемента [${index}] нет bounds; тап невозможен.`)
    return { node, matches: [node] }
  }

  const keys = ["text", "desc", "id"].filter(
    (key) => input[key] !== undefined && input[key] !== null && String(input[key]).trim(),
  )
  if (keys.length !== 1) {
    throw new Error("Нужен ровно один селектор: index, text, desc или id.")
  }
  const key = keys[0]
  const needle = String(input[key]).trim()
  const exact = nodes.filter((node) => node[key] === needle)
  const partial = nodes.filter((node) => node[key].toLowerCase().includes(needle.toLowerCase()))
  const matches = exact.length ? exact : partial
  if (!matches.length) {
    throw new Error(
      `Элемент ${key}="${needle}" не найден в последнем дампе (${nodes.length} узлов). Сначала android_ui.`,
    )
  }
  const node = matches.find((item) => item.rect) || matches[0]
  if (!node.rect) throw new Error("У найденного элемента нет bounds; тап невозможен.")
  return { node, matches }
}

// --- ввод ------------------------------------------------------------------

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function normalizeKeyEvent(name) {
  const raw = String(name || "").trim()
  if (!raw) return null
  if (/^\d{1,4}$/.test(raw)) return raw
  const key = raw
    .toUpperCase()
    .replace(/^KEYCODE_/, "")
    .replace(/[\s-]+/g, "_")
  if (!/^[A-Z0-9_]+$/.test(key)) return null
  return `KEYCODE_${KEY_ALIASES.get(key) || key}`
}

function intArg(value, name, min, max, fallback) {
  if (value === undefined || value === null || value === "") {
    if (fallback !== undefined) return fallback
    throw new Error(`Нужен параметр ${name}.`)
  }
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${name} должен быть целым числом ${min}..${max}.`)
  }
  return number
}

async function assertPermission(ctx, context, action, serial, metadata = {}) {
  if (!ctx.permission || typeof ctx.permission.assert !== "function") {
    throw new Error("Runtime не поддерживает ctx.permission.assert; действие отменено.")
  }
  await ctx.permission.assert({
    sessionID: context.sessionID,
    agent: context.agent,
    source: {
      type: "tool",
      messageID: context.messageID,
      id: context.id,
    },
    action: "android",
    resources: [`${action}:${serial}`],
    save: [`${action}:${serial}`],
    metadata: {
      device: serial,
      androidAction: action,
      ...metadata,
    },
  })
}

// --- действия --------------------------------------------------------------

async function androidStatus(input, context) {
  const devices = await listDevices(context.signal)
  const device = selectDevice(devices, input.serial)
  const serial = device.serial

  const [size, density, power, display, activity, window, battery, model, release] =
    await Promise.all([
      shell(serial, ["wm", "size"], { signal: context.signal }),
      shell(serial, ["wm", "density"], { signal: context.signal }),
      shell(serial, ["dumpsys", "power"], { signal: context.signal }),
      shell(serial, ["dumpsys", "display"], { signal: context.signal }),
      shell(serial, ["dumpsys", "activity", "activities"], {
        signal: context.signal,
        maxBuffer: MAX_BUFFER,
      }),
      shell(serial, ["dumpsys", "window"], {
        signal: context.signal,
        maxBuffer: MAX_BUFFER,
      }),
      shell(serial, ["dumpsys", "battery"], { signal: context.signal }),
      shell(serial, ["getprop", "ro.product.model"], { signal: context.signal }),
      shell(serial, ["getprop", "ro.build.version.release"], { signal: context.signal }),
    ])

  const sizeText = compactWm(size.stdout)
  const densityText = compactWm(density.stdout)
  const wakefulness = String(power.stdout).match(/mWakefulness=(\w+)/)?.[1] || "?"
  const screenState = String(display.stdout).match(/mScreenState=(\w+)/)?.[1] || "?"
  const activityText = String(activity.stdout)
  const windowText = String(window.stdout)
  const resumed =
    activityText.match(
      /(?:topResumedActivity|mResumedActivity)[=:]\s*ActivityRecord\{[^}]*?\s([\w.]+)\/([\w.$]+)/,
    ) ||
    windowText.match(/mCurrentFocus=Window\{[^}]*?\s([\w.]+)\/([\w.$]+)/) ||
    windowText.match(/mFocusedApp=ActivityRecord\{[^}]*?\s([\w.]+)\/([\w.$]+)/)
  const current = resumed ? `${resumed[1]}/${resumed[2]}` : "не определилось"

  const batteryText = String(battery.stdout)
  const level = batteryText.match(/\blevel:\s*(\d+)/)?.[1] || "?"
  const statusCode = batteryText.match(/\bstatus:\s*(\d+)/)?.[1] || "?"
  const statusNames = {
    1: "unknown",
    2: "charging",
    3: "discharging",
    4: "not charging",
    5: "full",
  }
  const batteryStatus = statusNames[statusCode] || statusCode
  const temperature = batteryText.match(/\btemperature:\s*(\d+)/)?.[1]
  const poweredBy =
    batteryText.match(/AC powered:\s*true/)
      ? "AC"
      : batteryText.match(/USB powered:\s*true/)
        ? "USB"
        : batteryText.match(/Wireless powered:\s*true/)
          ? "wireless"
          : "нет"

  const deviceLine =
    devices.length > 1
      ? `ADB: устройства ${describeDevices(devices)}; выбрано ${serial}`
      : `ADB: ${serial} (${device.state}, ${String(model.stdout).trim() || device.model || "?"}, usb ${device.usb || "?"})`

  return [
    deviceLine,
    `Android ${String(release.stdout).trim() || "?"}; экран ${wakefulness}/${screenState}; ${sizeText} @ ${densityText} dpi`,
    `Приложение: ${current}`,
    `Батарея: ${level}%, ${batteryStatus} (${poweredBy}), ${
      temperature !== undefined ? `${(Number(temperature) / 10).toFixed(1)} °C` : "? °C"
    }`,
  ].join("\n")
}

async function androidUi(input, context) {
  const device = await pickDevice(input.serial, context.signal)
  const dump = await getUiDump(device.serial, {
    refresh: input.refresh === true,
    signal: context.signal,
  })
  const all = input.all === true
  let nodes = dump.nodes.filter((node) => all || nodeInteresting(node))
  if (input.filter) {
    const needle = String(input.filter).toLowerCase()
    nodes = nodes.filter((node) =>
      [node.text, node.desc, node.id, node.cls, node.pkg].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    )
  }
  const max = intArg(input.max, "max", 1, 400, 60)
  const shown = nodes.slice(0, max)
  const root = dump.nodes[0]?.rect
  const screen = root ? `${root.x2}x${root.y2}` : "?"
  const pkg = dump.nodes[0]?.pkg || "?"
  const lines = [
    `UI: pkg=${pkg}, rotation=${dump.rotation ?? "?"}, screen=${screen}, nodes=${dump.nodes.length}, показано ${shown.length} из ${nodes.length}`,
    ...shown.map(formatNode),
  ]
  if (nodes.length > shown.length) {
    lines.push(`… ещё ${nodes.length - shown.length}; увеличь max или задай filter.`)
  }
  if (!nodes.length) {
    lines.push("(нет элементов под фильтр; попробуй all=true или refresh=true)")
  }
  return lines.join("\n")
}

async function androidTap(input, context, ctx) {
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  const hasX = input.x !== undefined && input.x !== null && input.x !== ""
  const hasY = input.y !== undefined && input.y !== null && input.y !== ""
  const selectorKeys = ["index", "text", "desc", "id"].filter(
    (key) => input[key] !== undefined && input[key] !== null && String(input[key]).trim(),
  )

  if (hasX !== hasY) throw new Error("Нужны обе координаты: x и y.")
  if (hasX && selectorKeys.length) {
    throw new Error("Укажи либо координаты x/y, либо один селектор, не оба сразу.")
  }
  if (!hasX && selectorKeys.length !== 1) {
    throw new Error("Тап: нужны x/y или ровно один селектор (index, text, desc, id).")
  }

  let x
  let y
  let label
  if (hasX) {
    x = intArg(input.x, "x", 0, 20_000)
    y = intArg(input.y, "y", 0, 20_000)
    label = `${x},${y}`
  } else {
    const dump = await getUiDump(serial, {
      refresh: input.refresh === true,
      signal: context.signal,
    })
    const { node, matches } = findNode(dump.nodes, input)
    x = node.rect.cx
    y = node.rect.cy
    label = `[${node.index}] ${clip(node.text || node.desc || node.id || node.cls, 60)}`
    if (matches.length > 1) label += ` (совпадений ${matches.length}, взят первый)`
  }

  await assertPermission(ctx, context, "tap", serial, { x, y })
  await shell(serial, ["input", "tap", String(x), String(y)], { signal: context.signal })
  invalidateUi(serial)
  return `Тап ${x},${y}: ${label}`
}

async function androidType(input, context, ctx) {
  const text = String(input.text ?? "")
  if (!text) throw new Error("Нужен текст для ввода.")
  if (/[^\x20-\x7e]/.test(text)) {
    throw new Error(
      "`input text` понимает только печатный ASCII. Для кириллицы поставь ADBKeyboard " +
        "(com.android.adbkeyboard) и включи его как IME; этот плагин его пока не использует.",
    )
  }
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  const payload = text.replace(/ /g, "%s")
  await assertPermission(ctx, context, "type", serial, { chars: text.length })
  await shell(serial, ["input", "text", shellQuote(payload)], { signal: context.signal })
  invalidateUi(serial)
  return `Введено ${text.length} символов ASCII (пробелы переданы как %s).`
}

async function androidKey(input, context, ctx) {
  const code = normalizeKeyEvent(input.key)
  if (!code) throw new Error(`Неизвестный ключ: ${input.key}. Примеры: HOME, BACK, ENTER, WAKEUP.`)
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  const args = ["input", "keyevent"]
  if (input.longPress === true) args.push("--longpress")
  args.push(code)
  await assertPermission(ctx, context, "key", serial, { key: code })
  await shell(serial, args, { signal: context.signal })
  invalidateUi(serial)
  return `Keyevent ${code}${input.longPress === true ? " (longpress)" : ""}.`
}

async function androidSwipe(input, context, ctx) {
  const x1 = intArg(input.x1, "x1", 0, 20_000)
  const y1 = intArg(input.y1, "y1", 0, 20_000)
  const x2 = intArg(input.x2, "x2", 0, 20_000)
  const y2 = intArg(input.y2, "y2", 0, 20_000)
  const duration = intArg(input.duration, "duration", 50, 10_000, 300)
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  await assertPermission(ctx, context, "swipe", serial, { x1, y1, x2, y2, duration })
  await shell(
    serial,
    ["input", "swipe", String(x1), String(y1), String(x2), String(y2), String(duration)],
    { signal: context.signal },
  )
  invalidateUi(serial)
  return `Swipe ${x1},${y1} → ${x2},${y2} за ${duration} мс.`
}

function cleanOldShots() {
  try {
    const files = readdirSync(SHOT_DIR)
      .filter((name) => name.startsWith("android-") && name.endsWith(".png"))
      .map((name) => ({
        name,
        mtime: statSync(join(SHOT_DIR, name)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime)
    for (const item of files.slice(SHOT_KEEP)) {
      rmSync(join(SHOT_DIR, item.name), { force: true })
    }
  } catch {}
}

async function androidScreenshot(input, context, ctx) {
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  await assertPermission(ctx, context, "screenshot", serial)
  const { stdout } = await adb(["-s", serial, "exec-out", "screencap", "-p"], {
    timeout: 30_000,
    signal: context.signal,
    encoding: "buffer",
    maxBuffer: 32 * 1024 * 1024,
  })
  const buffer = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)
  if (buffer.length < 8 || buffer.subarray(1, 4).toString("ascii") !== "PNG") {
    throw new Error("screencap вернул не PNG; скриншот не сохранён.")
  }
  mkdirSync(SHOT_DIR, { recursive: true })
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "")
  const path = join(SHOT_DIR, `android-${serial.slice(-6)}-${stamp}.png`)
  writeFileSync(path, buffer)
  cleanOldShots()
  return [
    `Скриншот: ${path}`,
    `URI: file://${path}`,
    `Размер: ${(buffer.length / 1024).toFixed(0)} КБ; в ${SHOT_DIR} хранятся последние ${SHOT_KEEP} android-*.png.`,
  ].join("\n")
}

function resolveApkPath(value) {
  let path = String(value || "").trim()
  if (path.startsWith("~/")) path = join(homedir(), path.slice(2))
  if (!isAbsolute(path)) throw new Error("Нужен абсолютный путь к APK.")
  if (!path.toLowerCase().endsWith(".apk")) throw new Error("Файл должен быть .apk.")
  if (!existsSync(path)) throw new Error(`APK не найден: ${path}`)
  const stat = statSync(path)
  if (!stat.isFile() || stat.size === 0) throw new Error(`Это не файл APK: ${path}`)
  return { path, bytes: stat.size }
}

async function androidApp(input, context, ctx) {
  const action = String(input.action || "")
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial

  if (action === "list") {
    if (input.thirdParty === true && input.system === true) {
      throw new Error("list: thirdParty и system нельзя одновременно.")
    }
    const args = ["pm", "list", "packages"]
    if (input.thirdParty === true) args.push("-3")
    if (input.system === true) args.push("-s")
    const { stdout } = await shell(serial, args, {
      signal: context.signal,
      maxBuffer: MAX_BUFFER,
    })
    const needle = String(input.query || "").toLowerCase()
    const max = intArg(input.max, "max", 1, 500, 120)
    const packages = String(stdout)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("package:"))
      .map((line) => line.slice("package:".length))
      .filter(Boolean)
      .filter((name) => !needle || name.toLowerCase().includes(needle))
      .sort()
    const shown = packages.slice(0, max)
    return [
      `Пакеты: найдено ${packages.length}, показано ${shown.length}${
        input.thirdParty === true ? " (только сторонние)" : input.system === true ? " (только системные)" : ""
      }`,
      ...shown,
      ...(packages.length > shown.length ? [`… ещё ${packages.length - shown.length}`] : []),
    ].join("\n")
  }

  if (action === "start") {
    const pkg = String(input.package || "").trim()
    if (!PACKAGE_RE.test(pkg)) throw new Error(`Некорректный package: ${pkg}`)
    const resolved = await shell(serial, ["cmd", "package", "resolve-activity", "--brief", pkg], {
      signal: context.signal,
    })
    const lines = String(resolved.stdout)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const component = [...lines]
      .reverse()
      .find((line) => line.startsWith(`${pkg}/`) && /^[\w.]+\/[\w.$]+$/.test(line))
    await assertPermission(ctx, context, "app:start", serial, { package: pkg, component })
    if (!component) {
      const monkey = await shell(
        serial,
        ["monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
        { signal: context.signal },
      )
      if (!/Events injected:\s*1/.test(String(monkey.stdout))) {
        throw new Error(`Не удалось найти launcher-activity для ${pkg}.`)
      }
      invalidateUi(serial)
      return `Запущено через monkey: ${pkg}.`
    }
    const started = await shell(serial, ["am", "start", "-W", "-n", component], {
      timeout: 30_000,
      signal: context.signal,
    })
    const output = `${started.stdout}\n${started.stderr}`
    if (/^Error|Exception|Error type/i.test(output)) {
      throw new Error(`am start не сработал: ${output.trim().slice(0, 300)}`)
    }
    invalidateUi(serial)
    return `Запущено: ${component}.`
  }

  if (action === "install") {
    const apk = resolveApkPath(input.apk)
    await assertPermission(ctx, context, "app:install", serial, {
      apk: apk.path,
      bytes: apk.bytes,
    })
    const { stdout, stderr } = await adb(["-s", serial, "install", "-r", apk.path], {
      timeout: INSTALL_TIMEOUT,
      signal: context.signal,
      maxBuffer: MAX_BUFFER,
    })
    const output = `${stdout}\n${stderr}`.trim()
    if (!/Success/i.test(output)) {
      throw new Error(`adb install не подтвердил успех: ${output.slice(0, 400)}`)
    }
    return `Установлен ${apk.path} (${(apk.bytes / 1024 / 1024).toFixed(1)} МБ).`
  }

  throw new Error("android_app: action = list | start | install.")
}

async function androidShell(input, context) {
  const command = String(input.command || "")
  const device = await pickDevice(input.serial, context.signal)
  const serial = device.serial
  const maxLines = intArg(input.maxLines, "maxLines", 1, 500, 80)
  const filter = String(input.filter || "")

  const finish = (text) => {
    const lines = String(text || "").split(/\r?\n/)
    const picked = filter
      ? lines.filter((line) => line.toLowerCase().includes(filter.toLowerCase()))
      : lines
    const shown = picked.slice(0, maxLines)
    let output = shown.join("\n").trim()
    if (output.length > 60_000) output = `${output.slice(0, 60_000)}\n…(обрезано)`
    if (picked.length > shown.length) output += `\n… ещё ${picked.length - shown.length} строк`
    return output || "(пусто)"
  }

  if (command === "getprop") {
    const name = String(input.target || "").trim()
    if (name && !/^[A-Za-z0-9_.@-]+$/.test(name)) {
      throw new Error("Имя свойства: только буквы, цифры, _ . @ -")
    }
    const { stdout } = await shell(serial, name ? ["getprop", name] : ["getprop"], {
      signal: context.signal,
      maxBuffer: MAX_BUFFER,
    })
    return finish(stdout)
  }

  if (command === "dumpsys") {
    const target = String(input.target || "").trim()
    if (!DUMPSYS_ALLOW.has(target)) {
      throw new Error(
        `dumpsys: разрешены только ${[...DUMPSYS_ALLOW].sort().join(", ")}.`,
      )
    }
    const { stdout } = await shell(serial, ["dumpsys", target], {
      signal: context.signal,
      maxBuffer: MAX_BUFFER,
    })
    return finish(stdout)
  }

  if (command === "settings-get") {
    const namespace = String(input.namespace || "").trim()
    if (!["system", "secure", "global"].includes(namespace)) {
      throw new Error("namespace: system | secure | global")
    }
    const key = String(input.key || "").trim()
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error("key: только буквы, цифры и _")
    const { stdout } = await shell(serial, ["settings", "get", namespace, key], {
      signal: context.signal,
    })
    return finish(stdout)
  }

  if (command === "logcat") {
    const lines = intArg(input.maxLines, "maxLines", 1, 500, 150)
    const args = ["logcat", "-d", "-t", String(lines)]
    const tag = String(input.target || "").trim()
    if (tag) {
      if (!/^[A-Za-z0-9_.:-]+$/.test(tag)) throw new Error("logcat tag: буквы, цифры, _ . : -")
      args.push("-s", tag)
    }
    const { stdout } = await shell(serial, args, {
      signal: context.signal,
      maxBuffer: MAX_BUFFER,
    })
    return finish(stdout)
  }

  if (command === "wm-size") {
    const { stdout } = await shell(serial, ["wm", "size"], { signal: context.signal })
    return finish(stdout)
  }

  if (command === "wm-density") {
    const { stdout } = await shell(serial, ["wm", "density"], { signal: context.signal })
    return finish(stdout)
  }

  if (command === "date") {
    const { stdout } = await shell(serial, ["date"], { signal: context.signal })
    return finish(stdout)
  }

  throw new Error(
    "android_shell: только read-only команды getprop, dumpsys, settings-get, logcat, wm-size, wm-density, date.",
  )
}

// --- регистрация -----------------------------------------------------------

function makeTool(name, description, properties, required, execute) {
  return {
    name,
    description,
    input: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    execute: async (input, context) => ({
      content: await execute(input ?? {}, context),
    }),
  }
}

export default Plugin.define({
  id: "android-use",
  async setup(ctx) {
    const registration = await ctx.tool.transform((editor) => {
      editor.add(
        makeTool(
          "android_status",
          "Состояние Android по ADB: устройства, состояние экрана, текущий пакет/activity, батарея. Read-only.",
          { serial: SERIAL_PROP },
          [],
          (input, context) => androidStatus(input, context),
        ),
      )

      editor.add(
        makeTool(
          "android_ui",
          "Снять UI-дамп uiautomator и вернуть компактный список элементов: " +
            "[индекс] класс text= desc= id= bounds, clickable. [n] — порядковый номер узла в дампе, " +
            "его можно передать в android_tap. Без скриншота; дамп кэшируется ~2 минуты.",
          {
            serial: SERIAL_PROP,
            max: {
              type: "integer",
              minimum: 1,
              maximum: 400,
              description: "Сколько элементов показать (по умолчанию 60)",
            },
            all: {
              type: "boolean",
              description: "Показать все узлы, включая контейнеры без текста/id",
            },
            filter: {
              type: "string",
              description: "Подстрока по text/desc/id/классу/пакету",
            },
            refresh: {
              type: "boolean",
              description: "Снять новый дамп вместо кэша",
            },
          },
          [],
          (input, context) => androidUi(input, context),
        ),
      )

      editor.add(
        makeTool(
          "android_tap",
          "Тап по координатам x/y или по элементу из android_ui (index, text, desc, id). " +
            "Меняет состояние телефона; требует permission action=android.",
          {
            serial: SERIAL_PROP,
            x: { type: "integer", minimum: 0, description: "X в пикселях" },
            y: { type: "integer", minimum: 0, description: "Y в пикселях" },
            index: {
              type: "integer",
              minimum: 0,
              description: "Индекс [n] из android_ui",
            },
            text: { type: "string", description: "Текст элемента" },
            desc: { type: "string", description: "content-desc элемента" },
            id: { type: "string", description: "resource-id элемента" },
            refresh: {
              type: "boolean",
              description: "Переснять UI-дамп перед поиском элемента",
            },
          },
          [],
          (input, context) => androidTap(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_type",
          "Ввести текст в активное поле через `input text` (только печатный ASCII; пробелы — %s; " +
            "последовательность %s в тексте тоже станет пробелом). " +
            "Кириллица не поддерживается без ADBKeyboard. Требует permission action=android.",
          {
            serial: SERIAL_PROP,
            text: { type: "string", description: "Текст ASCII" },
          },
          ["text"],
          (input, context) => androidType(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_key",
          "Keyevent: HOME, BACK, ENTER, WAKEUP, SLEEP, POWER, MENU, RECENTS, TAB, SPACE, " +
            "VOLUME_UP/DOWN, DPAD_*, PAGE_*, DEL и любые KEYCODE_*. HOME/BACK меняют экран и могут " +
            "закрыть приложение. Требует permission action=android.",
          {
            serial: SERIAL_PROP,
            key: { type: "string", description: "Имя keycode, например HOME" },
            longPress: { type: "boolean", description: "Долгое нажатие" },
          },
          ["key"],
          (input, context) => androidKey(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_swipe",
          "Свайп по координатам с длительностью в мс: прокрутка или жест, меняет состояние экрана. " +
            "Требует permission action=android.",
          {
            serial: SERIAL_PROP,
            x1: { type: "integer", minimum: 0 },
            y1: { type: "integer", minimum: 0 },
            x2: { type: "integer", minimum: 0 },
            y2: { type: "integer", minimum: 0 },
            duration: {
              type: "integer",
              minimum: 50,
              maximum: 10000,
              description: "Длительность, мс (по умолчанию 300)",
            },
          },
          ["x1", "y1", "x2", "y2"],
          (input, context) => androidSwipe(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_screenshot",
          "Fallback-скриншот `screencap -p` в /tmp/opencode/android-*.png; хранятся последние 10, " +
            "старые удаляются. Возвращает путь и file:// URI. Скриншот может содержать личные данные — " +
            "не публикуй его без нужды. Требует permission action=android.",
          { serial: SERIAL_PROP },
          [],
          (input, context) => androidScreenshot(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_app",
          "Приложения: list (pm list packages), start (resolve-activity + am start), " +
            "install (APK только по явному абсолютному пути; -r, меняет набор приложений). " +
            "Запуск и установка требуют permission action=android.",
          {
            serial: SERIAL_PROP,
            action: {
              type: "string",
              enum: ["list", "start", "install"],
            },
            package: {
              type: "string",
              description: "Package для action=start, например com.android.settings",
            },
            apk: {
              type: "string",
              description: "Абсолютный путь к .apk для action=install",
            },
            query: {
              type: "string",
              description: "Фильтр имени пакета для action=list",
            },
            thirdParty: {
              type: "boolean",
              description: "action=list: только сторонние (-3)",
            },
            system: {
              type: "boolean",
              description: "action=list: только системные (-s)",
            },
            max: {
              type: "integer",
              minimum: 1,
              maximum: 500,
              description: "action=list: сколько пакетов показать (по умолчанию 120)",
            },
          },
          ["action"],
          (input, context) => androidApp(input, context, ctx),
        ),
      )

      editor.add(
        makeTool(
          "android_shell",
          "Read-only команды: getprop, dumpsys (только безопасные сервисы), settings get, " +
            "logcat -d, wm size/density, date. Произвольного shell нет. Не выводи секреты из логов.",
          {
            serial: SERIAL_PROP,
            command: {
              type: "string",
              enum: [
                "getprop",
                "dumpsys",
                "settings-get",
                "logcat",
                "wm-size",
                "wm-density",
                "date",
              ],
            },
            target: {
              type: "string",
              description: "getprop: имя свойства; dumpsys: сервис; logcat: tag",
            },
            namespace: {
              type: "string",
              enum: ["system", "secure", "global"],
              description: "settings-get",
            },
            key: {
              type: "string",
              description: "settings-get: имя настройки",
            },
            filter: {
              type: "string",
              description: "Оставить только строки с подстрокой (без regex)",
            },
            maxLines: {
              type: "integer",
              minimum: 1,
              maximum: 500,
              description: "Сколько строк вернуть (по умолчанию 80)",
            },
          },
          ["command"],
          (input, context) => androidShell(input, context, ctx),
        ),
      )
    })

    return () => {
      void registration.dispose()
      lastDumps.clear()
    }
  },
})
