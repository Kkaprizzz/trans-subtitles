/**
 * Рендер оверлея: страница render.html в скрытом offscreen-окне -> кадры BGRA -> ffmpeg.
 *
 * Важные ограничения, найденные опытом (см. память проекта):
 *  - окно offscreen на Linux не больше экрана, поэтому размер кадра задаём не окном,
 *    а подменой вьюпорта через Emulation.setDeviceMetricsOverride;
 *  - второе offscreen-окно после destroy() не грузит страницу, поэтому окно одно на всё приложение;
 *  - кадры приходят с premultiplied-альфой, ffmpeg переводит её в обычную через unpremultiply.
 */
import { BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import type { Plate } from '../shared/plate'
import type { Shape } from '../shared/shape'
import { buildPhrases, captionAt, frameKey, type SubtitleStyle } from '../shared/timeline'
import type { ProgressEvent, RenderFormat, RenderRequest, RenderResult, Word } from '../shared/types'
import { FFMPEG } from './paths'
import { even } from '../shared/num'
import type { PhraseLayout } from '../shared/ass'

export interface CancelToken {
  cancelled: boolean
}

let win: BrowserWindow | null = null

function getWindow(): BrowserWindow {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    focusable: false,
    webPreferences: { offscreen: true, contextIsolation: true, sandbox: true }
  })
  win.webContents.setFrameRate(240)
  win.webContents.debugger.attach('1.3')
  return win
}

export function disposeRenderWindow(): void {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}

async function loadRenderPage(w: BrowserWindow): Promise<void> {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) await w.loadURL(`${dev}/render.html`)
  else await w.loadFile(join(__dirname, '../renderer/render.html'))
}


export interface CaptionFrames {
  /** BGRA premultiplied, W×H; одинаковые кадры не перерисовываются, отдаётся тот же буфер */
  frame(t: number): Promise<Buffer>
  /** сколько кадров реально нарисовано */
  readonly drawn: number
}

/**
 * Готовит страницу подписей в offscreen-окне и отдаёт кадры по времени.
 * Окно одно на приложение, поэтому одновременно работает только один такой генератор.
 */
/** Текст подписи упёрся в край полосы: слой надо перерисовать полным кадром. */
export class BandClipped extends Error {
  constructor() {
    super('Подпись не влезла в полосу')
  }
}

/** Полоса кадра для снимка: только она рисуется, передаётся в ffmpeg и накладывается на видео. */
export interface Band {
  y: number
  h: number
}

export async function openCaptionFrames(
  words: Word[],
  style: SubtitleStyle,
  W: number,
  H: number,
  background: string | null,
  band?: Band
): Promise<CaptionFrames> {
  const w = getWindow()
  const wc = w.webContents
  const dbg = wc.debugger
  await loadRenderPage(w)
  await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
  const bg = background ? { ...hexToRgb(background), a: 1 } : { r: 0, g: 0, b: 0, a: 0 }
  await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: bg })
  await wc.executeJavaScript(`window.__init(${JSON.stringify({ words, style, background })})`)

  const phrases = buildPhrases(words, style)
  let prevKey: string | null = null
  let buf: Buffer | null = null
  let drawn = 0
  return {
    get drawn() {
      return drawn
    },
    async frame(t: number): Promise<Buffer> {
      const key = frameKey(captionAt(words, phrases, style, t))
      if (key !== prevKey || !buf) {
        await wc.executeJavaScript(`window.__frame(${t})`)
        const img = band ? await wc.capturePage({ x: 0, y: band.y, width: W, height: band.h }) : await wc.capturePage()
        const size = img.getSize()
        const wantH = band ? band.h : H
        if (size.width !== W || size.height !== wantH) {
          throw new Error(`Chromium отдал кадр ${size.width}×${size.height} вместо ${W}×${wantH}`)
        }
        buf = img.toBitmap()
        // страховка: в крайних строках полосы (если это не край кадра) не должно быть ни одного видимого пикселя,
        // иначе подпись срезана — слой перерисуется полным кадром
        if (band && edgeTouched(buf, W, band.h, band.y > 0, band.y + band.h < H)) throw new BandClipped()
        prevKey = key
        drawn++
      }
      return buf
    }
  }
}

