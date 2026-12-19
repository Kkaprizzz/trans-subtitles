// «Нарезка» по всем кускам файла, режим «Авто», соседние клипы, заморозка рамки открытого клипа, кадр при открытии клипа.
import assert from 'node:assert/strict'
import { buildSegments, finalizeClips } from './clips.ts'
import { analyzeClips, autoClipCap, perWindowCount } from './clipsAnalyze.ts'
import { userPrompt, systemPrompt } from './clipsPrompt.ts'
import { clipsFromSource, clipsSource, shownItems, sourceWords, toSource } from './clipsSource.ts'
import { addClip, clashingClips, clipLengthIn, cropToFrame, fromCandidates, moveClipBy, openClipScene, placement, putClips, setClipEdge } from './cut.ts'
import { addMedia, addTrackOf, insertMedia, newProject } from './project.ts'
import { DEFAULT_FRAME, fitSize } from './frame.ts'

const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps
const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 25, needsPreview: false })

// --- клипы с оценкой ниже порога и клипы через границу участка отсеиваются ---
{
  const words = []
  for (let i = 0; i < 200; i++) words.push({ id: i, text: `с${i}`, start: i * 0.5, end: i * 0.5 + 0.4 })
  const runs = [{ start: 0, end: 50 }, { start: 50, end: 100 }]
  const segs = buildSegments(words, undefined, runs)
  assert.ok(segs.every((s) => (words[s.first].start < 50) === (words[s.last].start < 50)), 'реплика не переходит через границу участка')
  const raw = (a, b, score) => {
    const sa = segs.findIndex((s) => s.first <= a && s.last >= a)
    const sb = segs.findIndex((s) => s.first <= b && s.last >= b)
    return { startSeg: sa, endSeg: sb, startWords: words.slice(a, a + 4).map((w) => w.text).join(' '), endWords: words.slice(b - 3, b + 1).map((w) => w.text).join(' '), score, title: `${a}`, reason: '', description: '', hashtags: [], overlaySeg: null, overlayWords: '' }
  }
  const st = { tooLong: 0, tooShort: 0, broken: 0, overlap: 0, approx: 0, weak: 0, split: 0 }
  const out = finalizeClips(words, segs, [raw(0, 59, 9), raw(80, 139, 9), raw(120, 179, 5)], { minDur: 20, maxDur: 40, runs, minScore: 7 }, st)
  assert.deepEqual(out.map((c) => c.title), ['0'], 'остался только сильный клип внутри участка')
  assert.equal(st.split, 1, 'через границу участка')
  assert.equal(st.weak, 1, 'слабый')
  assert.ok(out[0].end <= 50, 'край не выходит за участок')
}

// --- «Авто»: потолок, просьба к ИИ, отсев слабых ---
{
  assert.equal(autoClipCap(85 * 60), 15, 'не больше 15')
  assert.equal(autoClipCap(5 * 60), 3, 'не меньше трёх')
  assert.equal(perWindowCount(20, 1), 30, 'больше 12 на одно окно')
  assert.ok(/score 7 и выше/.test(userPrompt({ index: 0, firstSeg: 0, lastSeg: 1, text: 'x', chars: 1 }, 1, 21, true)))
  assert.ok(/от 15 секунд до 3 минут/.test(systemPrompt({ minDur: 15, maxDur: 180, freeLength: true })))
  const words = []
  for (let i = 0; i < 400; i++) words.push({ id: i, text: `с${i}${i % 10 === 9 ? '.' : ''}`, start: i * 0.4, end: i * 0.4 + 0.3 })
  let asked = ''
  const chat = async (m) => {
    asked = m[1].content
    const segs = buildSegments(words)
    const seg = (w) => segs.findIndex((s) => s.first <= w && s.last >= w)
    const q = (a, b) => words.slice(a, b).map((w) => w.text.replace('.', '')).join(' ')
    return {
      text: JSON.stringify({
        clips: [
          { start_segment: seg(0), start_words: q(0, 4), end_segment: seg(79), end_words: q(76, 80), score: 8, title: 'сильный' },
          { start_segment: seg(100), start_words: q(100, 104), end_segment: seg(179), end_words: q(176, 180), score: 5, title: 'слабый' }
        ]
      })
    }
  }
  const r = await analyzeClips(words, chat, { minDur: 20, maxDur: 40, maxClips: 5, auto: true })
  assert.ok(/не больше 8/.test(asked), 'в «Авто» число — потолок (с запасом на отсев, потом остаются лучшие 5)')
  assert.deepEqual(r.clips.map((c) => c.title), ['сильный'])
  assert.equal(r.stats.weak, 1)
}

