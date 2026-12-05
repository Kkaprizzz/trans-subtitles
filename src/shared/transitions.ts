/**
 * Переходы на стыке двух соседних кусков файлов на одной дорожке. Переход хранится у второго куска (tin) и действует,
 * пока перед ним без зазора стоит первый. Для предпросмотра и экспорта проект «разворачивается» (resolveTransitions):
 * куски дотягиваются материалом файлов, у картинки появляются эффекты появления/исчезновения, у звука — линия громкости.
 * Саму модель проекта разворачивание не меняет, длина ролика прежняя.
 */
import { gainAt, type GainPoint } from './audio.ts'
import { rebaseLoop } from './loop.ts'
import { clamp, r3 } from './num.ts'
import { cleanTransition, itemDur, itemEnd, itemsOn, mediaOf, type Item, type Project, type Transition } from './project.ts'
import type { Effect } from './effects.ts'

export type TransitionType = Transition['type']

/** Тип данных при перетаскивании карточки перехода на стык. */
export const TRANS_MIME = 'application/x-ts-transition'

export const TRANSITIONS: Array<{ id: TransitionType; label: string }> = [
  { id: 'dissolve', label: 'Наплыв' },
  { id: 'dip', label: 'Через чёрное' }
]
export const TRANSITION_DUR = { min: 0.1, max: 2, default: 0.5 }

/** Зазор между концом первого куска и началом второго, меньше которого стык считается плотным. */
const EPS = 0.02
/** Короче этого переход не имеет смысла (запаса в файлах почти нет). */
const MIN_HALF = 0.03

/** Куски, между которыми бывает переход: файлы, не надписи и не субтитры. */
const joinable = (i: Item): boolean => i.kind === 'media'

/** Кусок, который стоит вплотную перед b на той же дорожке. */
export function before(p: Project, b: Item): Item | undefined {
  if (!joinable(b)) return undefined
  return itemsOn(p, b.trackId).find((a) => a.id !== b.id && joinable(a) && Math.abs(itemEnd(a) - b.start) <= EPS && a.start < b.start)
}

/** Стыки на таймлайне: b — кусок после стыка, tr — его переход (если есть), half — сколько секунд в каждую сторону реально выйдет. */
export interface Join {
  id: string
  a: string
  b: string
  trackId: string
  /** время стыка на таймлайне */
  t: number
  tr: Transition | null
  half: number
}

/** Половина перехода в секундах таймлайна с учётом запаса файлов и длины кусков. */
export function halfOf(p: Project, a: Item, b: Item, tr: Transition): number {
  const dur = Math.min(itemDur(a), itemDur(b)) / 2
  if (tr.type === 'dip') return Math.max(0, Math.min(tr.dur / 2, dur))
  const ma = mediaOf(p, a.mediaId)
  const mb = mediaOf(p, b.mediaId)
  if (!ma || !mb) return 0
  // у зацикленного куска запас не кончается: круг идёт дальше в обе стороны
  const afterA = a.loop ? Infinity : (ma.duration - a.out) / a.speed
  const beforeB = b.loop ? Infinity : b.in / b.speed
  return Math.max(0, Math.min(tr.dur / 2, afterA, beforeB, dur))
}

export function joins(p: Project): Join[] {
  const out: Join[] = []
  for (const b of p.items) {
    const a = before(p, b)
    if (!a) continue
    const tr = b.tin ?? null
    out.push({ id: b.id, a: a.id, b: b.id, trackId: b.trackId, t: b.start, tr, half: tr ? halfOf(p, a, b, tr) : 0 })
  }
  return out.sort((x, y) => x.t - y.t)
}

/** Ставит или снимает переход у стыка перед куском bId. */
export function setTransition(p: Project, bId: string, tr: Transition | null): { p: Project; error?: string } {
  const b = p.items.find((i) => i.id === bId)
  if (!b) return { p }
  if (tr && !before(p, b)) return { p, error: 'Переход ставится на стык двух соседних кусков' }
  const next = tr ? cleanTransition(tr) : null
  return { p: { ...p, items: p.items.map((i) => (i.id === bId ? { ...i, tin: next } : i)) } }
}

