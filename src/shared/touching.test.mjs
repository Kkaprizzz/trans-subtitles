/** Куски впритык, группы со своими субтитрами, склейка, отделённый звук, короткий файл — баги аудита 2026-12-22. */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addMedia, addSubtitles, beyondFile, beyondNotes, deleteItems, insertMedia, isNewerFormat, itemEnd, moveItem, moveItems, newProject, refreshMedia, sanitizeProject, splitAt, splitItem, subsOf, subsTargets, trackOf, trimItem
} from './project.ts'
import { deleteKeyAt, detachAudio, insertFreeze, joinSelected, keyTimes, setLoop, setSpeed } from './mix.ts'
import { snapPoint, snapTargets } from './snap.ts'
import { addClip, openClipScene } from './cut.ts'
import { evalKeys } from './anim.ts'
import { histReducer, emptyHist } from './history.ts'

const FILE = { path: '/a.mp4', name: 'a.mp4', duration: 60, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false }
const base = () => {
  const p = addMedia(newProject('Т'), FILE).p
  return insertMedia(p, p.media[0].id, 0).p
}
const media = (p) => p.items.filter((i) => i.kind === 'media').sort((a, b) => a.start - b.start)
const sounds = (p) => media(p).filter((i) => i.audio)
const videos = (p) => media(p).filter((i) => trackOf(p, i.trackId).kind === 'video')
const overlap = (p) => {
  let worst = 0
  for (const a of p.items) for (const b of p.items) if (a !== b && a.trackId === b.trackId && a.start <= b.start) worst = Math.max(worst, Math.min(itemEnd(a), itemEnd(b)) - b.start)
  return worst
}
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 4e-3, `${what}: ${a} вместо ${b}`)
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3, 4]
/** разрезы «как мышкой»: любое время, не кадр */
const cuts = (len) => Array.from({ length: 60 }, (_, k) => len * (0.2 + (0.6 * ((k * 0.618034) % 1))))

test('скорость: край у разреза упирается в соседа, магнит возвращает кусок на его дорожку', () => {
  for (const sp of SPEEDS) {
    const src = base()
    const fast = setSpeed(src, [src.items[0].id], sp).p
    for (const t of cuts(itemEnd(fast.items[0]))) {
      const p = splitAt(fast, t)
      const [l, r] = media(p)
      assert.ok(overlap(trimItem(p, l.id, 'end', itemEnd(l) + 5)) < 3e-3, `×${sp}, разрез ${t}: левый заехал на правый`)
      assert.ok(overlap(trimItem(p, r.id, 'start', r.start - 5)) < 3e-3, `×${sp}, разрез ${t}: правый заехал на левый`)
      let q = moveItem(p, r.id, r.trackId, r.start + 10)
      q = moveItem(q, r.id, r.trackId, snapPoint(itemEnd(l) + 0.1, snapTargets(q, { except: [r.id] }), 0.3).t)
      assert.equal(q.items.find((i) => i.id === r.id).trackId, l.trackId, `×${sp}, разрез ${t}: улетел на другую дорожку`)
      // удаление со сдвигом закрывает дыру
      near(media(deleteItems(p, [l.id], true))[0].start, 0, `×${sp}, разрез ${t}: дыра закрыта`)
      // группой назад к соседу
      const g = moveItems(moveItem(p, r.id, r.trackId, r.start + 10), [r.id], -20, 0)
      near(g.items.find((i) => i.id === r.id).start, itemEnd(l), `×${sp}: группа встала впритык`)
    }
  }
})

test('подрезка самого короткого куска не уводит начало за начало файла', () => {
  for (const sp of SPEEDS) {
    let p = base()
    p = setSpeed(p, [p.items[0].id], sp).p
    p = trimItem(p, p.items[0].id, 'end', 0.1)
    p = moveItem(p, p.items[0].id, p.items[0].trackId, 5)
    for (const t of [0, 4.9, 5.05, 9]) assert.ok(trimItem(p, p.items[0].id, 'start', t).items[0].in >= 0)
  }
})

