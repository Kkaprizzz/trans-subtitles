/**
 * Паузы и слова-паразиты: поиск по времени слов из распознавания и вырезание со сдвигом. Чистые функции.
 * Вырез держит «дыхание» (keep) с каждой стороны, чтобы речь не звучала рублено; паразит вырезается целиком.
 */
import { deleteItems, itemEnd, MIN_ITEM, splitItem, trackOf, type Item, type Project } from './project.ts'
import { unloop } from './loop.ts'
import { r3 } from './num.ts'

/** Слова-паразиты: э, эм, эээ, эх, м, мм, хм, гм. Список фиксирован. */
const FILLER = /^(э+м*|э+х+|м+|х+м+|г+м+)$/
export const isFiller = (text: string): boolean => FILLER.test(text.toLowerCase().replace(/[^а-яё]/g, ''))

/** Самый короткий вырез: меньше не режем, шов станет слышен. */
export const MIN_CUT = 0.1

export interface PauseOpts {
  /** пауза от, с: промежуток между словами не короче */
  minPause: number
  /** сколько тишины оставить с каждой стороны разреза, с */
  keep: number
}
export const DEFAULT_PAUSE_OPTS: PauseOpts = { minPause: 0.5, keep: 0.15 }

export interface Cut {
  id: string
  /** кусок таймлайна, из которого вырезается */
  itemId: string
  /** границы выреза на таймлайне, с */
  a: number
  b: number
  kind: 'pause' | 'filler'
  /** для паразита — сами слова */
  text: string
}

/** Что вырезать в видеокусках targets: список по возрастанию времени. Границы — время таймлайна. */
export function findCuts(p: Project, targets: Item[], o: PauseOpts): Cut[] {
  const cuts: Cut[] = []
  // зацикленный кусок проверяется по кругам: паузы повторяются вместе с речью
  for (const it of targets.flatMap(unloop)) {
    if (it.kind !== 'media' || trackOf(p, it.trackId)?.locked) continue
    const words = (p.words[it.mediaId] ?? [])
      .filter((w) => {
        const mid = (w.start + w.end) / 2
        return mid >= it.in && mid < it.out
      })
      .sort((x, y) => x.start - y.start)
    const tl = (t: number): number => it.start + (t - it.in) / it.speed
    const push = (aSrc: number, bSrc: number, kind: Cut['kind'], text: string): void => {
      const a = Math.max(it.start, tl(aSrc))
      const b = Math.min(itemEnd(it), tl(bSrc))
      if (b - a >= MIN_CUT) cuts.push({ id: `${it.id}:${Math.round(a * 1000)}`, itemId: it.id, a: r3(a), b: r3(b), kind, text })
    }
    const n = words.length
    const fill = words.map((w) => isFiller(w.text))
    for (let i = 0; i < n; i++) {
      if (fill[i]) {
        let j = i
        while (j + 1 < n && fill[j + 1]) j++
        const prev = i > 0 ? words[i - 1] : null
        const next = j + 1 < n ? words[j + 1] : null
        const aSrc = prev ? Math.min(prev.end + o.keep, words[i].start) : words[i].start
        const bSrc = next ? Math.max(next.start - o.keep, words[j].end) : words[j].end
        push(aSrc, bSrc, 'filler', words.slice(i, j + 1).map((w) => w.text).join(' '))
        i = j
      } else if (i > 0 && !fill[i - 1]) {
        const gap = words[i].start - words[i - 1].end
        if (gap >= o.minPause) push(words[i - 1].end + o.keep, words[i].start - o.keep, 'pause', '')
      }
    }
  }
  return cuts.sort((x, y) => x.a - y.a)
}

/**
 * Вырезает отрезки со сдвигом: кусок режется по краям выреза, середина удаляется, всё правее на этой дорожке
 * едет влево, связанные субтитры — вместе с видео. Куски на других дорожках остаются на месте. Один проект на выходе:
 * в истории это один шаг.
 */
export function applyCuts(p: Project, cuts: Cut[]): Project {
  let cur = p
  // с конца к началу: правки справа не двигают то, что ещё предстоит резать слева
  for (const c of [...cuts].sort((x, y) => y.a - x.a)) {
    const it = cur.items.find((i) => i.id === c.itemId)
    if (!it || c.a < it.start - 1e-6 || c.b > itemEnd(it) + 1e-6 || c.b - c.a < MIN_CUT / 2) continue
    if (c.b < itemEnd(it) - MIN_ITEM) cur = splitItem(cur, it.id, c.b).p
    let mid = it.id
    if (c.a > it.start + MIN_ITEM) {
      const s = splitItem(cur, it.id, c.a)
      if (!s.id) continue
      cur = s.p
      mid = s.id
    }
    cur = deleteItems(cur, [mid], true)
  }
  return cur
}

/** Сколько секунд уйдёт из таймлайна. */
export const cutTotal = (cuts: Cut[]): number => cuts.reduce((s, c) => s + (c.b - c.a), 0)
