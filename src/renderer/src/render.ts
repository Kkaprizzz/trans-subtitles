/**
 * Страница рендера в скрытом offscreen-окне главного процесса: меряет раскладку подписей для ASS (__init, затем
 * __layout) и рисует картинки надписей и фигур (__plate, __shape). Сами субтитры рисует libass.
 */
import './fonts'
import { fontFamilyOf } from '../../shared/fonts'
import { buildPhrases, type Phrase, type SubtitleStyle } from '../../shared/timeline'
import type { Word } from '../../shared/types'
import type { Plate } from '../../shared/plate'
import type { Shape } from '../../shared/shape'
import { fillShape } from './shapeDom'
import { createCaptionView, setupStage, type CaptionView } from './caption'
import type { PhraseLayout } from '../../shared/ass'
import { measureLayouts } from './captionLayout'
import { fillPlate, loadPlateFont, plateBox } from './plateDom'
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
    /** Раскладка каждой фразы в покое для генератора ASS (shared/ass.ts): кегль, центр блока, плашка, слова и буквы, px кадра. */
    __layout(): PhraseLayout[]
    /** нарисовать одну текстовую плашку на прозрачном фоне кадра W×H */
    /** возвращает прямоугольник вокруг текста, пиксели кадра */
    __plate(cfg: { plate: Plate; W: number; H: number; flipH?: boolean; flipV?: boolean }): Promise<{ x0: number; y0: number; x1: number; y1: number }>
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

window.__layout = () => measureLayouts(document.getElementById('stage')!, view, phrases, style) as PhraseLayout[]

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
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  return plateBox(el, cfg.plate, cfg.W, cfg.H)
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