const ramp = (kind: 'in' | 'out', from: number, to: number) => (t: number): number => {
  const k = clamp((t - from) / Math.max(1e-6, to - from), 0, 1)
  return kind === 'in' ? k : 1 - k
}

/** Линия громкости куска с наложенными спусками/подъёмами (секунды исходника). Без спусков — как была. */
function withRamps(it: Item, ramps: Array<{ kind: 'in' | 'out'; from: number; to: number }>): GainPoint[] {
  if (ramps.length === 0) return it.gain
  const ts = new Set<number>([it.in, it.out, ...it.gain.map((g) => g.t)])
  for (const r of ramps) {
    ts.add(r.from)
    ts.add(r.to)
  }
  const fs = ramps.map((r) => ramp(r.kind, r.from, r.to))
  return [...ts]
    .filter((t) => t >= it.in - 1e-9 && t <= it.out + 1e-9)
    .sort((x, y) => x - y)
    .map((t) => ({ t: r3(t), v: Math.round(fs.reduce((v, f) => v * f(t), gainAt(it.gain, it.volume, t)) * 1000) / 1000 }))
}

const effect = (id: string, type: 'fadeIn' | 'fadeOut', dur: number): Effect => ({ id, type, on: true, values: { dur: r3(dur), lin: 1 } })

/**
 * Проект с действующими переходами для предпросмотра и экспорта. Наплыв: первый кусок дотягивается вперёд, второй назад
 * на половину перехода, у второго появляется «Появление» на всю длину перехода, звук обоих плавно меняется.
 * Через чёрное: у первого «Исчезновение», у второго «Появление» на половину перехода, звук затихает и разгорается.
 */
export function resolveTransitions(p: Project): Project {
  const patched = new Map<string, Item>()
  const get = (i: Item): Item => patched.get(i.id) ?? i
  for (const b0 of p.items) {
    const tr = b0.tin
    if (!tr) continue
    const a0 = before(p, b0)
    if (!a0) continue
    const a = get(a0)
    const h = halfOf(p, a0, b0, tr)
    if (h < MIN_HALF) continue
    const b = rebaseLoop(get(b0), h * b0.speed)
    const ma = mediaOf(p, a.mediaId)
    const mb = mediaOf(p, b.mediaId)
    const pic = (m: typeof ma): boolean => !!m?.hasVideo
    if (tr.type === 'dissolve') {
      const hsA = h * a.speed
      const hsB = h * b.speed
      const na: Item = { ...a, out: r3(a.out + hsA) }
      const nb: Item = { ...b, in: r3(b.in - hsB), start: r3(b.start - h) }
      patched.set(a.id, { ...na, gain: withRamps(na, [{ kind: 'out', from: a.out - hsA, to: a.out + hsA }]) })
      patched.set(b.id, {
        ...nb,
        gain: withRamps(nb, [{ kind: 'in', from: b.in - hsB, to: b.in + hsB }]),
        effects: pic(mb) ? [...nb.effects, effect('tr-in', 'fadeIn', 2 * h)] : nb.effects
      })
    } else {
      const hsA = h * a.speed
      const hsB = h * b.speed
      patched.set(a.id, { ...a, gain: withRamps(a, [{ kind: 'out', from: a.out - hsA, to: a.out }]), effects: pic(ma) ? [...a.effects, effect('tr-out', 'fadeOut', h)] : a.effects })
      patched.set(b.id, { ...b, gain: withRamps(b, [{ kind: 'in', from: b.in, to: b.in + hsB }]), effects: pic(mb) ? [...b.effects, effect('tr-in', 'fadeIn', h)] : b.effects })
    }
  }
  return patched.size === 0 ? p : { ...p, items: p.items.map((i) => patched.get(i.id) ?? i) }
}
