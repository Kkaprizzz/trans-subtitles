/**
 * Страница рендера. Живёт в скрытом offscreen-окне главного процесса, который
 * вызывает __init один раз и затем __frame(t) на каждый кадр перед снимком.
 */
import './fonts'
import { fontFamilyOf } from '../../shared/fonts'
import { buildPhrases, captionAt, type Phrase, type SubtitleStyle } from '../../shared/timeline'
import type { Word } from '../../shared/types'
import type { Plate } from '../../shared/plate'
import type { Shape } from '../../shared/shape'
import { fillShape } from './shapeDom'
import { createCaptionView, setupStage, type CaptionView } from './caption'
import type { PhraseLayout, WordBox } from '../../shared/ass'
import { fillPlate, loadPlateFont } from './plateDom'
import { loadCustomFont } from './customFont'

interface InitConfig {
  words: Word[]
  style: SubtitleStyle
  /** CSS-цвет сплошного фона или null для прозрачного */
  background: string | null
}

declare global {
  interface Window {
    __init(cfg: InitConfig): Promise<void>
    __frame(t: number): Promise<void>
    /**
     * Полоса кадра по вертикали, где может оказаться текст подписей (с запасом на тень, обводку и появление):
     * экспорт снимает и передаёт только её, а не весь кадр. null — подписей нет.
     */
    __band(): { y0: number; y1: number } | null
    /** Раскладка каждой фразы в покое для генератора ASS (shared/ass.ts): кегль, центр блока, плашка, слова и буквы, px кадра. */
    __layout(): PhraseLayout[]
    /** нарисовать одну текстовую плашку на прозрачном фоне кадра W×H */
    __plate(cfg: { plate: Plate; W: number; H: number; flipH?: boolean; flipV?: boolean }): Promise<void>
    __shape(cfg: { shape: Shape; W: number; H: number; flipH?: boolean; flipV?: boolean }): Promise<void>
  }
}

let words: Word[] = []
let phrases: Phrase[] = []
let style: SubtitleStyle
let view: CaptionView

window.__init = async (cfg) => {
  words = cfg.words
  style = cfg.style
  phrases = buildPhrases(words, style)
  const bg = cfg.background ?? 'transparent'
  document.documentElement.style.background = bg
  document.body.style.background = bg

  const stage = document.getElementById('stage')!
  setupStage(stage)
  stage.textContent = ''
  view = createCaptionView(stage)

  // Подгружаем нужное начертание заранее, чтобы первый кадр не вышел запасным шрифтом.
  if (style.font === 'custom' && style.customFontPath) {
    if (!(await loadCustomFont(style.customFontPath))) throw new Error('Не удалось загрузить файл своего шрифта')
  }
  const family = fontFamilyOf(style)
  let sample = [...new Set(words.map((w) => w.text).join(''))].join('') + 'АаЯя'
  if (style.uppercase) sample += sample.toUpperCase()
  await document.fonts.load(`${style.weight} 40px ${family}`, sample)
  await document.fonts.ready

  view.configure(words, phrases, style, family)
  view.render(null)
}

window.__frame = (t) => {
  view.render(captionAt(words, phrases, style, t))
  // два rAF: стиль применён и закоммичен в композитор до снимка
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

window.__band = () => {
  const stage = document.getElementById('stage')!
  let y0 = Infinity
  let y1 = -Infinity
  let pad = 0
  // каждая фраза целиком, каждое её слово по очереди активно на пике «попа» (так подпись занимает больше всего места)
  for (let pi = 0; pi < phrases.length; pi++) {
    const ph = phrases[pi]
    for (let k = ph.first; k <= ph.last; k++) {
      view.render({ phrase: pi, active: k, enter: 1, pop: 1, typed: Number.MAX_SAFE_INTEGER })
      for (const el of stage.querySelectorAll<HTMLElement>('*')) {
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) continue
        y0 = Math.min(y0, r.top)
        y1 = Math.max(y1, r.bottom)
      }
    }
    // запас: тень (сдвиг + размытие), обводка, подъём при появлении и выносные элементы букв (Й, ударения)
    const span = stage.querySelector<HTMLElement>('[data-word]') ?? stage.firstElementChild?.firstElementChild
    if (span instanceof HTMLElement) {
      const cs = getComputedStyle(span)
      const fs = parseFloat(cs.fontSize) || 0
      const nums = (cs.textShadow.match(/-?[\d.]+px/g) ?? []).map((x) => Math.abs(parseFloat(x)))
      // text-shadow: сдвиг x, сдвиг y, размытие — размытие тянется примерно на свой радиус в каждую сторону
      const shadow = nums.length >= 3 ? nums[0] + nums[1] + nums[2] * 2 : 0
      const stroke = parseFloat(cs.getPropertyValue('-webkit-text-stroke-width')) || 0
      pad = Math.max(pad, shadow + stroke + fs * 0.35 + 8)
    }
  }
  view.render(null)
  if (!Number.isFinite(y0) || !Number.isFinite(y1)) return null
  return { y0: y0 - pad, y1: y1 + pad }
}

window.__layout = () => {
  const stage = document.getElementById('stage')!
  const up = (t: string): string => (style.uppercase ? t.toLocaleUpperCase('ru') : t)
  const box = (r: DOMRect): { x: number; y: number; w: number; h: number } => ({ x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height })
  const out: PhraseLayout[] = []
  for (let pi = 0; pi < phrases.length; pi++) {
    // фраза в покое: появилась полностью, ни одно слово не подскочило
    view.render({ phrase: pi, active: -1, enter: 1, pop: 0, typed: Number.MAX_SAFE_INTEGER })
    const block = stage.firstElementChild as HTMLElement
    const plate = block.firstElementChild as HTMLElement
    const b = block.getBoundingClientRect()
    const words: WordBox[] = []
    for (const el of block.querySelectorAll<HTMLElement>('[data-word]')) {
      const wb: WordBox = { idx: Number(el.dataset.word), text: up(el.textContent ?? ''), ...box(el.getBoundingClientRect()) }
      if (style.mode === 'typewriter') wb.letters = [...el.children].map((l) => ({ text: up(l.textContent ?? ''), ...box(l.getBoundingClientRect()) }))
      words.push(wb)
    }
    const pr = plate.getBoundingClientRect()
    out.push({
      fontPx: parseFloat(getComputedStyle(block).fontSize),
      cx: b.left + b.width / 2,
      cy: b.top + b.height / 2,
      plate: style.plateOn ? { x: pr.left, y: pr.top, w: pr.width, h: pr.height, r: parseFloat(getComputedStyle(plate).borderTopLeftRadius) || 0 } : null,
      words
    })
  }
  view.render(null)
  return out
}

window.__plate = async (cfg) => {
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  const stage = document.getElementById('stage')!
  stage.textContent = ''
  stage.style.position = 'relative'
  stage.style.overflow = 'hidden'
  const el = document.createElement('div')
  stage.appendChild(el)
  await loadPlateFont(cfg.plate)
  await document.fonts.ready
  fillPlate(el, cfg.plate, cfg.W, cfg.H, { h: !!cfg.flipH, v: !!cfg.flipV })
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

window.__shape = async (cfg) => {
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  const stage = document.getElementById('stage')!
  stage.textContent = ''
  stage.style.position = 'relative'
  stage.style.overflow = 'hidden'
  const el = document.createElement('div')
  stage.appendChild(el)
  fillShape(el, cfg.shape, cfg.W, cfg.H, { h: !!cfg.flipH, v: !!cfg.flipV })
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}
