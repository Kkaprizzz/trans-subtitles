/**
 * Видеокарта для экспорта: какие карты есть, какая из них реально кодирует H.264 (пробным кодированием), читает ли
 * карта AV1 (Windows). Проверка идёт один раз в фоне при запуске и по кнопке «Проверить снова».
 * Windows — встроенный ffmpeg (в нём есть NVENC, AMF, Quick Sync, d3d11va). Linux — встроенный ffmpeg видеокарту не
 * умеет, поэтому кодирует системный ffmpeg, если он есть и умеет.
 */
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiOrder, GPU_API_VENDOR, GPU_CODEC, gpuProbeArgs, vendorName, type GpuApi, type GpuEncoder, type GpuStatus } from '../shared/gpu'
import { getAppSettings } from './appSettings'
import { FFMPEG } from './paths'

const run = (cmd: string, args: string[], timeout = 20000): Promise<{ ok: boolean; out: string; err: string }> =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 1 << 22 }, (e, stdout, stderr) => resolve({ ok: !e, out: String(stdout), err: String(stderr) }))
  })

interface Card {
  vendor: string
  name: string
  /** Linux: узел для VAAPI */
  node?: string
}

/** Видеокарты с названиями (где получилось узнать). */
async function listCards(): Promise<Card[]> {
  if (process.platform === 'linux') {
    const out: Card[] = []
    let nodes: string[] = []
    try {
      nodes = readdirSync('/sys/class/drm').filter((n) => /^renderD\d+$/.test(n))
    } catch {
      nodes = []
    }
    for (const n of nodes.sort()) {
      try {
        const v = readFileSync(`/sys/class/drm/${n}/device/vendor`, 'utf8').trim()
        const d = readFileSync(`/sys/class/drm/${n}/device/device`, 'utf8').trim()
        const vendor = vendorName(parseInt(v, 16)) || v
        // «NVIDIA Corporation GA107 [GeForce RTX 2050]» → «NVIDIA GeForce RTX 2050»
        const l = await run('lspci', ['-d', `${v.replace(/^0x/, '')}:${d.replace(/^0x/, '')}`], 5000)
        const m = /\[([^\]]+)\][^[]*$/.exec(l.out.split('\n')[0] ?? '')
        const model = m ? m[1] : ''
        out.push({ vendor, name: model ? `${vendor} ${model}` : vendor, node: `/dev/dri/${n}` })
      } catch {
        /* узел без устройства — пропускаем */
      }
    }
    return out
  }
  if (process.platform === 'win32') {
    const r = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name'], 15000)
    const names = r.out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    if (names.length) {
      return names.map((name) => ({ name, vendor: /nvidia|geforce|quadro|rtx/i.test(name) ? 'NVIDIA' : /amd|radeon/i.test(name) ? 'AMD' : /intel|iris|uhd|arc/i.test(name) ? 'Intel' : '' }))
    }
  }
  // запасной путь: Chromium знает хотя бы производителей
  try {
    const info = (await app.getGPUInfo('basic')) as { gpuDevice?: Array<{ vendorId?: number }> }
    return (info.gpuDevice ?? []).map((g) => vendorName(g.vendorId ?? 0)).filter(Boolean).map((vendor) => ({ vendor, name: vendor }))
  } catch {
    return []
  }
}

/** ffmpeg, которым кодировать на видеокарте, или null. */
async function encoderFfmpeg(codec: string): Promise<string | null> {
  const candidates =
    process.platform === 'linux'
      ? [...new Set(['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', ...(process.env['PATH'] ?? '').split(':').filter(Boolean).map((d) => join(d, 'ffmpeg'))])]
      : [FFMPEG]
  for (const ff of candidates) {
    if (!existsSync(ff)) continue
    const r = await run(ff, ['-hide_banner', '-encoders'])
    if (r.ok && new RegExp(`\\s${codec}\\s`).test(r.out)) return ff
  }
  return null
}