// --- что берёт «Нарезка»: все куски файла, слова во времени таймлайна, участки ---
let p = newProject('Н')
p = addMedia(p, V('/pod.mp4', 600)).p
p = addMedia(p, V('/b.mp4', 30)).p
const [pod, other] = p.media.map((m) => m.id)
{
  const words = []
  for (let i = 0; i < 1200; i++) words.push({ id: i, text: `w${i}`, start: i * 0.5, end: i * 0.5 + 0.4 })
  p = { ...p, words: { [pod]: words } }
  const base = insertMedia(p, pod, 0).p
  const it = base.items.find((i) => i.mediaId === pod)
  // паузы вырезаны: три куска впритык, вырезаны 100–110 и 200–220 секунд файла
  const cut = { ...base, items: [{ ...it, out: 100 }, { ...it, id: 'k2', start: 100, in: 110, out: 200 }, { ...it, id: 'k3', start: 190, in: 220, out: 600 }] }
  const src = clipsSource(cut, [])
  assert.equal(src.mediaId, pod)
  assert.equal(src.items.length, 3, 'все куски, а не первый')
  assert.equal(src.runs.length, 1, 'куски впритык и по порядку — один участок')
  assert.ok(near(src.duration, 570), `длина без вырезанного: ${src.duration}`)
  const tw = sourceWords(cut, src)
  assert.ok(tw.every((w) => w.end <= 570 + 1e-6), 'слова во времени таймлайна')
  assert.ok(!tw.some((w) => w.text === 'w205'), 'вырезанное ИИ не видит')
  assert.equal(toSource(src, 150, 'start'), 160)
  assert.equal(toSource(src, 190, 'end'), 200, 'конец на стыке — по концу левого куска')
  assert.equal(toSource(src, 190, 'start'), 220, 'начало на стыке — по началу правого')
  // клип через вырезанную паузу: рамка встаёт ровно туда, где его нашёл ИИ
  const cand = { id: 0, start: 180, end: 230, firstWord: 0, lastWord: 1, score: 8, title: 'т', reason: '', description: '', hashtags: [], overlayAt: null, approx: false }
  const { clips, dropped } = clipsFromSource(cut, src, [cand])
  assert.equal(dropped, 0)
  const at = placement(cut, clips[0])
  assert.ok(near(at.start, 180) && near(at.end, 230), `рамка ${at.start}–${at.end}`)
  assert.ok(near(clipLengthIn(cut, clips[0]), 50), 'длина клипа без вырезанного')

  // переставленный кусок — отдельный участок
  const moved = { ...base, items: [{ ...it, out: 100 }, { ...it, id: 'k2', start: 100, in: 300, out: 400 }, { ...it, id: 'k3', start: 200, in: 100, out: 300 }] }
  assert.equal(clipsSource(moved, []).runs.length, 2, 'кусок, идущий по файлу назад, начинает новый участок')
  // выделен один кусок — только он
  assert.equal(clipsSource(cut, ['k2']).items.length, 1)
  // копия куска поверх, на другой видеодорожке: субтитры и распознавание — только по одному из двух, иначе текст задвоится
  {
    const t = addTrackOf(cut, 'video')
    const dup = { ...t.p, items: [...t.p.items, { ...it, id: 'copy', trackId: t.id, start: 100, in: 110, out: 200 }] }
    const s2 = clipsSource(dup, [])
    assert.equal(s2.items.length, 4)
    assert.equal(shownItems(s2).length, 3, 'копия поверх в субтитры не идёт')
    assert.ok(near(s2.duration, 570), 'длина не выросла от копии')
    // копия ровно поверх (те же края): субтитры — к основному куску внизу, а не к копии
    const top = { ...it, id: 'top', trackId: t.id, start: 100, in: 110, out: 200 }
    for (const items of [[...t.p.items, top], [top, ...t.p.items]]) {
      const exact = { ...t.p, items }
      const ids = shownItems(clipsSource(exact, [])).map((i) => i.id)
      assert.ok(ids.includes('k2') && !ids.includes('top'), `основной кусок, а не копия: ${ids}`)
    }
  }
  assert.equal(perWindowCount(20, 1, 12), 12, 'у Groq — не больше 12 за окно, чтобы ответ влез в лимит')
  // на нижней дорожке берётся файл, который занимает её больше всех
  const mix = insertMedia(insertMedia(p, other, 0).p, pod, 30)
  assert.equal(clipsSource(mix.p, []).mediaId, pod)
}

