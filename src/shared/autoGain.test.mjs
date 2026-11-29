import assert from 'node:assert/strict'
import { addMedia, insertMedia, newProject, applyRecognized } from './project.ts'
import { duckLine, levelLine, phraseSpans, spanDb, speechCandidates, speechSpans } from './autoGain.ts'
import { setGainLine } from './mix.ts'
import { MAX_POINTS, gainAt } from './audio.ts'

// волна: 50 окон в секунду, значение = корень амплитуды; громкая речь 0,5, тихая 0,125, паузы тишина
const PPS = 50
const wave = (spans) => {
  const peaks = new Uint8Array(12 * PPS)
  for (const [a, b, amp] of spans) for (let i = Math.round(a * PPS); i < Math.round(b * PPS); i++) peaks[i] = Math.round(Math.sqrt(amp) * 255)
  return { pps: PPS, peaks }
}
const w = wave([[0, 2, 0.5], [3, 5, 0.125], [6, 8, 0.5]])
const words = [
  { id: 0, text: 'а', start: 0, end: 2 },
  { id: 1, text: 'б', start: 3, end: 5 },
  { id: 2, text: 'в', start: 6, end: 8 }
]
assert.deepEqual(phraseSpans(words, 0, 12), [[0, 2], [3, 5], [6, 8]], 'фразы по паузам')
assert.equal(phraseSpans([], 0, 5).length, 3, 'без слов — окна по 2 с')
const loud = spanDb(w, 0, 2)
const quiet = spanDb(w, 3, 5)
assert.ok(Math.abs(loud - quiet - 12.04) < 0.7, `разница громкая/тихая ≈ 12 дБ: ${(loud - quiet).toFixed(2)}`)
assert.equal(spanDb(w, 9, 11), null, 'тишина не меряется')

// выравнивание: громкие опускаются к тихой, тихая не трогается; сила 0 — линия плоская
const line = levelLine(w, words, 0, 12, 1, 1)
assert.deepEqual(line.map((p) => p.t), [0, 2, 3, 5, 6, 8])
assert.ok(Math.abs(line[0].v - 0.25) < 0.03, `громкая фраза ×0,25: ${line[0].v}`)
assert.ok(line[2].v === 1 && line[3].v === 1, 'тихая остаётся 100%')
assert.ok(line.every((p) => p.v <= 1 && p.v > 0))
const natural = levelLine(w, words, 0, 12, 1, 0)
assert.ok(natural.every((p) => p.v === 1), 'сила 0 — ничего не меняется')
assert.deepEqual(levelLine(w, words.slice(0, 1), 0, 12, 1, 1), [], 'одной фразы мало')
assert.ok(levelLine(w, words, 0, 12, 0.8, 1).every((p) => p.v <= 0.8), 'уровень куска учитывается')

// много фраз: точек не больше предела
const many = Array.from({ length: 600 }, (_, i) => ({ id: i, text: 'с', start: i * 2, end: i * 2 + 1.5 }))
const bigPeaks = new Uint8Array(1300 * PPS)
many.forEach((x, i) => bigPeaks.fill(Math.round(Math.sqrt(i % 2 ? 0.5 : 0.1 + (i % 7) * 0.05) * 255), Math.round(x.start * PPS), Math.round(x.end * PPS)))
const big = levelLine({ pps: PPS, peaks: bigPeaks }, many, 0, 1300, 1, 1)
assert.ok(big.length > 0 && big.length <= MAX_POINTS, `точек ${big.length} не больше ${MAX_POINTS}`)

// приглушение
const duck = duckLine([[2, 3], [10, 11]], 0, 20, 1, 0.25, 0.3)
assert.deepEqual(duck.map((p) => [p.t, p.v]), [[1.7, 1], [2, 0.25], [3, 0.25], [3.3, 1], [9.7, 1], [10, 0.25], [11, 0.25], [11.3, 1]])
assert.equal(gainAt(duck, 1, 2.5), 0.25)
assert.equal(gainAt(duck, 1, 6), 1)
assert.equal(duckLine([[2, 2.3], [2.5, 3]], 0, 20, 1, 0.25, 0.3).length, 4, 'слова рядом — одна речь')
assert.deepEqual(duckLine([], 0, 20, 1, 0.25, 0.3), [])
const clipped = duckLine([[0.1, 1]], 0, 20, 1, 0.25, 0.3)
assert.ok(clipped.every((p, i) => i === 0 || p.t > clipped[i - 1].t) && clipped[0].t >= 0, 'точки по возрастанию, внутри куска')

// речь через таймлайн: музыка длиннее и стоит со сдвигом
let p = newProject('t')
const v = addMedia(p, { path: '/v.mp4', name: 'v', duration: 20, hasVideo: true, hasAudio: true, needsPreview: false })
const m = addMedia(v.p, { path: '/m.mp3', name: 'm', duration: 60, hasVideo: false, hasAudio: true, needsPreview: false })
p = insertMedia(m.p, v.id, 5).p // видео с 5-й секунды
p = insertMedia(p, m.id, 0).p
p = applyRecognized(p, v.id, 0, 20, [{ id: 0, text: 'раз', start: 1, end: 2 }])
const music = p.items.find((i) => i.mediaId === m.id)
const video = p.items.find((i) => i.mediaId === v.id)
assert.deepEqual(speechCandidates(p, music).map((i) => i.id), [video.id], 'речь ищем в видео')
assert.deepEqual(speechSpans(p, music, [video]), [[6, 7]], 'слово 1–2 с видео, стоящего с 5 с, — это 6–7 с музыки')
const withLine = setGainLine(p, music.id, duck)
assert.equal(withLine.items.find((i) => i.id === music.id).gain.length, duck.length)
console.log('autoGain.ts: все проверки прошли')
