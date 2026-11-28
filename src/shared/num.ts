/** Мелкие числовые помощники, общие для модели, экспорта и окна. */

/** Зажать x между a и b. */
export const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))

/** Округление до миллисекунд: время в проекте хранится так. */
export const r3 = (x: number): number => Math.round(x * 1000) / 1000

/** Чётное число не меньше 2: кодеки требуют чётных сторон кадра. */
export const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2)