// --- соседние клипы от ИИ не пропадают; нахлёст со старыми — пропускается ---
{
  const a = fromCandidates(pod, [{ id: 0, start: 10, end: 40.01, score: 6, title: 'a', reason: '', description: '', hashtags: [], overlayAt: null, approx: false, firstWord: 0, lastWord: 1 }])
  const b = fromCandidates(pod, [{ id: 1, start: 40, end: 70, score: 9, title: 'b', reason: '', description: '', hashtags: [], overlayAt: null, approx: false, firstWord: 0, lastWord: 1 }])
  const put = putClips(p, pod, [...a, ...b], false)
  assert.equal(put.clips.length, 2, 'оба соседних клипа')
  const again = putClips(put, pod, fromCandidates(pod, [{ id: 2, start: 20, end: 50, score: 9, title: 'c', reason: '', description: '', hashtags: [], overlayAt: null, approx: false, firstWord: 0, lastWord: 1 }]), false)
  assert.equal(again.clips.length, 2, 'пересекается со стоящими — пропущен')
}

// --- рамка открывавшегося клипа заморожена ---
{
  let q = insertMedia(p, pod, 0).p
  const r = addClip(q, pod, 10, 30)
  q = openClipScene(r.p, r.id).p
  assert.equal(setClipEdge(q, r.id, 'end', 70), q)
  assert.equal(moveClipBy(q, r.id, 5), q)
}

// --- кадр при открытии клипа совпадает со старым «Кропом»: точки картинки попадают туда же и так же видны ---
{
  const W = 1080
  const H = 1920
  const mw = 1920
  const mh = 1080
  // точка за краем кадра не видна ни там, ни там (с запасом в пиксель на округление)
  const inFrame = (pt) => (pt[0] > 1 && pt[0] < W - 1 && pt[1] > 1 && pt[1] < H - 1 ? pt : null)
  /** старый экспорт: окно кадра клипа из заполненной картинки, затем зеркало, кроп и «Кадр» куска на окне */
  const oldAt = (f, off, u, v) => {
    const fit = fitSize(mw, mh, W, H)
    const k = Math.max(W / fit.w, H / fit.h)
    const pw = fit.w * k
    const ph = fit.h * k
    let px = u * pw - (pw - W) * off
    let py = v * ph - (ph - H) / 2
    if (px < 0 || px > W || py < 0 || py > H) return null
    if (f.flipH) px = W - px
    if (px < (W * f.cl) / 100 || px > W * (1 - f.cr / 100) || py < (H * f.ct) / 100 || py > H * (1 - f.cb / 100)) return null
    const s = f.scale / 100
    return inFrame([W / 2 + (px - W / 2) * s + (f.x * W) / 100, H / 2 + (py - H / 2) * s + (f.y * H) / 100])
  }
  /** новый: вписанная картинка, зеркало, кроп (стороны экрана), масштаб от центра и сдвиг */
  const newAt = (f, u, v) => {
    const fit = fitSize(mw, mh, W, H)
    const uu = f.flipH ? 1 - u : u
    if (uu < f.cl / 100 || uu > 1 - f.cr / 100 || v < f.ct / 100 || v > 1 - f.cb / 100) return null
    const s = f.scale / 100
    return inFrame([W / 2 + (f.x * W) / 100 + (uu - 0.5) * fit.w * s, H / 2 + (f.y * H) / 100 + (v - 0.5) * fit.h * s])
  }
  const item = { frame: { ...DEFAULT_FRAME }, keys: { x: [], y: [], scale: [], opacity: [] } }
  const cases = [
    [{}, 0.5],
    [{ flipH: 1 }, 0.3],
    [{ opacity: 60 }, 0.7],
    [{ scale: 120, x: 10 }, 0.4],
    [{ scale: 70, flipH: 1, cl: 10, ct: 5 }, 0.6]
  ]
  for (const [patch, off] of cases) {
    const f0 = { ...DEFAULT_FRAME, ...patch }
    const f1 = cropToFrame({ ...item, frame: f0 }, mw, mh, { w: W, h: H }, off).frame
    for (let u = 0.02; u < 1; u += 0.07) {
      for (let v = 0.05; v < 1; v += 0.15) {
        const a = oldAt(f0, off, u, v)
        const b = newAt(f1, u, v)
        if (!a !== !b) assert.fail(`${JSON.stringify(patch)} off=${off}: точка (${u.toFixed(2)}, ${v.toFixed(2)}) видна ${!!a} → ${!!b}`)
        if (a && b) assert.ok(near(a[0], b[0], 2) && near(a[1], b[1], 2), `${JSON.stringify(patch)}: (${a}) → (${b})`)
      }
    }
    assert.equal(f1.opacity, f0.opacity, 'прозрачность сохранилась')
    assert.equal(f1.flipH, f0.flipH, 'зеркало сохранилось')
  }
}

