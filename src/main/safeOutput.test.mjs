import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { assertNotSource, writeOutput } from './safeOutput.ts'

const temp = async (t) => {
  const d = await mkdtemp(join(tmpdir(), 'bobina-out-'))
  t.after(() => rm(d, { recursive: true, force: true }))
  return d
}

test('экспорт поверх исходника запрещён, в том числе через ссылку и «..»', async (t) => {
  const d = await temp(t)
  const src = join(d, 'видео.mp4')
  await writeFile(src, 'исходник')
  const media = [{ path: src, name: 'видео.mp4' }]
  await assert.rejects(assertNotSource(src, media), /видео\.mp4.*исходник/)
  await assert.rejects(assertNotSource(`${d}/../${basename(d)}/видео.mp4`, media), /исходник/)
  await symlink(src, join(d, 'ссылка.mp4'))
  await assert.rejects(assertNotSource(join(d, 'ссылка.mp4'), media), /исходник/)
  await assertNotSource(join(d, 'новое.mp4'), media)
  await writeFile(join(d, 'другое.mp4'), 'исходник')
  await assertNotSource(join(d, 'другое.mp4'), media)
})

test('старый файл меняется только после успеха', async (t) => {
  const d = await temp(t)
  const out = join(d, 'ролик.mp4')
  await writeFile(out, 'старый')
  await assert.rejects(
    writeOutput(out, async (tmp) => {
      assert.equal(extname(tmp), '.mp4')
      await writeFile(tmp, 'половина')
      assert.equal(await readFile(out, 'utf8'), 'старый')
      throw new Error('Отменено')
    }),
    /Отменено/
  )
  assert.equal(await readFile(out, 'utf8'), 'старый')
  assert.deepEqual(await readdir(d), ['ролик.mp4'])

  const r = await writeOutput(out, async (tmp) => {
    await writeFile(tmp, 'новый')
    return 7
  })
  assert.deepEqual(r, { path: out, result: 7 })
  assert.equal(await readFile(out, 'utf8'), 'новый')
  assert.deepEqual(await readdir(d), ['ролик.mp4'])
})
