// Скорость и зеркало клипа целиком: сцена сжимается вся сразу, баннеры из библиотеки — исключение, возврат к 1 — как было.
import assert from 'node:assert/strict'
import { newEffect } from './effects.ts'
import { addClip, clipLength, clipView, duplicateClip, openClipScene, withClipBackground, writeClipView } from './cut.ts'
import { clipMirrored, clipSpeed, setClipMirror, setClipSpeed } from './clipPace.ts'
import { detachAudio, insertFreeze, insertText, resetFrame, setSpeed } from './mix.ts'
import { addMarker, addMedia, addSubtitles, addTrackOf, insertMedia, itemDur, itemEnd, newProject, projectDuration, sanitizeProject, splitItem } from './project.ts'
import { before, setTransition } from './transitions.ts'

const F = (path, duration, extra = {}) => ({ path, name: path.split('/').pop(), duration, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 30, needsPreview: false, ...extra })
const BAN = '/ban/avalanx.mov'
const LIB = [BAN]
const near = (a, b, e = 1e-3, msg = '') => assert.ok(Math.abs(a - b) <= e, `${msg} ${a} ≠ ${b}`)
const noErr = (r) => (assert.equal(r.error, undefined, r.error), r.p)

/** Общий таймлайн: видео 60 с (разрезано на 20), музыка, субтитры, надпись, баннер 6 с в точке at; клип 10–40. */
function make(at = 20) {
  let p = newProject('К')
  p = addMedia(p, F('/v.mp4', 60)).p
  p = addMedia(p, F('/m.mp3', 60, { hasVideo: false, width: undefined, height: undefined })).p
  p = addMedia(p, F(BAN, 6, { hasAudio: false, hasAlpha: true })).p
  const [v, m, b] = p.media.map((x) => x.id)
  let r = insertMedia(p, v, 0)
  p = addSubtitles(r.p, [r.id])
  p = splitItem(p, r.id, 20).p
  p = insertMedia(p, m, 0).p
  const t = addTrackOf(p, 'video')
  r = insertMedia(t.p, b, at, t.id)
  p = r.p
  const text = insertText(p, 12, 4)
  p = text.p
  p = { ...p, items: p.items.map((i) => (i.id === text.id ? { ...i, effects: [{ ...newEffect('fadeIn'), values: { dur: 1 } }], keys: { ...i.keys, x: [{ t: 0, v: 0, ease: true }, { t: 2, v: 30, ease: true }] } } : i)) }
  const c = addClip(p, 10, 30, { canvas: { w: 1080, h: 1920 } })
  return { p: c.p, id: c.id, v, m, b, ban: r.id, text: text.id }
}
const clipOf = (p, id) => p.clips.find((c) => c.id === id)
const scene = (p, id) => clipOf(p, id).seq
const sameItems = (a, b, msg) => {
  assert.deepEqual(a.map((i) => i.id), b.map((i) => i.id), msg)
  for (const [n, x] of a.entries()) {
    const y = b[n]
    for (const f of ['start', 'in', 'out', 'speed']) near(x[f], y[f], 1e-3, `${msg}: ${x.kind} ${f}`)
    assert.equal(x.trackId, y.trackId, `${msg}: дорожка`)
    assert.deepEqual(x.frame, y.frame, `${msg}: кадр`)
  }
}

{
  // --- ускорение: всё сжато одинаково, баннер — нет
  const { p, id, v, m, b, ban, text } = make()
  const base = openClipScene(p, id).scene
  const q = noErr(setClipSpeed(p, id, 1.25, LIB))
  assert.equal(clipSpeed(clipOf(q, id)), 1.25)
  assert.deepEqual(q.items, p.items, 'общий таймлайн не тронут')
  near(clipLength(clipOf(q, id)), 24, 1e-3, 'длина клипа')
  const s = scene(q, id)
  for (const i of s.items) {
    const o = base.items.find((x) => x.id === i.id)
    if (i.id === ban) {
      assert.equal(i.speed, 1, 'баннер в своём темпе')
      near(itemDur(i), 6)
      near(i.start, 8, 1e-3, 'тот же момент видео: 10 / 1,25')
      assert.equal(i.trackId, o.trackId)
    } else {
      near(i.start, o.start / 1.25)
      near(itemDur(i), itemDur(o) / 1.25)
    }
  }
  const vids = s.items.filter((i) => i.mediaId === v && i.kind === 'media').sort((x, y) => x.start - y.start)
  near(itemEnd(vids[0]), vids[1].start, 1e-3, 'разрез остался впритык')
  assert.ok(before(clipView(q, clipOf(q, id), s), vids[1]))
  assert.equal(s.items.find((i) => i.mediaId === m).speed, 1.25, 'музыка вместе с клипом')
  for (const x of s.items.filter((i) => i.kind === 'subs')) {
    const h = s.items.find((i) => i.id === x.link)
    assert.deepEqual([x.start, x.in, x.out, x.speed], [h.start, h.in, h.out, h.speed], 'субтитры под своим видео')
  }
  const t = s.items.find((i) => i.id === text)
  near(t.keys.x[1].t, 1.6)
  near(t.effects[0].values.dur, 0.8)
  // --- сохранение и открытие
  const back = sanitizeProject(JSON.parse(JSON.stringify(q)))
  assert.equal(clipOf(back, id).speed, 1.25)
  sameItems(scene(back, id).items, s.items, 'после открытия')
  assert.equal(scene(back, id).items.find((i) => i.id === text).effects[0].values.dur, 0.8, 'длительность анимации не округлилась до шага')
  // --- возврат
  const one = noErr(setClipSpeed(q, id, 1, LIB))
  sameItems(scene(one, id).items, base.items, 'снова 1')
  assert.equal('speed' in clipOf(one, id), false)
}

