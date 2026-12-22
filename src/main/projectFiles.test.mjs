import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJson } from './jsonFile.ts'
import { backupOf, inspectBroken, removeProjectFile, restoreProjectFile, saveProjectFile } from './projectFiles.ts'

const temp = async (t) => {
  const d = await mkdtemp(join(tmpdir(), 'bobina-files-'))
  t.after(() => rm(d, { recursive: true, force: true }))
  return d
}
const valid = (x) => (x && typeof x === 'object' && typeof x.name === 'string' ? x : null)
const big = (n, size) => ({ name: `п${n}`, n, pad: 'я'.repeat(size) })

test('одновременные записи в один файл: файл цел, побеждает последняя, мусора нет', async (t) => {
  const f = join(await temp(t), 'a.json')
  // длинная и короткая вперемешку: общий временный файл раньше оставлял хвост длинной записи после короткой
  await Promise.all(Array.from({ length: 40 }, (_, n) => writeJson(f, big(n, n % 2 ? 10 : 400_000))))
  assert.equal(JSON.parse(await readFile(f, 'utf8')).n, 39)
  assert.deepEqual(await readdir(join(f, '..')), ['a.json'])
})

test('сорвавшаяся запись не держит очередь', async (t) => {
  const d = await temp(t)
  await writeFile(join(d, 'x'), '')
  await assert.rejects(writeJson(join(d, 'x', 'a.json'), {}))
  await writeJson(join(d, 'b.json'), { ok: 1 })
  assert.equal(JSON.parse(await readFile(join(d, 'b.json'), 'utf8')).ok, 1)
})

test('битый проект: виден по имени, возвращается из копии, битый файл сохраняется', async (t) => {
  const f = join(await temp(t), 'pabc1.json')
  await saveProjectFile(f, big(1, 10))
  // копия свежая — вторая запись её не трогает
  await saveProjectFile(f, big(2, 10))
  assert.equal(JSON.parse(await readFile(backupOf(f), 'utf8')).n, 1)
  // копия старая — обновляется
  await saveProjectFile(f, big(3, 10), 0)
  assert.equal(JSON.parse(await readFile(backupOf(f), 'utf8')).n, 3)

  await writeFile(f, '{"name":"п3","n":3,"pad":"я')
  assert.deepEqual(await inspectBroken(f, valid), { name: 'п3', restorable: true })
  await restoreProjectFile(f, valid)
  assert.equal(JSON.parse(await readFile(f, 'utf8')).n, 3)
  assert.match(await readFile(`${f}.broken`, 'utf8'), /^\{"name":"п3"/)

  await removeProjectFile(f)
  assert.deepEqual(await readdir(join(f, '..')), [])
})

test('копии нет: имя достаётся из обрывка, восстановление честно отказывает', async (t) => {
  const f = join(await temp(t), 'pabc2.json')
  await writeFile(f, '{"version":12,"name":"Мой \\"подкаст\\"","items":[')
  assert.deepEqual(await inspectBroken(f, valid), { name: 'Мой "подкаст"', restorable: false })
  await assert.rejects(restoreProjectFile(f, valid), /копии/)
  await writeFile(f, '')
  assert.deepEqual(await inspectBroken(f, valid), { name: 'Проект без имени', restorable: false })
})
