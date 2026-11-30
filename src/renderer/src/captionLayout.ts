/**
 * Раскладка фраз подписи для генератора ASS (shared/ass.ts): одна функция и для страницы экспорта, и для плеера —
 * поэтому субтитры в предпросмотре и в готовом ролике встают одинаково.
 */
import type { PhraseLayout, WordBox } from '../../shared/ass'
import type { Phrase, SubtitleStyle } from '../../shared/timeline'
import type { CaptionView } from './caption'

/**
 * Меряет фразы в покое (появились полностью, без «попа»). stage — сцена размером с кадр (px кадра = px сцены),
 * view — подпись, настроенная на эти слова и стиль. only — какие фразы мерить (остальные — null).
 */
export function measureLayouts(stage: HTMLElement, view: CaptionView, phrases: Phrase[], style: SubtitleStyle, only?: (pi: number) => boolean): Array<PhraseLayout | null> {
  const up = (t: string): string => (style.uppercase ? t.toLocaleUpperCase('ru') : t)
  const origin = stage.getBoundingClientRect()
  const box = (r: DOMRect): { x: number; y: number; w: number; h: number } => ({ x: r.left - origin.left + r.width / 2, y: r.top - origin.top + r.height / 2, w: r.width, h: r.height })
  const out: Array<PhraseLayout | null> = []
  for (let pi = 0; pi < phrases.length; pi++) {
    if (only && !only(pi)) {
      out.push(null)
      continue
    }
    view.render({ phrase: pi, active: -1, enter: 1, pop: 0, typed: Number.MAX_SAFE_INTEGER })
    const block = stage.lastElementChild as HTMLElement
    const plate = block.firstElementChild as HTMLElement
    const b = box(block.getBoundingClientRect())
    const words: WordBox[] = []
    for (const el of block.querySelectorAll<HTMLElement>('[data-word]')) {
      const wb: WordBox = { idx: Number(el.dataset.word), text: up(el.textContent ?? ''), ...box(el.getBoundingClientRect()) }
      if (style.mode === 'typewriter') wb.letters = [...el.children].map((l) => ({ text: up(l.textContent ?? ''), ...box(l.getBoundingClientRect()) }))
      words.push(wb)
    }
    const pr = plate.getBoundingClientRect()
    out.push({
      fontPx: parseFloat(getComputedStyle(block).fontSize),
      cx: b.x,
      cy: b.y,
      plate: style.plateOn ? { x: pr.left - origin.left, y: pr.top - origin.top, w: pr.width, h: pr.height, r: parseFloat(getComputedStyle(plate).borderTopLeftRadius) || 0 } : null,
      words
    })
  }
  view.render(null)
  return out
}