{
  // --- много раз туда-обратно: ошибка не копится
  const { p, id } = make(33)
  const base = openClipScene(p, id).scene
  let q = p
  for (const s of [1.1, 0.9, 2, 1.05, 0.25, 3.33, 0.95, 1.07, 1.5, 0.5, 1]) q = noErr(setClipSpeed(q, id, s, LIB))
  sameItems(scene(q, id).items, base.items, 'после десяти смен')
  assert.equal(scene(q, id).tracks.length, base.tracks.length, 'лишних дорожек нет')
}

{
  // --- баннер у конца: сдвигается раньше и доигрывает, при возврате встаёт на место
  const { p, id, ban } = make(33)
  const q = noErr(setClipSpeed(p, id, 1.25, LIB))
  const i = scene(q, id).items.find((x) => x.id === ban)
  near(itemDur(i), 6, 1e-3, 'целиком')
  near(itemEnd(i), 24, 1e-3, 'ровно до конца клипа')
  near(clipLength(clipOf(q, id)), 24)
  // сохранение не мешает вернуть
  const back = noErr(setClipSpeed(sanitizeProject(JSON.parse(JSON.stringify(q))), id, 1, LIB))
  near(scene(back, id).items.find((x) => x.id === ban).start, 23)
  assert.equal(clipOf(back, id).shifts, undefined)
  // подвинули руками — считаем от нового места
  const moved = { ...q, clips: q.clips.map((c) => ({ ...c, seq: { ...c.seq, items: c.seq.items.map((x) => (x.id === ban ? { ...x, start: 4 } : x)) } })) }
  near(scene(noErr(setClipSpeed(moved, id, 1, LIB)), id).items.find((x) => x.id === ban).start, 5, 1e-3, 'место, выбранное руками')
}

{
  // --- баннер, разрезанный и лежащий на одной дорожке с видео: темп свой, куски вместе, место занято — выше
  let p = newProject('Т')
  p = addMedia(p, F('/v.mp4', 60)).p
  p = addMedia(p, F(BAN, 6)).p
  const [v, b] = p.media.map((x) => x.id)
  p = insertMedia(p, v, 0).p
  const row = p.items[0].trackId
  p = { ...p, items: [{ ...p.items[0], out: 10 }] }
  const ins = insertMedia(p, b, 10, row)
  p = splitItem(ins.p, ins.id, 13).p
  p = insertMedia(p, v, 16, row).p
  p = { ...p, items: p.items.map((i) => (i.mediaId === v && i.start === 16 ? { ...i, in: 20, out: 34 } : i)) }
  const c = addClip(p, 0, 30)
  const q = noErr(setClipSpeed(c.p, c.id, 1.5, LIB))
  const s = scene(q, c.id)
  const bans = s.items.filter((i) => i.mediaId === b).sort((x, y) => x.start - y.start)
  assert.equal(bans.length, 2)
  assert.ok(bans.every((i) => i.speed === 1 && i.trackId === bans[0].trackId && i.trackId !== row), 'оба куска на другой дорожке')
  near(itemEnd(bans[0]), bans[1].start)
  near(bans[0].start, 10 / 1.5)
  const r = noErr(setClipSpeed(q, c.id, 1, LIB))
  sameItems(scene(r, c.id).items, openClipScene(c.p, c.id).scene.items, 'возврат на свою дорожку')
  assert.equal(scene(r, c.id).tracks.length, c.p.tracks.length, 'пустая дорожка человека осталась')
  // свободной дорожки нет: заводится своя и после возврата убирается
  const tight = { ...c.p, tracks: c.p.tracks.filter((t) => t.id === row || t.kind === 'audio') }
  const w = noErr(setClipSpeed(sanitizeProject(JSON.parse(JSON.stringify(noErr(setClipSpeed(tight, c.id, 1.5, LIB))))), c.id, 1.6, LIB))
  assert.equal(scene(w, c.id).tracks.length, tight.tracks.length + 1)
  assert.equal(scene(noErr(setClipSpeed(w, c.id, 1, LIB)), c.id).tracks.length, tight.tracks.length, 'заведённая дорожка убрана')
  // баннера нет в библиотеке — обычное видео
  assert.ok(scene(noErr(setClipSpeed(c.p, c.id, 1.5, [])), c.id).items.every((i) => i.speed === 1.5))
}

