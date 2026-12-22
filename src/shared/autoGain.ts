/**
 * Автоматические линии громкости: «Выровнять голос» и «Приглушить под речь». Результат — обычные точки линии
 * громкости куска (audio.ts): видны, правятся, слышны в превью и экспорте. Уровень только снижается (0..1).
 * Громкость меряется по волне (пики по 20 мс, как в таймлайне): точность до децибел нужна не абсолютная, а относительная.
 */
import { MAX_POINTS, clampGain, type GainPoint } from './audio.ts'
import { r3 } from './num.ts'
import { itemEnd, mediaOf, type Item, type Project } from './project.ts'
import type { Word } from './types.ts'
import { loopPieces, unloop } from './loop.ts'

export interface Wave {
  pps: number
  /** пики 0..255; корень амплитуды (см. main/peaks.ts) */
  peaks: Uint8Array
}

const amp = (v: number): number => (v / 255) ** 2
const toDb = (x: number): number => 20 * Math.log10(Math.max(1e-6, x))
const fromDb = (d: number): number => 10 ** (d / 20)

export interface Seg {
  a: number
  b: number
  /** громкость фразы, дБ (относительно полной шкалы) */
  db: number
}

/** Фразы в секундах исходника: по словам (разрыв от 0,35 с или длина от 8 с), без слов — окна по 2 с. */
export function phraseSpans(words: Word[], from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const inside = words.filter((w) => (w.start + w.end) / 2 >= from && (w.start + w.end) / 2 < to).sort((x, y) => x.start - y.start)
  if (inside.length === 0) {
    for (let t = from; t < to - 0.3; t += 2) out.push([t, Math.min(to, t + 2)])
    return out
  }
  let a = inside[0].start
  let b = inside[0].end
  for (let i = 1; i < inside.length; i++) {
    const w = inside[i]
    if (w.start - b >= 0.35 || w.end - a >= 8) {
      out.push([a, b])
      a = w.start
    }
    b = w.end
  }
  out.push([a, b])
  return out
}

/** Громкость отрезка: среднеквадратичное по «живым» окнам (тише пятой части пика — пауза, не считаем). */
export function spanDb(wave: Wave, a: number, b: number): number | null {
  const i0 = Math.max(0, Math.floor(a * wave.pps))
  const i1 = Math.min(wave.peaks.length, Math.ceil(b * wave.pps))
  let peak = 0
  for (let i = i0; i < i1; i++) peak = Math.max(peak, amp(wave.peaks[i]))
  if (peak <= 1e-5) return null
  let sum = 0
  let n = 0
  for (let i = i0; i < i1; i++) {
    const x = amp(wave.peaks[i])
    if (x >= peak * 0.2) {
      sum += x * x
      n++
    }
  }
  return n === 0 ? null : toDb(Math.sqrt(sum / n))
}

/** Очень близкие по уровню соседние фразы сливаются в один отрезок, пока точек не больше предела. */
function runs(segs: Array<Seg & { g: number }>, tol: number): Array<{ a: number; b: number; g: number }> {
  const out: Array<{ a: number; b: number; g: number; sum: number; n: number }> = []
  for (const s of segs) {
    const last = out[out.length - 1]
    if (last && Math.abs(toDb(s.g) - toDb(last.g)) <= tol) {
      last.b = s.b
      last.sum += toDb(s.g)
      last.n++
      last.g = fromDb(last.sum / last.n)
    } else out.push({ a: s.a, b: s.b, g: s.g, sum: toDb(s.g), n: 1 })
  }
  return out
}

/** Точки возрастают по времени; одинаковое время разводится на миллисекунду. */
function strictly(points: GainPoint[]): GainPoint[] {
  const out: GainPoint[] = []
  for (const p of points) {
    const last = out[out.length - 1]
    out.push({ t: last && p.t <= last.t ? r3(last.t + 0.001) : r3(p.t), v: p.v })
  }
  return out
}

/**
 * «Выровнять голос»: у каждой фразы меряется громкость, цель — уровень нижней пятой части фраз. Фразы громче цели
 * опускаются к ней (сила 0..1: 0 — не трогать, 1 — до цели), тише цели остаются как есть. Между фразами уровень
 * плавно переходит в паузе. base — уровень куска до выравнивания.
 */
