import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uploadFile } from './youtubeProtocol.ts'

/** Сервер, который изображает YouTube: открывает загрузку, принимает куски, на втором куске один раз отвечает 500. */
function fakeYoutube({ failSecondChunkOnce = false, initStatus = 200 } = {}) {
  const seen = { meta: null, auth: '', chunks: [], queries: 0 }
  let received = Buffer.alloc(0)
  let failed = false
  const server = createServer((req, res) => {
    const parts = []
    req.on('data', (d) => parts.push(d))
    req.on('end', () => {
      const body = Buffer.concat(parts)
      if (req.method === 'POST' && req.url.startsWith('/upload/youtube/v3/videos')) {
        seen.auth = req.headers.authorization ?? ''
        if (initStatus !== 200) {
          res.writeHead(initStatus, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'x', errors: [{ reason: 'quotaExceeded' }] } }))
          return
        }
        seen.meta = JSON.parse(body.toString('utf8'))
        res.writeHead(200, { Location: `http://127.0.0.1:${server.address().port}/session/1` }).end()
        return
      }
      if (req.method === 'PUT' && req.url === '/session/1') {
        const m = /^bytes (\*|(\d+)-(\d+))\/(\d+)$/.exec(req.headers['content-range'] ?? '')
        const total = Number(m[4])
        if (m[1] === '*') {
          seen.queries++
          const h = received.length ? { Range: `bytes=0-${received.length - 1}` } : {}
          res.writeHead(received.length >= total ? 200 : 308, h).end(received.length >= total ? JSON.stringify({ id: 'vid123', status: { privacyStatus: seen.meta.status.privacyStatus } }) : '')
          return
        }
        const from = Number(m[2])
        if (failSecondChunkOnce && !failed && from > 0) {
          failed = true
          res.writeHead(500).end('oops')
          return
        }
        assert.equal(from, received.length, 'кусок приходит с того места, где остановились')
        received = Buffer.concat([received, body])
        seen.chunks.push([from, from + body.length - 1])
        if (received.length >= total) res.writeHead(200).end(JSON.stringify({ id: 'vid123', status: { privacyStatus: seen.meta.status.privacyStatus } }))
        else res.writeHead(308, { Range: `bytes=0-${received.length - 1}` }).end()
        return
      }
      res.writeHead(404).end()
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}`, data: () => received })))
}

const dir = await mkdtemp(join(tmpdir(), 'yt-test-'))
const file = join(dir, 'clip.mp4')
const content = Buffer.from(Array.from({ length: 10_000 }, (_, i) => i % 251))
await writeFile(file, content)
const job = { path: file, title: ' Как <мы> это сделали ', description: 'Описание', hashtags: ['подкаст', 'Интервью'], accountIds: ['a'], publishAt: null }
const base = { token: 't0k', job, path: file, signal: new AbortController().signal, backoff: () => 5, chunk: 4096 }

// --- сразу публично, куски по 4096 байт
{
  const f = await fakeYoutube()
  const progress = []
  const r = await uploadFile({ ...base, base: f.base, onProgress: (v) => progress.push(v) })
  assert.equal(r.id, 'vid123')
  assert.equal(r.privacy, 'public')
  assert.equal(f.seen.auth, 'Bearer t0k')
  assert.deepEqual(f.data(), content, 'файл дошёл целиком и без искажений')
  assert.deepEqual(f.seen.chunks, [[0, 4095], [4096, 8191], [8192, 9999]])
  assert.equal(f.seen.meta.snippet.title, 'Как мы это сделали', '«<» и «>» убраны')
  assert.equal(f.seen.meta.snippet.description, 'Описание\n\n#подкаст #Интервью')
  assert.deepEqual(f.seen.meta.snippet.tags, ['подкаст', 'Интервью'])
  assert.equal(f.seen.meta.status.privacyStatus, 'public')
  assert.equal(f.seen.meta.status.publishAt, undefined)
  assert.equal(f.seen.meta.status.selfDeclaredMadeForKids, false)
  assert.ok(progress.every((v, i) => i === 0 || v >= progress[i - 1]) && progress.at(-1) === 1, 'прогресс растёт до 100%')
  f.server.close()
}

// --- по расписанию: приватно + publishAt
{
  const f = await fakeYoutube()
  const at = Date.UTC(2030, 0, 2, 12, 30)
  await uploadFile({ ...base, job: { ...job, publishAt: at }, base: f.base, onProgress: () => {} })
  assert.equal(f.seen.meta.status.privacyStatus, 'private')
  assert.equal(f.seen.meta.status.publishAt, '2030-01-02T12:30:00.000Z')
  f.server.close()
}

// --- обрыв посреди загрузки: спрашиваем, сколько дошло, и продолжаем без потерь и повторов
{
  const f = await fakeYoutube({ failSecondChunkOnce: true })
  const r = await uploadFile({ ...base, base: f.base, onProgress: () => {} })
  assert.equal(r.id, 'vid123')
  assert.deepEqual(f.data(), content, 'после сбоя файл всё равно цел')
  assert.ok(f.seen.queries >= 1, 'был запрос «сколько байт получено»')
  f.server.close()
}

// --- ошибка Google понятным текстом
{
  const f = await fakeYoutube({ initStatus: 403 })
  await assert.rejects(uploadFile({ ...base, base: f.base, onProgress: () => {} }), /лимит/)
  f.server.close()
}

// --- отмена
{
  const f = await fakeYoutube()
  const ac = new AbortController()
  ac.abort()
  await assert.rejects(uploadFile({ ...base, signal: ac.signal, base: f.base, onProgress: () => {} }))
  f.server.close()
}

console.log('youtubeProtocol: ok')
