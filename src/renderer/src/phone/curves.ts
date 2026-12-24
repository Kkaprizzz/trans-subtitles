/** Кривые из исходников Telegram iOS и замеров записи экрана. */
import { clamp } from '../../../shared/num'

export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k
export type Curve = (x: number) => number
export function bezier(x1: number, y1: number, x2: number, y2: number): Curve {
  const f = (a: number, b: number, t: number): number => ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t
  return (x) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let lo = 0
    let hi = 1
    for (let i = 0; i < 28; i++) {
      const m = (lo + hi) / 2
      if (f(x1, x2, m) < x) lo = m
      else hi = m
    }
    return f(y1, y2, (lo + hi) / 2)
  }
}
/** ListViewAnimationCurveSystem */
export const system = bezier(0.23, 1, 0.32, 1)
/** выезд клавиатуры */
export const keyboard = bezier(0.38, 0.7, 0.125, 1)
/** полёт отправленного сообщения: по вертикали и по горизонтали кривые разные */
export const sendY = bezier(0.19919472913616398, 0.010644531250000006, 0.27920937042459737, 0.91025390625)
export const sendX = bezier(0.23, 1, 0.32, 1)
/** открытие приложения с экрана блокировки */
export const zoom = bezier(0.3, 0.9, 0.2, 1)
/** Доля пути 0..1 к моменту t у движения, которое началось в at и длится dur. */
export const prog = (t: number, at: number, dur: number, curve: Curve = (x) => x): number => curve(clamp((t - at) / dur, 0, 1))
export function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
