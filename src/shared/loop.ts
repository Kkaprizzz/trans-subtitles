/**
 * Цикл куска. У зацикленного куска (Item.loop) отрезок файла from..to повторяется по кругу, а in/out — «развёрнутые»
 * секунды: out может уходить за to и за конец файла, длина на таймлайне считается как обычно, (out − in) ÷ speed.
 * Линия громкости, ключи и эффекты живут в тех же развёрнутых секундах и идут один раз на весь кусок.
 * Всем, кому нужны настоящие секунды файла, кусок разворачивается по кругам (loopPieces / flatLoops).
 */
import type { Item, Project } from './project.ts'
import type { FaceTrack } from './face.ts'
import { r3 } from './num.ts'

export interface Loop {
  /** круг: отрезок файла, секунды */
  from: number
  to: number
}

/** Предел растяжки зацикленного куска, секунды файла. */
export const MAX_LOOPED = 6 * 3600

/** Допуск на округление до миллисекунд: без него граница круга «чуть-чуть» попадает в соседний круг. */
const EPS = 5e-4

export const loopLen = (l: Loop): number => l.to - l.from

export const sameLoop = (a: Loop | null | undefined, b: Loop | null | undefined): boolean =>
  !a || !b ? !a && !b : Math.abs(a.from - b.from) < 1e-3 && Math.abs(a.to - b.to) < 1e-3

/** Номер круга, в котором НАЧИНАЕТСЯ показ развёрнутой секунды s (0 — круг самого отрезка). */
const cycleFrom = (l: Loop, s: number): number => Math.floor((s - l.from + EPS) / loopLen(l))
/** Номер круга, в котором развёрнутой секундой s КОНЧАЕТСЯ показ: ровно граница относится к прошлому кругу. */
const cycleTo = (l: Loop, s: number): number => Math.ceil((s - l.from - EPS) / loopLen(l)) - 1

/** Секунда файла для развёрнутой секунды куска. Без цикла — она же. */
export function fileTime(it: Pick<Item, 'loop'>, s: number): number {
  const l = it.loop
  if (!l) return s
  return Math.max(l.from, s - cycleFrom(l, s) * loopLen(l))
}

/** Часть куска внутри одного круга. */
export interface Piece {
  /** номер круга */
  k: number
  /** границы в развёрнутых секундах */
  a: number
  b: number
  /** на сколько развёрнутые секунды больше секунд файла */
  shift: number
}

/** Части куска по кругам между развёрнутыми секундами a и b (по умолчанию весь кусок). */
export function loopPieces(it: Pick<Item, 'in' | 'out' | 'loop'>, a = it.in, b = it.out): Piece[] {
  const l = it.loop
  if (!l) return b > a ? [{ k: 0, a, b, shift: 0 }] : []
  const out: Piece[] = []
  const len = loopLen(l)
  for (let k = cycleFrom(l, a); k <= cycleTo(l, b); k++) {
    const pa = Math.max(a, l.from + k * len)
    const pb = Math.min(b, l.from + (k + 1) * len)
    if (pb - pa > EPS) out.push({ k, a: pa, b: pb, shift: k * len })
  }
  return out
}

/** Сдвигает развёрнутые секунды куска (in, out, линию громкости) на delta: показывается то же самое, если delta кратна кругу. */
export function shiftSource(it: Item, delta: number): Item {
  if (delta === 0) return it
  return { ...it, in: r3(it.in + delta), out: r3(it.out + delta), gain: it.gain.map((g) => ({ ...g, t: r3(g.t + delta) })) }
}

/** Зацикленный кусок, у которого in меньше min, переносится на столько кругов вперёд, чтобы хватило запаса. */
export function rebaseLoop(it: Item, min: number): Item {
  if (!it.loop || it.in >= min - EPS) return it
  const len = loopLen(it.loop)
  return shiftSource(it, Math.ceil((min - it.in - EPS) / len) * len)
}