test('видео на дорожку своих субтитров: субтитры переезжают выше', () => {
  let p = splitAt(base(), 20)
  p = addSubtitles(p, p.items.map((i) => i.id))
  const vs = videos(p)
  const subsTrack = subsOf(p, vs[0].id)[0].trackId
  for (const [name, q] of [
    ['группа', moveItems(p, vs.map((v) => v.id), 0, -1)],
    ['группа со сдвигом', moveItems(p, vs.map((v) => v.id), 5, -1)],
    ['одно видео', moveItem(p, vs[0].id, subsTrack, 0)]
  ]) {
    assert.ok(overlap(q) < 3e-3, `${name}: ничего не наехало`)
    assert.equal(q.items.find((i) => i.id === vs[0].id).trackId, subsTrack, `${name}: видео там, куда тянули`)
    const at = (id) => q.tracks.findIndex((t) => t.id === id)
    const s = subsOf(q, vs[0].id)[0]
    assert.ok(s && at(s.trackId) < at(subsTrack), `${name}: субтитры выше видео и связь цела`)
  }
  const both = moveItems(p, vs.map((v) => v.id), 0, -1)
  assert.equal(subsOf(both, vs[0].id)[0].trackId, subsOf(both, vs[1].id)[0].trackId, 'субтитры группы вместе на одной дорожке')
})

test('субтитры разрезанного видео остаются на одной дорожке', () => {
  const p = base()
  const q = addSubtitles(p, [p.items[0].id])
  const cut = splitAt(splitAt(q, 20), 40)
  const vs = videos(cut)
  for (const [name, x] of [
    ['разрез', cut],
    ['стоп-кадр', insertFreeze(q, videos(q)[0].id, 20, 3).p],
    ['группа', moveItems(cut, vs.map((v) => v.id), 7, 0)],
    ['скорость', setSpeed(cut, [vs[0].id], 0.5).p]
  ]) {
    const subs = x.items.filter((i) => i.kind === 'subs')
    assert.ok(subs.length > 1 && new Set(subs.map((s) => s.trackId)).size === 1, `${name}: субтитры на одной дорожке`)
    assert.equal(x.tracks.length, q.tracks.length, `${name}: лишних дорожек нет`)
    assert.ok(overlap(x) < 3e-3, `${name}: ничего не наехало`)
  }
})

test('«Соединить» не склеивает через стоп-кадр и чужой кусок', () => {
  let p = base()
  p = insertFreeze(p, p.items[0].id, 30, 3).p
  const [a, b] = media(p)
  const r = joinSelected(p, [a.id, b.id])
  assert.equal(r.joined, 0)
  assert.equal(r.p, p, 'проект не тронут')
  assert.match(r.error, /стоп-кадр/)
  const fz = p.items.find((i) => i.kind === 'freeze')
  assert.match(joinSelected(p, [a.id, fz.id, b.id]).error, /[Сс]топ-кадр/)
  // стоп-кадр убран — дырка закрывается, как раньше
  const clean = joinSelected(deleteItems(p, [fz.id]), [a.id, b.id])
  assert.equal(clean.joined, 1)
  near(clean.closedGap, 3, 'дырка')
  // чужой кусок между половинами
  let q = splitAt(splitAt(base(), 20), 40)
  const [x, , z] = media(q)
  q = { ...q, items: q.items.map((i) => (i.id === z.id ? { ...i, in: 20, out: 40 } : i)) }
  assert.match(joinSelected(q, [x.id, z.id]).error, /другой кусок/)
})