/** Крошечный AV1-файл для проверки чтения AV1 видеокартой (лежит рядом с приложением). */
function av1ProbeFile(): string {
  const packaged = join(process.resourcesPath ?? '', 'av1-probe.mkv')
  return existsSync(packaged) ? packaged : join(app.getAppPath(), 'resources', 'av1-probe.mkv')
}

let status: GpuStatus = { mode: 'auto', checking: false, encoder: null, failed: false, cards: [], av1Gpu: null, note: null }
let detecting: Promise<GpuStatus> | null = null

async function detect(): Promise<GpuStatus> {
  const mode = (await getAppSettings()).gpuEncode
  status = { ...status, mode, checking: true }
  const cards = await listCards()
  let encoder: GpuEncoder | null = null
  let note: string | null = null
  // TS_GPU=off — для автотестов: видеокарту не искать
  if (process.env['TS_GPU'] === 'off') note = 'отключено для проверки'
  else {
    let anyFfmpeg = false
    for (const api of apiOrder(process.platform)) {
      const ff = await encoderFfmpeg(GPU_CODEC[api])
      if (!ff) continue
      anyFfmpeg = true
      const tries: Array<{ card: string; device?: string }> =
        api === 'vaapi'
          ? cards.filter((c) => c.node).map((c) => ({ card: c.name, device: c.node }))
          : [{ card: cards.find((c) => c.vendor === GPU_API_VENDOR[api])?.name ?? GPU_API_VENDOR[api] }]
      for (const t of tries) {
        const r = await run(ff, gpuProbeArgs({ api, device: t.device }))
        if (r.ok) {
          encoder = { api, card: t.card, device: t.device, ffmpeg: ff === FFMPEG ? undefined : ff }
          break
        }
      }
      if (encoder) break
    }
    if (!encoder) note = process.platform === 'linux' && !anyFfmpeg ? 'нет системного ffmpeg с поддержкой видеокарты' : cards.length ? 'видеокарта не кодирует H.264' : 'видеокарта не найдена'
  }
  // Windows: читает ли карта AV1 (иначе AV1 идёт через медленный libaom)
  let av1Gpu: boolean | null = null
  if (process.platform === 'win32' && process.env['TS_GPU'] !== 'off') {
    const sample = av1ProbeFile()
    av1Gpu = existsSync(sample) ? (await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-hwaccel', 'd3d11va', '-i', sample, '-f', 'null', '-'])).ok : false
  }
  status = { mode, checking: false, encoder, failed: status.failed, cards: cards.map((c) => c.name), av1Gpu, note }
  return status
}

/** Текущее состояние; первая просьба запускает проверку. */
export function gpuStatus(): GpuStatus {
  if (!detecting) detecting = detect()
  return status
}

/** Дождаться проверки и вернуть состояние. */
export async function gpuReady(): Promise<GpuStatus> {
  if (!detecting) detecting = detect()
  return detecting
}

/** «Проверить снова»: заново ищет карту; снимает отметку о сбое. */
export async function recheckGpu(): Promise<GpuStatus> {
  status = { ...status, failed: false }
  detecting = detect()
  return detecting
}

/** Режим из настроек поменялся — показать сразу, без новой проверки. */
export async function gpuModeChanged(): Promise<GpuStatus> {
  status = { ...status, mode: (await getAppSettings()).gpuEncode }
  return status
}

/** Карта упала при экспорте: до перезапуска приложения кодируем процессором. */
export function markGpuFailed(): void {
  status = { ...status, failed: true }
}

/** Кодировщик для экспорта H.264 или null (выключено, не нашлось, сбоила в этой сессии). */
export async function exportEncoder(): Promise<GpuEncoder | null> {
  const s = await gpuReady()
  const mode = (await getAppSettings()).gpuEncode
  if (mode === 'off' || s.failed) return null
  return s.encoder
}

/** Читает ли видеокарта AV1 (только Windows; на Linux встроенный ffmpeg читает AV1 сам через dav1d). */
export async function av1OnGpu(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  return (await gpuReady()).av1Gpu === true
}

export type { GpuApi }