/** Есть ли непрозрачные пиксели в верхней/нижней строке кадра BGRA (stride = w*4). */
function edgeTouched(buf: Buffer, w: number, h: number, top: boolean, bottom: boolean): boolean {
  const rowHas = (y: number): boolean => {
    const base = y * w * 4
    for (let x = 0; x < w; x++) if (buf[base + x * 4 + 3] !== 0) return true
    return false
  }
  return (top && rowHas(0)) || (bottom && rowHas(h - 1))
}

/**
 * Полоса, где может оказаться текст подписей (страница меряет все фразы на пике анимации и добавляет запас).
 * null — полоса почти во весь кадр или подписей нет: тогда снимается весь кадр, как раньше.
 */
export async function measureCaptionBand(words: Word[], style: SubtitleStyle, W: number, H: number): Promise<Band | null> {
  const w = getWindow()
  const wc = w.webContents
  await loadRenderPage(w)
  await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
  await wc.executeJavaScript(`window.__init(${JSON.stringify({ words, style, background: null })})`)
  const r = (await wc.executeJavaScript('window.__band()')) as { y0: number; y1: number } | null
  if (!r) return null
  const y = Math.max(0, Math.floor(r.y0 / 2) * 2)
  const bottom = Math.min(H, Math.ceil(r.y1 / 2) * 2)
  const h = bottom - y
  if (h < 2 || h > H * 0.85) return null
  return { y, h }
}

/** Раскладка всех фраз подписи в кадре W×H (для генератора ASS). */
export async function captionPageLayout(words: Word[], style: SubtitleStyle, W: number, H: number): Promise<PhraseLayout[]> {
  const w = getWindow()
  const wc = w.webContents
  await loadRenderPage(w)
  await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
  await wc.executeJavaScript(`window.__init(${JSON.stringify({ words, style, background: null })})`)
  return (await wc.executeJavaScript('window.__layout()')) as PhraseLayout[]
}

/** Что нарисовать в слое: надпись или фигура, с зеркалом (оно рисуется внутри картинки слоя). */
export interface LayerDraw {
  plate?: Plate
  shape?: Shape
  flipH: boolean
  flipV: boolean
}

/** Надпись или фигура в PNG с прозрачностью (кадр W×H) — для вставки в экспорт. Окно то же, что у субтитров, одно на всё. */
export async function renderLayerPng(draw: LayerDraw, W: number, H: number, outPath: string): Promise<void> {
  const w = getWindow()
  const wc = w.webContents
  const dbg = wc.debugger
  await loadRenderPage(w)
  // вьюпорт и фон ставим заново при каждом слое: после загрузки страницы они сбрасываются; снимок при сбое Chromium
  // (UnknownVizError на подряд идущих слоях) повторяем — окно одно, пересоздавать его нельзя
  const prepare = async (): Promise<void> => {
    await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
    await dbg.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  }
  await prepare()
  const cfg = JSON.stringify({ plate: draw.plate, shape: draw.shape, W, H, flipH: draw.flipH, flipV: draw.flipV })
  const draws = draw.shape ? `window.__shape(${cfg})` : `window.__plate(${cfg})`
  await wc.executeJavaScript(draws)
  let img = await wc.capturePage().catch(() => null)
  for (let attempt = 0; attempt < 4 && (!img || img.isEmpty()); attempt++) {
    await new Promise((r) => setTimeout(r, 150 * (attempt + 1)))
    await prepare()
    await wc.executeJavaScript(draws)
    img = await wc.capturePage().catch(() => null)
  }
  if (!img) throw new Error('Не удалось нарисовать слой надписи или фигуры')
  const size = img.getSize()
  if (size.width !== W || size.height !== H) throw new Error(`Chromium отдал кадр ${size.width}×${size.height} вместо ${W}×${H}`)
  await writeFile(outPath, img.toPNG())
}

const CRF: Record<RenderRequest['quality'], number> = { high: 14, medium: 18, small: 23 }