test('«Субтитры» при отделённом звуке: идут за звуком, даже подрезанным, вторых не появляется', () => {
  const press = (p, sel = []) => addSubtitles(p, subsTargets(p, sel).map((i) => i.id))
  const check = (p, n, what) => {
    const subs = p.items.filter((i) => i.kind === 'subs')
    assert.equal(subs.length, n, `${what}: субтитров ${subs.length}`)
    for (const s of subs) assert.ok(p.items.find((i) => i.id === s.link)?.audio, `${what}: связь со звуком`)
  }
  const det = (p) => detachAudio(p, videos(p)[0].id).p
  let p = det(base())
  p = trimItem(p, sounds(p)[0].id, 'end', 50)
  check(press(p), 1, 'подрезан')
  near(itemEnd(press(p).items.find((i) => i.kind === 'subs')), 50, 'длина по звуку')
  check(press(press(p)), 1, 'нажали дважды')
  check(press(p, [videos(p)[0].id]), 1, 'выделено немое видео')
  let had = det(press(base()))
  had = trimItem(had, sounds(had)[0].id, 'end', 50)
  check(press(had), 1, 'субтитры уже были')
  let cut = det(base())
  cut = splitItem(cut, sounds(cut)[0].id, 20).p
  check(press(cut), 2, 'звук разрезан')
  // так испортила прежняя версия: субтитры висят на немой картинке
  const d = det(press(base()))
  const broken = { ...d, items: d.items.map((i) => (i.kind === 'subs' ? { ...i, link: videos(d)[0].id } : i)) }
  check(press(broken), 1, 'исправляются, а не удваиваются')
  // звука на таймлайне нет совсем — подписываем картинку, как раньше
  const mute = det(base())
  assert.equal(press(deleteItems(mute, [sounds(mute)[0].id])).items.filter((i) => i.kind === 'subs').length, 1)
})

test('стоп-кадр: отделённый звук и субтитры режутся и едут вместе с видео, музыка стоит', () => {
  let p = base()
  p = addSubtitles(p, [p.items[0].id])
  p = detachAudio(p, videos(p)[0].id).p
  const music = addMedia(p, { path: '/m.wav', name: 'm.wav', duration: 50, hasVideo: false, hasAudio: true, needsPreview: false })
  p = insertMedia(music.p, music.id, 0).p
  const r = insertFreeze(p, videos(p)[0].id, 30, 3).p
  const voice = sounds(r).filter((i) => i.mediaId === p.media[0].id)
  assert.deepEqual(voice.map((i) => [i.start, itemEnd(i)]), [[0, 30], [33, 63]])
  assert.deepEqual(videos(r).map((i) => [i.start, itemEnd(i)]), [[0, 30], [33, 63]])
  assert.deepEqual(r.items.filter((i) => i.kind === 'subs').map((i) => i.start).sort((a, b) => a - b), [0, 33])
  assert.ok(r.items.filter((i) => i.kind === 'subs').every((s) => r.items.find((x) => x.id === s.link)?.audio))
  assert.deepEqual(sounds(r).filter((i) => i.mediaId === music.id).map((i) => [i.start, itemEnd(i)]), [[0, 50]], 'музыка целая и на месте')
  assert.ok(overlap(r) < 3e-3)
  // стык двух кусков под сплошным звуком: стоп-кадр в стыке режет звук там же
  let q = base()
  q = detachAudio(q, videos(q)[0].id).p
  q = splitItem(q, videos(q)[0].id, 20).p
  const e = insertFreeze(q, videos(q)[1].id, 20, 3).p
  assert.deepEqual(sounds(e).map((i) => i.start), [0, 23])
  // закреплённая дорожка звука не трогается
  const lockId = sounds(q)[0].trackId
  const lk = insertFreeze({ ...q, tracks: q.tracks.map((t) => (t.id === lockId ? { ...t, locked: true } : t)) }, videos(q)[0].id, 10, 3).p
  assert.deepEqual(sounds(lk).map((i) => i.start), [0])
  // звук сдвинут относительно картинки нарочно — это уже другой звук, стоит
  let off = base()
  off = detachAudio(off, videos(off)[0].id).p
  off = moveItem(off, sounds(off)[0].id, sounds(off)[0].trackId, 2)
  assert.deepEqual(sounds(insertFreeze(off, videos(off)[0].id, 30, 3).p).map((i) => i.start), [2])
  // скорость
  let f = base()
  f = setSpeed(f, [f.items[0].id], 1.5).p
  f = detachAudio(f, videos(f)[0].id).p
  const fz = insertFreeze(f, videos(f)[0].id, 13.337, 3).p
  near(sounds(fz)[1].start, videos(fz)[1].start, 'ускоренный звук вместе с видео')
  near(sounds(fz)[1].in, videos(fz)[1].in, 'и с того же места файла')
})

