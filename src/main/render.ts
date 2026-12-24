/**
 * Скрытое offscreen-окно со страницей render.html: меряет раскладку подписей для ASS (субтитры рисует libass)
 * и рисует картинки надписей и фигур для экспорта.
 *
 * Важные ограничения, найденные опытом (см. память проекта):
 *  - окно offscreen на Linux не больше экрана, поэтому размер кадра задаём не окном,
 *    а подменой вьюпорта через Emulation.setDeviceMetricsOverride;
 *  - второе offscreen-окно после destroy() не грузит страницу, поэтому окно одно на всё приложение.
 */
import { BrowserWindow, type WebContents } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Plate } from '../shared/plate'
import type { Box } from '../shared/reveal'
import { shapeBox, type Shape } from '../shared/shape'
import type { SubtitleStyle } from '../shared/timeline'
import type { Word } from '../shared/types'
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

/**
 * Окно одно, а клипы экспортируются параллельно: обращения к странице (замер подписей, картинки надписей) идут
 * строго по очереди — иначе один клип перезагружал бы страницу посреди работы другого.
 */
let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => undefined)
  return run
}

export function disposeRenderWindow(): void {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}

async function loadRenderPage(w: BrowserWindow, page = 'render.html'): Promise<void> {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) await w.loadURL(`${dev}/${page}`)
  else await w.loadFile(join(__dirname, `../renderer/${page}`))
}

/** Своя страница в том же скрытом окне (режим «Телефон»): вьюпорт w×h пикселей. Очередь общая. */
export function withRenderPage<T>(page: string, view: { w: number; h: number }, fn: (wc: WebContents) => Promise<T>): Promise<T> {
  return exclusive(async () => {
    const w = getWindow()
    await loadRenderPage(w, page)
    await w.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: view.w, height: view.h, deviceScaleFactor: 1, mobile: false })
    return fn(w.webContents)
  })
}

/** Раскладка всех фраз подписи в кадре W×H (для генератора ASS). */
export function captionPageLayout(words: Word[], style: SubtitleStyle, W: number, H: number): Promise<PhraseLayout[]> {
  return exclusive(() => captionPageLayoutNow(words, style, W, H))
}

async function captionPageLayoutNow(words: Word[], style: SubtitleStyle, W: number, H: number): Promise<PhraseLayout[]> {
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

/**
 * Надпись или фигура в PNG с прозрачностью (кадр W×H) — для вставки в экспорт. Окно то же, что у субтитров, одно на всё.
 * Возвращает прямоугольник вокруг нарисованного, пиксели кадра (по нему идёт «Раскрытие»).
 */
export function renderLayerPng(draw: LayerDraw, W: number, H: number, outPath: string): Promise<Box> {
  return exclusive(() => renderLayerPngNow(draw, W, H, outPath))
}

async function renderLayerPngNow(draw: LayerDraw, W: number, H: number, outPath: string): Promise<Box> {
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
  const drawn = (await wc.executeJavaScript(draws)) as Box | undefined
  const box = draw.shape ? shapeBox(draw.shape, W, H) : (drawn ?? { x0: 0, y0: 0, x1: W, y1: H })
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
  return box
}
