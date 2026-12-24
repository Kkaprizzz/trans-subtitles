/**
 * Набор режима «Телефон»: шрифты Apple и мелкие файлы Telegram. В сборку не входит, ставится при первом открытии режима:
 * шрифты — из официального пакета Apple (или из уже установленных в системе), остальное — из открытого кода Telegram.
 */
import { app, utilityProcess } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import type { ProgressEvent } from '../../shared/types'
import { FFMPEG } from '../paths'
import { phoneDir } from './dirs'
import { downloadTo, fetchBytes, saveFile } from './fetchFile'

const SF_DMG = 'https://devimages-cdn.apple.com/design/resources/download/SF-Pro.dmg'
const FONTS = ['SF-Pro-Text-Regular.otf', 'SF-Pro-Text-Medium.otf', 'SF-Pro-Text-Semibold.otf', 'SF-Pro-Text-Bold.otf', 'SF-Pro-Display-Regular.otf', 'SF-Pro-Display-Medium.otf', 'SF-Pro.ttf']
// версии закреплены: переименуют файл в новой — набор не сломается
const TG = 'https://raw.githubusercontent.com/TelegramMessenger/Telegram-iOS/4334a025cfdfcbf10ed5d98d5f07914797e7c19f/submodules/TelegramUI'
const IOS = 'https://raw.githubusercontent.com/extratone/iOSSystemSounds/04048879c4b16f2372009e1a1d75207647ce16da/caf'
const INPUT = `${TG}/Images.xcassets/Chat/Input/Text`
const ICONS: Record<string, string> = {
  attach: `${INPUT}/IconAttachment.imageset/ModernConversationAttach@3x.png`,
  mic: `${INPUT}/IconMicrophone.imageset/ModernConversationMicButton@3x.png`,
  sticker: `${INPUT}/AccessoryIconStickers.imageset/ConversationInputFieldStickerIcon@3x.png`
}
const SOUNDS: Record<string, string> = {
  key: `${IOS}/key_press_click.caf`,
  modifier: `${IOS}/key_press_modifier.caf`,
  sent: `${TG}/Sounds/MessageSent.mp3`,
  incoming: `${TG}/Sounds/notification.mp3`
}
const PATTERN = `${TG}/Resources/fqv01SQemVIBAAAApND8LDRUhRU.tgv`
const VERSION = '1'

const kitDir = (...p: string[]): string => phoneDir('kit', ...p)
let ready = false

export async function kitReady(): Promise<boolean> {
  if (ready) return true
  ready = (await readFile(kitDir('.complete'), 'utf8').catch(() => '')) === VERSION && FONTS.every((f) => existsSync(kitDir('fonts', f)))
  return ready
}

/** Папка, где уже лежат все нужные шрифты Apple: их ставят вручную на Linux, Windows и macOS. */
async function installedFonts(): Promise<string | null> {
  if (process.env['TS_PHONE_NO_LOCAL_FONTS']) return null
  const home = homedir()
  const roots =
    process.platform === 'win32'
      ? [join(process.env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'), join(process.env['WINDIR'] ?? 'C:\\Windows', 'Fonts')]
      : process.platform === 'darwin'
        ? ['/Library/Fonts', join(home, 'Library', 'Fonts')]
        : [join(home, '.local', 'share', 'fonts'), join(home, '.fonts'), '/usr/local/share/fonts', '/usr/share/fonts']
  const look = async (dir: string, depth: number): Promise<string | null> => {
    const list = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const names = new Set(list.map((f) => f.name))
    if (FONTS.every((f) => names.has(f))) return dir
    if (depth > 0) for (const d of list) if (d.isDirectory()) {
      const hit = await look(join(dir, d.name), depth - 1)
      if (hit) return hit
    }
    return null
  }
  for (const r of roots) {
    const hit = await look(r, 2)
    if (hit) return hit
  }
  return null
}

/** Настоящий ли это файл шрифта: OpenType или TrueType по первым байтам. */
async function isFont(file: string): Promise<boolean> {
  const f = await open(file, 'r').catch(() => null)
  if (!f) return false
  try {
    const b = Buffer.alloc(4)
    await f.read(b, 0, 4, 0)
    return b.toString('latin1') === 'OTTO' || b.readUInt32BE(0) === 0x00010000 || b.toString('latin1') === 'true'
  } finally {
    await f.close()
  }
}

function unpack(dir: string, dmg: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(__dirname, 'phone-unpack-worker.js'), [], { serviceName: 'phone-unpack' })
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      child.kill()
      fn()
    }
    const onAbort = (): void => finish(() => reject(new Error('Отменено')))
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('message', (m: { type: string; message?: string }) => finish(() => (m.type === 'done' ? resolve() : reject(new Error(m.message)))))
    child.on('exit', (code) => finish(() => reject(new Error(`распаковка завершилась с кодом ${code}`))))
    child.postMessage({ dir, dmg, files: FONTS })
  })
}

