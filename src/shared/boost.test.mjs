// Громкость до 200% (кусок и клип) и шаг по кадрам.
import test from 'node:test'
import assert from 'node:assert/strict'
import { addPoint, cleanPoints, gainPeak, movePoint } from './audio.ts'
import { clipMaster } from './cut.ts'
import { buildExport } from './exportGraph.ts'
import { stepFrame } from './num.ts'
import { addMedia, cleanLook, insertMedia, newProject, sanitizeProject } from './project.ts'

const make = (volume, gain = []) => {
  let p = addMedia(newProject('Г'), { path: '/a.mp4', name: 'a', duration: 20, hasVideo: true, hasAudio: true, width: 640, height: 360, fps: 30, needsPreview: false }).p
  p = insertMedia(p, p.media[0].id, 0).p
  return { ...p, items: p.items.map((i) => ({ ...i, volume, gain })) }
}
const graph = (p, master) => buildExport(p, { W: 640, H: 360, fps: 30, format: 'h264', quality: 'small', subLayers: [], master }, '/o.mp4').args.filter((_, i, a) => a[i - 1] === '-filter_complex').join(';')

test('кусок громче 100%: переживает сохранение и уходит в экспорт до ограничителя', () => {
  const p = sanitizeProject(JSON.parse(JSON.stringify(make(2, []))))
  assert.equal(p.items[0].volume, 2)
  assert.match(graph(p), /volume=2\.000.*alimiter/)
  assert.match(graph(make(1, [{ t: 0, v: 1 }, { t: 10, v: 1.8 }])), /1\.8000|0\.8000/)
})

test('точки линии — до 200%', () => {
  assert.deepEqual(cleanPoints([{ t: 1, v: 1.7 }, { t: 2, v: 9 }]), [{ t: 1, v: 1.7 }, { t: 2, v: 2 }])
  assert.equal(addPoint([], 1.6, 3).points[0].v, 1.6)
  assert.equal(movePoint([{ t: 1, v: 1 }], 0, 1, 5, 0, 10)[0].v, 2)
  assert.equal(gainPeak([{ t: 1, v: 0.5 }, { t: 2, v: 1.5 }], 1, 0, 5), 1.5)
})

test('клип громче 100%: усиление стоит до ограничителя, 100% не хранится', () => {
  assert.deepEqual(cleanLook({ volume: 180 }), { volume: 180 })
  assert.deepEqual(cleanLook({ volume: 900 }), { volume: 200 })
  assert.equal(cleanLook({ volume: 100 }), null)
  assert.equal(clipMaster({ volume: 200 }).volume, 2)
  assert.match(graph(make(1), clipMaster({ volume: 200 })), /amix=[^,]+,volume=2\.000,alimiter/)
})

test('шаг на кадр: по одному вперёд и назад, без пропусков, на любой частоте', () => {
  for (const fps of [23.976, 24, 25, 30, 59.94, 60]) {
    let t = 0
    for (let n = 1; n <= 500; n++) {
      t = stepFrame(t, fps, 1)
      assert.ok(Math.abs(t - n / fps) < 1e-9, `${fps}: ${n}`)
      // время могло округлиться до миллисекунд или сдвинуться на 2 мс — кадр тот же
      assert.ok(Math.abs(stepFrame(Math.round(t * 1000) / 1000, fps, 1) - (n + 1) / fps) < 1e-9)
      assert.ok(Math.abs(stepFrame(t + 0.002, fps, -1) - (n - 1) / fps) < 1e-9)
    }
  }
  assert.equal(stepFrame(0, 30, -1), 0)
  assert.equal(stepFrame(0.05, 30, 1), 2 / 30, 'между кадрами — на ближайший вперёд')
  assert.equal(stepFrame(0.05, 30, -1), 1 / 30, 'и назад')
})
