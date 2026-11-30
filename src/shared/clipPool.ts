/**
 * Пул экспорта клипов «Нарезки» (чистая логика; сам пул — main/exportTimeline.ts). По умолчанию клипы идут по одному:
 * параллельные почти не ускоряют (≤10 %), а память растёт втрое. Предел больше 1 — только для замеров (TS_CLIP_JOBS).
 */

/** примерная память одного экспорта клипа 1080×1920 (декодер, фильтры, кодировщик), МБ — по замерам ~0.9–1.1 ГБ */
export const CLIP_JOB_MB = 1200
/** Можно ли запустить ещё один клип сейчас: первый — всегда; следующие — если свободной памяти хватает на ещё один. */
export function canStartClip(running: number, limit: number, freeMB: number): boolean {
  if (running === 0) return true
  return running < limit && freeMB >= CLIP_JOB_MB
}

/** Подпись общего хода: «Клипы: готово 5 из 12 · 3 в работе». */
export function clipsLabel(done: number, total: number, running: number, failed: number): string {
  return `Клипы: готово ${done} из ${total}${running ? ` · ${running} в работе` : ''}${failed ? ` · не вышло ${failed}` : ''}`
}