async function installFonts(step: (value: number, label: string) => void, signal: AbortSignal): Promise<void> {
  if ((await Promise.all(FONTS.map((f) => isFont(kitDir('fonts', f))))).every(Boolean)) return
  await mkdir(kitDir('fonts'), { recursive: true })
  const local = await installedFonts()
  if (local) {
    for (const f of FONTS) await copyFile(join(local, f), kitDir('fonts', f))
    return
  }
  const tmp = phoneDir('kit-tmp')
  await rm(tmp, { recursive: true, force: true })
  await mkdir(tmp, { recursive: true })
  try {
    const mb = (n: number): string => String(Math.round(n / 1048576))
    await downloadTo(SF_DMG, join(tmp, 'sf.dmg'), (done, total) => step(total ? (done / total) * 0.9 : 0, total ? `Скачиваю шрифт Apple: ${mb(done)} из ${mb(total)} МБ` : `Скачиваю шрифт Apple: ${mb(done)} МБ`), signal)
    step(0.91, 'Распаковываю шрифт Apple')
    await unpack(tmp, 'sf.dmg', signal)
    for (const f of FONTS) {
      if (!(await isFont(join(tmp, 'out', f)))) throw new Error(`в пакете Apple нет ${f}`)
      await rename(join(tmp, 'out', f), kitDir('fonts', f))
    }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

let job: { run: Promise<void>; abort: AbortController } | null = null

/** Поставить набор. Второй вызов во время установки ждёт первую. */
export function installKit(emit: (e: ProgressEvent) => void): Promise<void> {
  if (job) return job.run
  const abort = new AbortController()
  const run = (async () => {
    let last = 0
    const step = (value: number, label: string): void => {
      // поток скачивания сообщает о себе сотни раз в секунду, окну хватит десяти
      if (value < 0.9 && Date.now() - last < 100) return
      last = Date.now()
      emit({ stage: 'phone', value, label })
    }
    step(0, 'Ищу шрифт Apple')
    try {
      await installFonts(step, abort.signal)
      emit({ stage: 'phone', value: 0.95, label: 'Скачиваю значки и звуки Telegram' })
      const small = AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)])
      await Promise.all(Object.entries(ICONS).map(async ([name, url]) => saveFile(kitDir('icons', `${name}.png`), await fetchBytes(url, small))))
      await saveFile(kitDir('pattern.svg'), gunzipSync(await fetchBytes(PATTERN, small)))
      await mkdir(kitDir('sound'), { recursive: true })
      for (const [name, url] of Object.entries(SOUNDS)) {
        const raw = kitDir('sound', `${name}.raw`)
        await saveFile(raw, await fetchBytes(url, small))
        await promisify(execFile)(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', kitDir('sound', `${name}.wav`)], { windowsHide: true })
        await rm(raw, { force: true })
      }
    } catch (e) {
      if (abort.signal.aborted) throw new Error('Отменено')
      throw new Error(`Не удалось поставить шрифт Apple и файлы Telegram: ${e instanceof Error ? e.message : String(e)}. Проверь интернет и попробуй ещё раз`)
    }
    await writeFile(kitDir('.complete'), VERSION)
    ready = true
    emit({ stage: 'phone', value: 1, label: 'Готово' })
  })().finally(() => (job = null))
  job = { run, abort }
  return run
}

export const cancelKit = (): void => job?.abort.abort()
app.on('before-quit', cancelKit)