export function levelLine(wave: Wave, words: Word[], from: number, to: number, base: number, strength: number): GainPoint[] {
  const segs: Seg[] = []
  for (const [a, b] of phraseSpans(words, from, to)) {
    const db = spanDb(wave, a, b)
    if (db !== null && db > -70) segs.push({ a, b, db })
  }
  if (segs.length < 2) return []
  const sorted = segs.map((s) => s.db).sort((x, y) => x - y)
  const target = sorted[Math.floor((sorted.length - 1) * 0.2)]
  const k = Math.min(1, Math.max(0, strength))
  const withGain = segs.map((s) => ({ ...s, g: fromDb(Math.max(-18, Math.min(0, (target - s.db) * k))) }))
  for (const tol of [0.75, 1.5, 2.5, 4, 6, 9, 13]) {
    const r = runs(withGain, tol)
    if (r.length * 2 <= MAX_POINTS) {
      return strictly(r.flatMap((x) => [{ t: x.a, v: clampGain(base * x.g) }, { t: x.b, v: clampGain(base * x.g) }]))
    }
  }
  return []
}

/** Интервалы речи в секундах файла куска music: слова других кусков, перенесённые через таймлайн. */
export function speechSpans(p: Project, music: Item, speakers: Item[]): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const mEnd = itemEnd(music)
  for (const o of speakers.flatMap(unloop)) {
    if (o.id === music.id || o.kind !== 'media') continue
    for (const w of p.words[o.mediaId] ?? []) {
      const mid = (w.start + w.end) / 2
      if (mid < o.in || mid >= o.out) continue
      const t0 = Math.max(music.start, o.start + (w.start - o.in) / o.speed)
      const t1 = Math.min(mEnd, o.start + (w.end - o.in) / o.speed)
      if (t1 > t0) out.push([music.in + (t0 - music.start) * music.speed, music.in + (t1 - music.start) * music.speed])
    }
  }
  return out.sort((x, y) => x[0] - y[0])
}

/**
 * «Приглушить под речь»: на время речи уровень падает до base·level, до и после — плавный спуск и подъём за smooth секунд.
 * Слова ближе друг к другу, чем нужно для плавного хода, считаются одной речью (музыка не качается между словами).
 */
export function duckLine(spans: Array<[number, number]>, from: number, to: number, base: number, level: number, smooth: number): GainPoint[] {
  if (spans.length === 0) return []
  const low = clampGain(base * Math.min(1, Math.max(0, level)))
  const hi = clampGain(base)
  const sm = Math.max(0.05, smooth)
  for (const gap of [Math.max(0.4, 2 * sm), 1, 2, 4, 8, 16]) {
    const merged: Array<[number, number]> = []
    for (const [a, b] of spans) {
      const last = merged[merged.length - 1]
      if (last && a - last[1] < gap) last[1] = Math.max(last[1], b)
      else merged.push([a, b])
    }
    if (merged.length * 4 > MAX_POINTS) continue
    const pts: GainPoint[] = []
    for (const [a, b] of merged) {
      const clip = (t: number): number => Math.min(to, Math.max(from, t))
      pts.push({ t: clip(a - sm), v: hi }, { t: clip(a), v: low }, { t: clip(b), v: low }, { t: clip(b + sm), v: hi })
    }
    return strictly(pts)
  }
  return []
}

/** Куски, в чьих словах ищем речь для приглушения: видео на таймлайне, а без видео — другие звуковые файлы. */
export function speechCandidates(p: Project, music: Item): Item[] {
  const others = p.items.filter((i) => i.kind === 'media' && i.id !== music.id && mediaOf(p, i.mediaId)?.hasAudio)
  const video = others.filter((i) => mediaOf(p, i.mediaId)?.hasVideo)
  return video.length > 0 ? video : others
}

/** Волна и слова зацикленного куска в его развёрнутых секундах: «Выровнять голос» идёт по всей растянутой длине. */
export function unrolledSound(it: Item, wave: Wave, words: Word[]): { wave: Wave; words: Word[] } {
  if (!it.loop) return { wave, words }
  const peaks = new Uint8Array(Math.ceil(it.out * wave.pps))
  const out: Word[] = []
  for (const q of loopPieces(it)) {
    const i0 = Math.floor(q.a * wave.pps)
    const from = Math.floor((q.a - q.shift) * wave.pps)
    const n = Math.min(peaks.length - i0, Math.floor((q.b - q.a) * wave.pps) + 1)
    peaks.set(wave.peaks.subarray(from, from + Math.max(0, n)), i0)
    for (const w of words) {
      const mid = (w.start + w.end) / 2 + q.shift
      if (mid >= q.a && mid < q.b) out.push({ ...w, id: out.length, start: r3(w.start + q.shift), end: r3(w.end + q.shift) })
    }
  }
  return { wave: { pps: wave.pps, peaks }, words: out }
}
