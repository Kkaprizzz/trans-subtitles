// Мини-таймлайн клипа: кадр клипа, копия сцены, подмена проекта и запись обратно, сохранение, удаление файла.
import assert from 'node:assert/strict'
import { BG_TRACK, openClipScene, addClip, clipCanvas, withClipBackground, clipLength, clipView, duplicateClip, fillFrame, isPortrait, makeClip, newClipCanvas, patchClip, sceneFromMain, writeClipView } from './cut.ts'
import { addMedia, insertMedia, itemEnd, newProject, removeMedia, sanitizeProject, splitAt } from './project.ts'
import { DEFAULT_STYLE } from './timeline.ts'

const V = (path, duration) => ({ path, name: path, duration, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false })

let p = newProject('Н')
p = addMedia(p, V('/pod.mp4', 100)).p
p = addMedia(p, V('/b.mp4', 20)).p
const [pod, other] = p.media.map((m) => m.id)
p = insertMedia(p, pod, 0).p
assert.deepEqual(p.canvas, { w: 1280, h: 720 })

// --- кадр клипа
assert.deepEqual(clipCanvas(makeClip(pod, 0, 5)), { w: 1080, h: 1920 }, 'у клипа без кадра — 9:16, как раньше')
assert.deepEqual(clipCanvas(makeClip(pod, 0, 5, { canvas: { w: 1080, h: 1080 } })), { w: 1080, h: 1080 })
assert.deepEqual(newClipCanvas(p), { w: 1280, h: 720 }, 'новый клип — кадр проекта')
assert.deepEqual(newClipCanvas({ canvas: null }), { w: 1920, h: 1080 })
assert.equal(isPortrait({ w: 1080, h: 1920 }), true)
assert.equal(isPortrait({ w: 1920, h: 1080 }), false)

// --- «заполнить кадр»: 16:9 в 9:16 — масштаб ≈ 316 %, сдвиг по offsetX
const mid = fillFrame(1280, 720, 1080, 1920, 0.5)
assert.ok(Math.abs(mid.scale - 316.05) < 0.1, `масштаб ${mid.scale}`)
assert.equal(mid.x, 0, 'по центру без сдвига')
assert.ok(fillFrame(1280, 720, 1080, 1920, 0).x > 100, 'левый край: картинка сдвинута вправо')
assert.ok(fillFrame(1280, 720, 1080, 1920, 1).x < -100, 'правый край: влево')
assert.equal(fillFrame(1280, 720, 1920, 1080, 0.5), null, 'тот же формат — кадр не нужен')

// --- сцена из общего таймлайна
const added = addClip(p, pod, 10, 30, { canvas: { w: 1080, h: 1920 } })
p = added.p
const clip = p.clips[0]
const scene = sceneFromMain(p, clip)
assert.equal(scene.items.length, 1)
assert.equal(scene.items[0].start, 0, 'сцена идёт с нуля')
assert.deepEqual([scene.items[0].in, scene.items[0].out], [10, 40])
assert.ok(Math.abs(scene.items[0].frame.scale - 316.05) < 0.1, 'кроп клипа стал кадром куска')
assert.deepEqual(scene.markers, [])
// блюр-фон кадр куска не трогает (его заменит рамка/слой)
const fb = sceneFromMain(patchClip(p, clip.id, { framing: 'fit-blur' }), patchClip(p, clip.id, { framing: 'fit-blur' }).clips[0])
assert.equal(fb.items[0].frame.scale, 100)
// сцена не меняет общий проект
assert.equal(p.items.length, 1)

// --- подмена проекта и запись обратно
const view = clipView(p, { ...clip, title: 'Лес' }, scene)
assert.equal(view.name, 'Лес')
assert.deepEqual(view.canvas, { w: 1080, h: 1920 })
assert.deepEqual(view.clips, [])
assert.equal(view.style.posY, 72, 'в вертикальном кадре субтитры ниже')
assert.equal(clipView(p, { ...clip, canvas: { w: 1920, h: 1080 } }, scene).style.posY, DEFAULT_STYLE.posY, 'в горизонтальном — как у проекта')
// правка: разрезали сцену, поменяли кадр и название
let next = splitAt(view, 5)
next = { ...next, canvas: { w: 1080, h: 1080 }, name: 'Новое имя' }
const w = writeClipView(p, clip.id, next, view)
const c1 = w.clips[0]
assert.equal(c1.seq.items.length, 2, 'сцена записана в клип')
assert.deepEqual(c1.canvas, { w: 1080, h: 1080 })
assert.equal(c1.title, 'Новое имя')
assert.equal(w.items.length, 1, 'общий таймлайн не тронут')
assert.equal(clipLength(c1), 30)
assert.equal(clipLength({ start: 0, end: 12, seq: null }), 12)
// без правки названия оно остаётся
assert.equal(writeClipView(p, clip.id, { ...view, items: view.items }, view).clips[0].title, clip.title)
// стиль: в настройки клипа попадают только изменённые поля
const styled = writeClipView(p, clip.id, { ...view, style: { ...view.style, size: 11 } }, view)
assert.deepEqual(styled.clips[0].look.style, { size: 11 })

// --- сохранение и чтение сцены
const saved = JSON.parse(JSON.stringify(w))
const back = sanitizeProject(saved)
assert.equal(back.clips[0].seq.items.length, 2)
assert.deepEqual(back.clips[0].canvas, { w: 1080, h: 1080 })
assert.equal(back.items.length, 1)
// битая сцена не ломает проект: куски чужого файла и мусор выбрасываются
const dirty = JSON.parse(JSON.stringify(w))
dirty.clips[0].seq.items.push({ id: 'x', mediaId: 'нет такого', trackId: dirty.clips[0].seq.tracks[0].id, start: 0, in: 0, out: 5 }, 'мусор')
assert.equal(sanitizeProject(dirty).clips[0].seq.items.length, 2)
dirty.clips[0].canvas = { w: 3, h: 'x' }
assert.equal(sanitizeProject(dirty).clips[0].canvas, null, 'кривой кадр сбрасывается (клип снова 9:16)')