function encoderArgs(format: RenderFormat, quality: RenderRequest['quality']): string[] {
  const bt709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']
  switch (format) {
    case 'prores4444':
      return [
        '-vf', 'format=gbrap,unpremultiply=inplace=1,scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le',
        '-c:v', 'prores_ks', '-profile:v', '4444', '-vendor', 'apl0', '-alpha_bits', '16',
        '-pix_fmt', 'yuva444p10le', ...bt709
      ]
    case 'animation':
      return ['-vf', 'format=gbrap,unpremultiply=inplace=1,format=argb', '-c:v', 'qtrle', '-pix_fmt', 'argb']
    case 'h264-green':
      return [
        '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', String(CRF[quality]), '-profile:v', 'high',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...bt709, '-color_range', 'tv'
      ]
  }
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!m) throw new Error(`Цвет фона должен быть вида #RRGGBB, получено «${hex}»`)
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function validate(req: RenderRequest): void {
  const ok = (v: number, lo: number, hi: number): boolean => Number.isFinite(v) && v >= lo && v <= hi
  if (!ok(req.width, 16, 7680) || !ok(req.height, 16, 7680)) throw new Error('Размер кадра вне допустимого диапазона 16…7680')
  if (!ok(req.fps, 1, 120)) throw new Error('FPS вне допустимого диапазона 1…120')
  if (!ok(req.duration, 0.1, 4 * 3600)) throw new Error('Длительность вне допустимого диапазона')
  if (req.withAudio && !req.sourcePath) throw new Error('Для звука нужен исходный файл')
  if (!Array.isArray(req.words) || req.words.length === 0) throw new Error('Нет слов для рендера: сначала распознай речь')
}

export async function renderOverlay(
  req: RenderRequest,
  outputPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken,
  band?: Band
): Promise<RenderResult> {
  validate(req)
  const W = even(req.width)
  const H = even(req.height)
  const fps = req.fps
  const total = Math.max(1, Math.ceil(req.duration * fps))
  const green = req.format === 'h264-green'
  const started = Date.now()

  // слой для экспорта может сниматься полосой (только там, где бывает текст): кадр ffmpeg тогда W×band.h
  const frames = await openCaptionFrames(req.words, req.style, W, H, green ? req.greenColor : null, band)
  const frameH = band ? band.h : H

  // Звук исходника кладём в тот же файл; видеодорожку исходника не берём (map только 0:v и 1:a).
  const audioInputArgs = req.withAudio ? ['-i', req.sourcePath as string] : []
  const audioOutputArgs = req.withAudio
    ? [
        '-map', '0:v:0', '-map', '1:a:0',
        ...(green ? ['-c:a', 'aac', '-b:a', '256k'] : ['-c:a', 'pcm_s16le']),
        '-ar', '48000',
        // звук не длиннее картинки (кадров ceil, поэтому видео может быть чуть длиннее аудио)
        '-t', (total / fps).toFixed(3)
      ]
    : ['-an']

  const ff = spawn(
    FFMPEG,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${W}x${frameH}`, '-framerate', String(fps),
      '-i', 'pipe:0',
      ...audioInputArgs,
      ...encoderArgs(req.format, req.quality),
      ...audioOutputArgs,
      outputPath
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] }
  )
  let ffErr = ''
  ff.stderr.on('data', (d) => (ffErr += d))
  let stdinError: Error | null = null
  ff.stdin.on('error', (e) => (stdinError = e))
  const exited = new Promise<number | null>((resolve) => ff.on('close', resolve))
  const spawnFailed = new Promise<never>((_, reject) => ff.on('error', reject))

  const fail = (): Error =>
    new Error(`ffmpeg: ${ffErr.trim().split('\n').pop() || (stdinError as Error | null)?.message || 'неизвестная ошибка'}`)

  try {
    for (let i = 0; i < total; i++) {
      if (cancel.cancelled) throw new Error('Отменено')
      if (stdinError) throw fail()
      const buf = await frames.frame(i / fps)
      if (!ff.stdin.write(buf)) await Promise.race([once(ff.stdin, 'drain'), spawnFailed])

      if (i % 20 === 0 || i === total - 1) {
        emit({ stage: 'render', value: (i + 1) / total, label: `Рендер: кадр ${i + 1} из ${total}` })
      }
    }
    ff.stdin.end()
    const code = await exited
    if (code !== 0) throw fail()
  } catch (e) {
    ff.stdin.destroy()
    ff.kill('SIGKILL')
    await exited
    const { rm } = await import('node:fs/promises')
    await rm(outputPath, { force: true })
    throw e
  }

  return {
    path: outputPath,
    seconds: (Date.now() - started) / 1000,
    frames: total,
    drawnFrames: frames.drawn,
    bytes: (await stat(outputPath)).size
  }
}
