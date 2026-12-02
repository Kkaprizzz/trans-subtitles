/**
 * Что плеер держит готовым помимо кусков на экране: ближайших соседей курсора и недавно показанные.
 * Без этого каждый переход через стык (даже щелчок туда-сюда на паузе) открывает файл заново.
 */
import { itemEnd, tlToSrc, type Item, type Project } from './project.ts'

/** сколько <video> и <audio> держим; то, что играет прямо сейчас, остаётся всегда, даже сверх этого */
export const VIDEO_MAX = 6
export const AUDIO_MAX = 6
/** соседей дальше этого (с таймлайна) заранее не открываем: до них не дотянуться парой щелчков, а в игре их подготовят вовремя */
export const WARM_RANGE = 10
/** на столько секунд раньше конца встаёт предыдущий кусок: его последний кадр, а не кадр за разрезом */
const BACK = 0.04

export interface Neighbour {
  item: Item
  /** секунда файла, на которой кусок ждёт: следующий — на первом кадре, ещё не показанный предыдущий — на последнем */
  want: number
  side: 'prev' | 'next'
  /** расстояние от курсора до ближнего края куска, с таймлайна */
  dist: number
}

/** Ближайшие куски слева и справа от момента t на каждой дорожке; ближние первыми, при равенстве — следующий. */
export function neighbours(p: Project, t: number): Neighbour[] {
  const prev = new Map<string, Item>()
  const next = new Map<string, Item>()
  for (const it of p.items) {
    if (it.kind !== 'media' && it.kind !== 'freeze') continue
    if (itemEnd(it) <= t + 1e-6) {
      const was = prev.get(it.trackId)
      if (!was || itemEnd(it) > itemEnd(was)) prev.set(it.trackId, it)
    } else if (it.start > t + 1e-6) {
      const was = next.get(it.trackId)
      if (!was || it.start < was.start) next.set(it.trackId, it)
    }
  }
  const out: Neighbour[] = []
  for (const it of next.values()) out.push({ item: it, want: it.in, side: 'next', dist: it.start - t })
  for (const it of prev.values()) {
    const want = it.kind === 'freeze' ? it.in : Math.max(it.in, tlToSrc(it, itemEnd(it) - BACK))
    out.push({ item: it, want, side: 'prev', dist: Math.max(0, t - itemEnd(it)) })
  }
  return out.sort((a, b) => a.dist - b.dist || (a.side === b.side ? 0 : a.side === 'next' ? -1 : 1))
}

export interface Slot {
  id: string
  video: boolean
}

/**
 * Какие элементы оставить в пуле: сначала всё нужное сейчас (без ограничений), затем соседи (в порядке списка),
 * затем недавние (свежие первыми) — пока не набралось VIDEO_MAX видео и AUDIO_MAX звуков.
 */
export function keepSlots(wanted: Slot[], near: Slot[], recent: Array<Slot & { used: number }>): Set<string> {
  const keep = new Set<string>()
  let video = 0
  let audio = 0
  const add = (s: Slot, always: boolean): void => {
    if (keep.has(s.id)) return
    if (!always && (s.video ? video >= VIDEO_MAX : audio >= AUDIO_MAX)) return
    keep.add(s.id)
    if (s.video) video++
    else audio++
  }
  for (const s of wanted) add(s, true)
  for (const s of near) add(s, false)
  for (const s of [...recent].sort((a, b) => b.used - a.used)) add(s, false)
  return keep
}