// --- «наезд»: та же съёмка поверх основной на коротком отрезке — рамка не обрезается по концу копии ---
{
  let p = newProject('t')
  const m = addMedia(p, V('/a.mp4', 1000))
  p = m.p
  const a = insertMedia(p, m.id, 0)
  p = a.p
  const t2 = addTrackOf(p, 'video')
  p = t2.p
  const b = insertMedia(p, m.id, 0, t2.id)
  p = { ...b.p, items: b.p.items.map((i) => (i.id === b.id ? { ...i, start: 500, in: 500, out: 510 } : i)) }
  const at = placement(p, { ...fromCandidates(m.id, [{ id: 1, start: 495, end: 520, score: 8, title: 'x', reason: '', description: '', hashtags: [], approx: false, overlayAt: null }])[0] })
  assert.ok(at && near(at.start, 495) && near(at.end, 520), `рамка 495–520 целиком: ${JSON.stringify(at)}`)
  const src = clipsSource(p, [])
  const r = clipsFromSource(p, src, [{ id: 1, start: 495, end: 520, score: 8, title: 'x', reason: '', description: '', hashtags: [], approx: false, overlayAt: null }])
  assert.equal(r.clips.length, 1, 'клип через «наезд» встал на таймлайн')
}

// --- «Серии»: цепочка встаёт целиком или не встаёт вовсе ---
{
  let p = newProject('t')
  const m = addMedia(p, V('/a.mp4', 1000))
  p = insertMedia(m.p, m.id, 0).p
  const src = clipsSource(p, [])
  const c = (id, start, end, chain) => ({ id, start, end, score: 8, title: `ч${id}`, reason: '', description: '', hashtags: [], approx: false, overlayAt: null, chain })
  // цепочка 0 целиком на месте; у цепочки 1 вторая часть за концом файла, первая встаёт, но без неё не нужна
  const r = clipsFromSource(p, src, [c(0, 10, 40, 0), c(1, 40, 70, 0), c(2, 100, 130, 1), c(3, 2000, 2030, 1), c(4, 300, 330)])
  assert.deepEqual(r.clips.map((x) => x.title), ['ч0', 'ч1', 'ч4'], 'оборванная цепочка выброшена целиком, одиночный клип остался')
  assert.deepEqual(r.chainOf, [0, 0, -1])
  assert.equal(r.dropped, 2, 'упавшая часть и её соседка по цепочке')
  // пересечение со старой рамкой: пропускаются именно те рамки, которые putClips не добавил бы
  const old = putClips(p, m.id, r.clips.slice(0, 1), false)
  const clash = clashingClips(old, m.id, r.clips, false)
  assert.deepEqual(clash.map((x) => x.title), ['ч0'])
  assert.equal(clashingClips(old, m.id, r.clips, true).length, 0, 'при замене старые рамки файла не в счёт')
}

console.log('clipsSource.ts, режим «Авто», клипы: все проверки прошли')