// --- файл из «Медиа» уходит и из сцены клипа
let q = w
q = { ...q, clips: q.clips.map((c) => ({ ...c, seq: { ...c.seq, items: [...c.seq.items, { ...c.seq.items[0], id: 'zz', mediaId: other }] } })) }
const cut = removeMedia(q, other)
assert.equal(cut.clips[0].seq.items.some((i) => i.mediaId === other), false)
assert.equal(cut.clips[0].seq.items.length, 2)
// файл убран прямо из мини-таймлайна (в проекте клипа его уже нет): уходит и из общего проекта
const viewWith = clipView(q, q.clips[0], q.clips[0].seq)
const gone = writeClipView(q, clip.id, removeMedia(viewWith, other), viewWith)
assert.equal(gone.media.some((m) => m.id === other), false)

// --- дубль берёт сцену с собой, и она независима
const dup = duplicateClip(w, clip.id)
const d = dup.p.clips.find((c) => c.id === dup.id)
assert.equal(d.seq.items.length, 2)
assert.notEqual(d.seq, w.clips[0].seq)
assert.deepEqual(d.canvas, w.clips[0].canvas)

// --- размытый фон: копии кусков под всеми дорожками, сцена клипа не меняется
const bgView = clipView(p, clip, scene)
assert.equal(withClipBackground(bgView, 0), bgView, 'без фона ничего не меняется')
assert.equal(withClipBackground(bgView, undefined), bgView)
const withBg = withClipBackground(bgView, 60)
assert.equal(bgView.items.length, scene.items.length, 'исходный проект клипа не тронут')
const copy = withBg.items.find((i) => i.id === `bg-${scene.items[0].id}`)
assert.ok(copy, 'у куска есть копия для фона')
assert.equal(copy.trackId, BG_TRACK)
assert.equal(copy.audio, false)
assert.equal(copy.effects[0].type, 'blur')
assert.equal(copy.effects[0].values.strength, 60)
assert.ok(copy.frame.scale > 300, 'копия растянута на весь кадр 9:16')
const bgIdx = withBg.tracks.findIndex((t) => t.id === BG_TRACK)
assert.equal(withBg.tracks[bgIdx - 1].kind, 'video', 'дорожка фона идёт сразу после видеодорожек')
assert.equal(withBg.tracks.slice(bgIdx + 1).every((t) => t.kind === 'audio'), true)

// --- перенос старых клипов при первом открытии
{
  // «Целиком на блюре»: кадр куска не трогаем, фон — размытая копия
  const old = patchClip(p, clip.id, { framing: 'fit-blur' })
  const o = openClipScene(old, clip.id)
  const oc = o.p.clips[0]
  assert.equal(oc.seq.items[0].frame.scale, 100)
  assert.equal(oc.look.bgBlur, 60, 'у «на блюре» включился размытый фон')
  assert.deepEqual(oc.canvas, { w: 1080, h: 1920 })
  // повторное открытие ничего не меняет
  assert.equal(openClipScene(o.p, clip.id).p, o.p)
  // уже настроенный фон не затирается
  const kept = openClipScene(patchClip({ ...p, clips: p.clips.map((c) => ({ ...c, look: { bgBlur: 20 } })) }, clip.id, { framing: 'fit-blur' }), clip.id)
  assert.equal(kept.p.clips[0].look.bgBlur, 20)
  // кроп: без фона, кадр заполняет холст
  const c0 = openClipScene(p, clip.id).p.clips[0]
  assert.equal(c0.look ?? null, null)
  assert.ok(c0.seq.items[0].frame.scale > 300)
  // клип без кадра (как в старых проектах) открывается в 9:16 и запоминает его
  const legacy = { ...p, clips: p.clips.map((c) => ({ ...c, canvas: null })) }
  assert.deepEqual(openClipScene(legacy, clip.id).p.clips[0].canvas, { w: 1080, h: 1920 })
  // нет файла — не открыть
  assert.equal(openClipScene({ ...p, media: [], items: [] }, clip.id), null)

  // слежение за лицом: ключи положения и масштаба (как в вертикальном проекте), ручной сдвиг клипа поверх
  const track = [
    { t: 10, x: 0.3, y: 0.4, w: 0.08 },
    { t: 25, x: 0.7, y: 0.4, w: 0.08 }
  ]
  const withFace = { ...p, items: p.items.map((i) => ({ ...i, face: track })) }
  const f = openClipScene(withFace, clip.id).p.clips[0].seq.items[0]
  assert.ok(f.keys.x.length >= 2, 'по лицу построены ключи положения')
  assert.ok(f.keys.x[0].v > f.keys.x[f.keys.x.length - 1].v, 'лицо слева → картинка сдвинута вправо, лицо справа → влево')
  assert.ok(f.keys.scale.length >= 2, 'лицо мелкое — есть приближение')
  const shifted = openClipScene({ ...withFace, clips: withFace.clips.map((c) => ({ ...c, offsetX: 0.9 })) }, clip.id).p.clips[0].seq.items[0]
  assert.ok(shifted.keys.x[0].v < f.keys.x[0].v, 'ручной сдвиг вправо двигает окно кропа вправо (картинка влево)')
}

console.log('clipScene: ok')