test('файл заменили коротким: куски, круги и клипы целы и после сохранения, есть предупреждение', () => {
  let p = splitAt(base(), 40)
  p = addClip(p, 5, 10).p
  p = addClip(p, 45, 10).p
  const info = (duration) => ({ ...FILE, duration })
  const save = (x) => sanitizeProject(JSON.parse(JSON.stringify(x)))
  const short = save(refreshMedia(p, p.media[0].id, info(30)))
  assert.deepEqual(media(short).map((i) => [i.in, i.out]), [[0, 40], [40, 60]])
  assert.equal(short.clips.length, 2)
  assert.deepEqual(beyondFile(short), [{ name: 'a.mp4', items: 2, clips: 1 }])
  assert.match(beyondNotes(short)[0], /a\.mp4.*кусков — 2, клипов — 1/)
  const back = save(refreshMedia(short, short.media[0].id, info(60)))
  assert.deepEqual([media(back), back.clips], [media(save(p)), save(p).clips], 'вернули файл — всё как было')
  assert.deepEqual(beyondFile(back), [])
  const fz = insertFreeze(p, media(p)[0].id, 35, 2).p
  assert.equal(save(refreshMedia(fz, fz.media[0].id, info(30))).items.filter((i) => i.kind === 'freeze').length, 1, 'стоп-кадр из пропавшей части не теряется')
  // подрезка такого куска не ломает длину
  for (const t of [1, 20, 39, 45]) for (const edge of ['start', 'end']) assert.ok(media(trimItem(short, media(short)[0].id, edge, t)).every((i) => i.out - i.in > 0.09))
  // круг не из самого конца файла
  let l = base()
  l = trimItem(l, l.items[0].id, 'end', 50)
  l = setLoop(l, [l.items[0].id], true).p
  const kept = save(refreshMedia(l, l.media[0].id, info(30)))
  assert.deepEqual(kept.items[0].loop, l.items[0].loop)
})

test('анимация в клипе та же после сохранения и открытия', () => {
  let p = base()
  const id = p.items[0].id
  const keys = { ...p.items[0].keys, y: [{ t: 0, v: 100, ease: true }, { t: 40, v: 0, ease: false }], x: [{ t: 2, v: 0, ease: false }, { t: 40, v: 50, ease: false }] }
  p = { ...p, items: p.items.map((i) => (i.id === id ? { ...i, keys } : i)) }
  const c = addClip(p, 0, 12)
  const opened = openClipScene(c.p, c.id)
  const again = sanitizeProject(JSON.parse(JSON.stringify(opened.p)))
  const it = (q) => q.clips[0].seq.items.find((i) => i.kind === 'media')
  for (let t = 0; t <= 12; t += 0.25) for (const k of ['x', 'y']) assert.ok(Math.abs(evalKeys(it(again).keys[k], 0, t) - evalKeys(keys[k], 0, t)) < 0.02, `${k} в ${t} с`)
  assert.ok(keyTimes(it(again)).every((t) => t <= 12.02), 'ключ за краем на таймлайне не показан')
  // видимых ключей не осталось — свойство держит последнее значение, а не едет к невидимому
  const only = trimItem(p, id, 'end', 12)
  const del = deleteKeyAt(only, id, 'y', 0).items[0]
  assert.deepEqual([del.keys.y, del.frame.y], [[], 100])
  // резка подрезанного куска и склейка обратно
  const half = splitAt(only, 6)
  const j = joinSelected(half, media(half).map((i) => i.id))
  assert.equal(j.joined, 1, j.error)
  for (const t of [0, 3, 6, 9, 12]) assert.ok(Math.abs(evalKeys(j.p.items[0].keys.y, 0, t) - evalKeys(keys.y, 0, t)) < 0.6, `после склейки в ${t} с`)
})

test('проект из более новой Бобины узнаётся, сведения о файле не создают шаг отмены', () => {
  assert.ok(isNewerFormat({ version: 13 }) && !isNewerFormat({ version: 12 }) && !isNewerFormat(null))
  let h = histReducer(emptyHist(1), { type: 'commit', words: 2, now: 0 })
  h = histReducer(h, { type: 'amend', fn: (x) => x * 10 })
  assert.deepEqual([h.present, h.past, histReducer(h, { type: 'undo' }).present], [20, [10], 10])
  assert.equal(histReducer(h, { type: 'amend', fn: (x) => x }), h)
})
