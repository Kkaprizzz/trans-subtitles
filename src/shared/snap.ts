/**
 * Привязка на таймлайне. Цели трёх рангов: края кусков (0) → курсор, метки, рамки клипов, ноль (1) → границы слов (2).
 * Из всех целей в радиусе берётся цель младшего ранга, среди равных — ближайшая. Чистые функции.
 */
import { itemEnd, subsOf, type Project, type TlWord } from './project.ts'
import { r3 } from './num.ts'

export interface SnapTarget {
  t: number
  /** ранг: 0 — край куска, 1 — курсор/метка/рамка/ноль, 2 — граница слова */
  rank: 0 | 1 | 2
}

export interface SnapOpts {
  /** куски, чьи края не цели: тянутый кусок и его связанные субтитры (иначе они «держат» его на месте) */
  except?: string[]
  cursor?: number
  /** рамки клипов на таймлайне */
  clips?: Array<{ start: number; end: number }>
  /** слова субтитров на таймлайне; нужны только при крупном масштабе */
  words?: TlWord[]
}

/** Масштаб (px на секунду), с которого цели-слова включаются: мельче они слипаются в сплошной ряд. */
export const WORD_SNAP_PPS = 60

/** Куски, края которых не должны притягивать тянутый кусок: он сам и привязанные к нему субтитры. */
export const exceptFor = (p: Project, id: string): string[] => [id, ...subsOf(p, id).map((s) => s.id)]

export function snapTargets(p: Project, o: SnapOpts = {}): SnapTarget[] {
  const out: SnapTarget[] = [{ t: 0, rank: 1 }]
  const skip = new Set(o.except ?? [])
  for (const it of p.items) {
    if (skip.has(it.id)) continue
    out.push({ t: it.start, rank: 0 }, { t: r3(itemEnd(it)), rank: 0 })
  }
  if (o.cursor !== undefined) out.push({ t: o.cursor, rank: 1 })
  for (const m of p.markers) out.push({ t: m.t, rank: 1 })
  for (const c of o.clips ?? []) out.push({ t: c.start, rank: 1 }, { t: c.end, rank: 1 })
  for (const w of o.words ?? []) {
    if (skip.has(w.itemId)) continue
    out.push({ t: w.start, rank: 2 }, { t: w.end, rank: 2 })
  }
  return out
}

/** Лучшая цель в радиусе tol от t или null. */
export function pickTarget(t: number, targets: SnapTarget[], tol: number): SnapTarget | null {
  let best: SnapTarget | null = null
  let bd = Infinity
  for (const x of targets) {
    const d = Math.abs(x.t - t)
    if (d > tol) continue
    if (!best || x.rank < best.rank || (x.rank === best.rank && d < bd)) {
      best = x
      bd = d
    }
  }
  return best
}

/** Одна точка (край при подрезке, бросок): привязанное время и цель, к которой прилипло. */
export function snapPoint(t: number, targets: SnapTarget[], tol: number): { t: number; hit: number | null } {
  const g = pickTarget(t, targets, tol)
  return g ? { t: g.t, hit: g.t } : { t, hit: null }
}

/** Кусок длиной dur: липнуть может и начало, и конец. Берётся цель младшего ранга, среди равных — ближайшая. */
export function snapSpan(start: number, dur: number, targets: SnapTarget[], tol: number): { start: number; hit: number | null } {
  const a = pickTarget(start, targets, tol)
  const b = pickTarget(start + dur, targets, tol)
  const da = a ? Math.abs(a.t - start) : Infinity
  const db = b ? Math.abs(b.t - (start + dur)) : Infinity
  if (!a && !b) return { start, hit: null }
  const useA = a && (!b || a.rank < b.rank || (a.rank === b.rank && da <= db))
  return useA && a ? { start: a.t, hit: a.t } : { start: (b as SnapTarget).t - dur, hit: (b as SnapTarget).t }
}
