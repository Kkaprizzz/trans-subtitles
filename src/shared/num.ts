/** Мелкие числовые помощники, общие для модели, экспорта и окна. */

/** Зажать x между a и b. */
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))

/** Округление до миллисекунд: время в проекте хранится так. */
export const r3 = (x: number): number => Math.round(x * 1000) / 1000

/** Время соседнего кадра: dir −1 — назад, 1 — вперёд. Курсор между кадрами сперва встаёт на ближайший кадр в эту сторону. */
export function stepFrame(t: number, fps: number, dir: 1 | -1): number {
  const x = t * fps
  const near = Math.round(x)
  const n = Math.abs(x - near) < 0.25 ? near + dir : dir > 0 ? Math.ceil(x) : Math.floor(x)
  return Math.max(0, n / fps)
}

/** Чётное число не меньше 2: кодеки требуют чётных сторон кадра. */
export const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2)