{
  // --- баннер со своим звуком на отдельной дорожке и субтитрами
  let { p, id, ban } = make(33)
  p = { ...p, media: p.media.map((m) => (m.path === BAN ? { ...m, hasAudio: true } : m)), items: p.items.map((i) => (i.id === ban ? { ...i, audio: true } : i)) }
  p = addSubtitles(p, [ban])
  const d = detachAudio(p, ban)
  const q = noErr(setClipSpeed(d.p, id, 1.25, LIB))
  const s = scene(q, id)
  const [vi, so] = [ban, d.id].map((x) => s.items.find((i) => i.id === x))
  assert.deepEqual([so.start, so.out, so.speed], [vi.start, vi.out, 1], 'звук баннера едет с ним')
  const sub = s.items.find((i) => i.kind === 'subs' && i.link === d.id)
  assert.deepEqual([sub.start, sub.speed], [so.start, 1])
}

{
  // --- стоп-кадр, метки, переход, свой темп куска
  let { p, id, v } = make()
  const first = p.items.find((i) => i.mediaId === v && i.kind === 'media' && i.start === 20)
  p = setTransition(p, first.id, { type: 'dissolve', dur: 1 }).p
  p = openClipScene(p, id).p
  const edit = (fn) => {
    const c = clipOf(p, id)
    const view = clipView(p, c, c.seq)
    p = writeClipView(p, id, fn(view), view)
  }
  edit((x) => insertFreeze(x, x.items.find((i) => i.mediaId === v && i.kind === 'media' && i.start === 0).id, 5).p)
  edit((x) => addMarker(x, x.tracks[0].id, 8).p)
  const one = scene(p, id).items.find((i) => i.mediaId === v && i.kind === 'media' && i.start === 0)
  edit((x) => setSpeed(x, [one.id], 1.5).p)
  const q = noErr(setClipSpeed(p, id, 2, LIB))
  const s = scene(q, id)
  const fz = s.items.find((i) => i.kind === 'freeze')
  near(fz.out - fz.in, 1.5, 1e-3, 'стоп-кадр вдвое короче')
  near(s.markers[0].t, 4)
  assert.equal(s.items.find((i) => i.id === one.id).speed, 3, '1,5 × 2')
  near(s.items.find((i) => i.id === first.id).tin.dur, 0.5)
  // правка внутри клипа скорость клипа не теряет, копия клипа её уносит
  const view = clipView(q, clipOf(q, id), s)
  assert.equal(clipOf(writeClipView(q, id, { ...view, name: 'Имя' }, view), id).speed, 2)
  const dup = duplicateClip(q, id)
  assert.equal(clipOf(dup.p, dup.id).speed, 2)
  // --- за пределами темпа: отказ, проект тот же
  const bad = setClipSpeed(p, id, 3, LIB)
  assert.match(bad.error, /v\.mp4.*1,5×.*4,5×.*быстрее 4×/)
  assert.equal(bad.p, p)
}

{
  // --- 1 у неоткрытого клипа ничего не заводит
  const { p, id } = make()
  assert.equal(setClipSpeed(p, id, 1, LIB).p, p)
  // мусор в файле проекта
  const q = noErr(setClipSpeed(p, id, 1.1, LIB))
  const raw = JSON.parse(JSON.stringify(q))
  Object.assign(raw.clips[0], { speed: 'x', shifts: [null, { id: 'нет' }] })
  const c = clipOf(sanitizeProject(raw), id)
  assert.equal(c.speed, undefined)
  assert.equal(c.shifts, undefined)
  raw.clips[0].speed = 2
  delete raw.clips[0].seq
  assert.equal(clipOf(sanitizeProject(raw), id).speed, undefined, 'без своего таймлайна скорости нет')
}