/** Часть куска как обычный кусок без цикла: настоящие секунды файла и своё место на таймлайне. */
export function pieceItem(it: Item, q: Piece, id = it.id): Item {
  const first = Math.abs(q.a - it.in) <= EPS
  return {
    ...it,
    id,
    loop: null,
    start: r3(it.start + (q.a - it.in) / it.speed),
    in: r3(q.a - q.shift),
    out: r3(q.b - q.shift),
    gain: it.gain.map((g) => ({ ...g, t: r3(g.t - q.shift) })),
    tin: first ? it.tin : null
  }
}

/** Кусок по частям: обычный — как есть, зацикленный — по куску на круг (id у всех общий: это всё тот же кусок). */
export const unloop = (it: Item): Item[] => (it.loop ? loopPieces(it).map((q) => pieceItem(it, q)) : [it])

/** Зацикленный кусок, не выходящий за один круг, ничем не отличается от обычного: отдаём обычный. Остальное как есть. */
export function plainIfOnePass(it: Item): Item {
  if (!it.loop) return it
  const q = loopPieces(it)
  return q.length === 1 ? pieceItem(it, q[0]) : it
}

/** Отрезок файла, который кусок вообще показывает: у обычного in..out, у крутящегося больше одного прохода — весь круг. */
export function fileSpan(it: Item): { from: number; to: number } {
  const p = plainIfOnePass(it)
  return p.loop ? { from: p.loop.from, to: p.loop.to } : { from: p.in, to: p.out }
}

/** Трек лица (секунды файла), повторённый по кругам куска, в развёрнутых секундах. На границе круга — скачок. */
export function unrolledTrack(it: Item, track: FaceTrack): FaceTrack {
  const l = it.loop
  if (!l || track.length === 0) return track
  const inside = track.filter((q) => q.t > l.from + EPS && q.t < l.to - EPS)
  const near = (t: number): FaceTrack[number] => track.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
  const cycle: FaceTrack = [{ ...near(l.from), t: l.from }, ...inside, { ...near(l.to), t: l.to - 0.002 }]
  const out: FaceTrack = []
  for (const q of loopPieces(it)) for (const c of cycle) out.push({ ...c, t: r3(c.t + q.shift) })
  return out
}

/**
 * Куски для плеера в момент t: у зацикленного вместо одного — текущий круг и два соседних, как обычные куски со стыками
 * (плеер готовит их заранее, поэтому круг начинается без чёрного кадра). id частей чередуются по трём местам, чтобы
 * элементы переиспользовались. origin — по id части сам кусок: кадр, ключи, эффекты и громкость считаются от него.
 */
export function playbackItems(p: Project, t: number): { project: Project; origin: Map<string, Item> } {
  const origin = new Map<string, Item>()
  if (!p.items.some((i) => i.loop && (i.kind === 'media'))) return { project: p, origin }
  const items = p.items.flatMap((it) => {
    if (!it.loop || it.kind !== 'media') return [it]
    const all = loopPieces(it)
    if (all.length === 0) return [it]
    const at = it.in + (t - it.start) * it.speed
    let cur = 0
    for (let i = 0; i < all.length; i++) if (all[i].a <= at + EPS) cur = i
    return all.slice(Math.max(0, cur - 1), cur + 2).map((q) => {
      const id = all.length === 1 ? it.id : playbackId(it.id, q.k)
      origin.set(id, it)
      return pieceItem(it, q, id)
    })
  })
  return { project: { ...p, items }, origin }
}

const playbackId = (id: string, k: number): string => `${id}~${((k % 3) + 3) % 3}`

/** id части, под которой плеер сейчас держит кусок it в момент t. */
export function playbackIdAt(it: Item, t: number): string {
  if (!it.loop) return it.id
  const all = loopPieces(it)
  if (all.length <= 1) return it.id
  const at = it.in + (t - it.start) * it.speed
  let cur = all[0]
  for (const q of all) if (q.a <= at + EPS) cur = q
  return playbackId(it.id, cur.k)
}