{
  // --- Windows: тот же файл с другими чертами и регистром
  const { p, id, ban } = make()
  const win = { ...p, media: p.media.map((m) => (m.path === BAN ? { ...m, path: 'C:\\Ban\\Avalanx.mov' } : m)) }
  assert.equal(scene(noErr(setClipSpeed(win, id, 1.5, ['c:/ban/avalanx.mov'])), id).items.find((i) => i.id === ban).speed, 1)
}

{
  // --- зеркало
  const { p, id, v, ban, text } = make()
  let q = openClipScene(p, id).p
  const patch = (fn) => (q = { ...q, clips: q.clips.map((c) => (c.id === id ? { ...c, seq: { ...c.seq, items: c.seq.items.map((i) => (i.mediaId === v && i.kind === 'media' ? fn(i) : i)) } } : c)) })
  patch((i) => ({ ...i, frame: { ...i.frame, x: 20, cl: 10, cr: 3 }, keys: { ...i.keys, x: [{ t: 0, v: -15, ease: true }, { t: 1, v: 0, ease: true }] }, effects: [{ ...newEffect('slideIn'), values: { side: 0, dur: 0.5 } }] }))
  const base = scene(q, id)
  const on = noErr(setClipMirror(q, id, true, LIB))
  assert.equal(clipMirrored(on, clipOf(on, id), LIB), true)
  for (const i of scene(on, id).items) {
    const o = base.items.find((x) => x.id === i.id)
    if (i.mediaId === v && i.kind === 'media') {
      assert.deepEqual([i.frame.flipH, i.frame.x, i.frame.cl, i.frame.cr], [1, -20, 3, 10])
      assert.deepEqual(i.keys.x.map((k) => k.v), [15, 0])
      assert.equal(i.effects[0].values.side, 1)
    } else assert.deepEqual(i, o, `${i.kind} не отражается`)
  }
  assert.equal(scene(on, id).items.find((i) => i.id === ban).frame.flipH, 0)
  assert.equal(scene(on, id).items.find((i) => i.id === text).frame.flipH, 0)
  // сохранение, фон, сброс кадра
  const back = sanitizeProject(JSON.parse(JSON.stringify(on)))
  assert.equal(clipMirrored(back, clipOf(back, id), LIB), true)
  const view = clipView(on, clipOf(on, id), scene(on, id))
  const bg = withClipBackground(view, 60).items.filter((i) => i.id.startsWith('bg-'))
  assert.ok(bg.some((i) => i.frame.flipH === 1) && bg.find((i) => i.id === `bg-${ban}`).frame.flipH === 0, 'размытый фон отражён вместе с видео')
  const one = view.items.find((i) => i.mediaId === v && i.kind === 'media')
  assert.equal(resetFrame(view, one.id).items.find((i) => i.id === one.id).frame.flipH, 1)
  // выключение — как было
  const off = noErr(setClipMirror(back, id, false, LIB))
  sameItems(scene(off, id).items, base.items, 'зеркало выключено')
  assert.ok(scene(off, id).items.every((i) => !i.mirrored))
  // вместе со скоростью
  const both = noErr(setClipSpeed(on, id, 1.1, LIB))
  assert.equal(clipMirrored(both, clipOf(both, id), LIB), true)
  // кусок, отражённый руками, в зеркале клипа становится обычным, а потом снова отражённым
  patch((i) => ({ ...i, frame: { ...i.frame, flipH: 1 } }))
  const m2 = noErr(setClipMirror(q, id, true, LIB))
  assert.equal(scene(m2, id).items.find((i) => i.mediaId === v && i.kind === 'media').frame.flipH, 0)
  assert.equal(scene(noErr(setClipMirror(m2, id, false, LIB)), id).items.find((i) => i.mediaId === v && i.kind === 'media').frame.flipH, 1)
}
{
  // --- слежение за лицом у куска, отражённого руками: кадр идёт за лицом на ту сторону, где оно на экране
  const at = (flipH) => {
    const { p, id, v } = make()
    const q = { ...p, items: p.items.map((i) => (i.mediaId === v && i.kind === 'media' ? { ...i, face: [{ t: 0, x: 0.25, y: 0.5, w: 0.3 }, { t: 60, x: 0.25, y: 0.5, w: 0.3 }], frame: { ...i.frame, flipH } } : i)) }
    const x = (s) => s.items.find((i) => i.mediaId === v && i.kind === 'media').keys.x[0].v
    return [x(openClipScene(q, id).scene), x(scene(noErr(setClipMirror(q, id, true, LIB)), id))]
  }
  const [plain, mirrored] = at(0)
  assert.ok(plain > 10)
  near(mirrored, -plain)
  near(at(1)[0], -plain, 1e-3, 'отражён руками')
  near(at(1)[1], plain)
}
console.log('clipPace: ok')
