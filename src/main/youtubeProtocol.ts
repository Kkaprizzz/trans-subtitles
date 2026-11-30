/**
 * Протокол загрузки на YouTube (resumable upload): без Electron, чтобы проверяться тестом на локальном сервере.
 * Файл уходит кусками; при обрыве спрашиваем, сколько байт дошло, и продолжаем с этого места.
 */
import { open, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { cleanText, composeDescription, googleError, hiddenTags, YT_TITLE_MAX, type PublishJob } from '../shared/youtube.ts'

const CHUNK = 8 * 1024 * 1024 // кратно 256 КиБ — требование YouTube
const MAX_FAILS = 6

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Отменено'))
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Отменено'))), { once: true })
  })

const netErr = (e: unknown, signal?: AbortSignal): Error => {
  if (signal?.aborted) return new Error('Отменено')
  return new Error(`Нет связи с YouTube: ${e instanceof Error ? e.message : String(e)}`)
}

const mimeOf = (path: string): string => {
  const e = extname(path).toLowerCase()
  return e === '.mov' ? 'video/quicktime' : e === '.webm' ? 'video/webm' : e === '.mkv' ? 'video/x-matroska' : 'video/mp4'
}

export interface Uploaded {
  id: string
  privacy: string
}

function parseUploaded(body: string): Uploaded {
  const j = JSON.parse(body) as { id?: string; status?: { privacyStatus?: string } }
  if (!j.id) throw new Error('YouTube принял файл, но не вернул ссылку на видео')
  return { id: j.id, privacy: j.status?.privacyStatus ?? '' }
}

/** Сколько байт YouTube уже получил; если файл уже целиком — ответ видео. */
async function queryProgress(session: string, size: number, signal: AbortSignal): Promise<{ offset: number } | { done: Uploaded }> {
  const res = await fetch(session, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` }, signal })
  if (res.status === 200 || res.status === 201) return { done: parseUploaded(await res.text()) }
  if (res.status === 308) {
    const m = /-(\d+)$/.exec(res.headers.get('range') ?? '')
    return { offset: m ? Number(m[1]) + 1 : 0 }
  }
  throw new Error(googleError(res.status, await res.text()))
}

export interface UploadOptions {
  token: string
  job: PublishJob
  path: string
  onProgress: (v: number) => void
  signal: AbortSignal
  /** адрес API; по умолчанию настоящий YouTube (меняется только в тестах) */
  base?: string
  chunk?: number
  /** пауза перед повтором после сбоя, мс */
  backoff?: (fails: number) => number
}

export async function uploadFile(o: UploadOptions): Promise<Uploaded> {
  const { token, job, path, onProgress, signal } = o
  const chunkSize = o.chunk ?? CHUNK
  const backoff = o.backoff ?? ((n: number) => Math.min(30_000, 1000 * 2 ** n))
  const size = (await stat(path)).size
  if (size <= 0) throw new Error('Файл пустой')
  const scheduled = job.publishAt !== null
  const meta = {
    snippet: {
      title: cleanText(job.title).replace(/\s+/g, ' ').trim().slice(0, YT_TITLE_MAX),
      description: composeDescription(job.description, job.hashtags),
      tags: hiddenTags(job.hashtags),
      // 22 — «Люди и блоги»; Shorts определяются по формату ролика, а не по категории
      categoryId: '22'
    },
    status: {
      // выход по расписанию: загружаем приватным, YouTube сам откроет в указанный момент
      privacyStatus: scheduled ? 'private' : 'public',
      ...(scheduled ? { publishAt: new Date(job.publishAt as number).toISOString() } : {}),
      selfDeclaredMadeForKids: false,
      embeddable: true
    }
  }
  const init = await fetch(`${o.base ?? 'https://www.googleapis.com'}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': mimeOf(path)
    },
    body: JSON.stringify(meta),
    signal
  }).catch((e: unknown) => {
    throw netErr(e, signal)
  })
  if (!init.ok) throw new Error(googleError(init.status, await init.text()))
  const session = init.headers.get('location')
  if (!session) throw new Error('YouTube не открыл загрузку (нет адреса)')

  const fh = await open(path, 'r')
  try {
    let offset = 0
    let fails = 0
    onProgress(0)
    while (true) {
      const len = Math.min(chunkSize, size - offset)
      const buf = Buffer.alloc(len)
      const { bytesRead } = await fh.read(buf, 0, len, offset)
      if (bytesRead !== len) throw new Error('Файл изменился во время загрузки')
      let res: Response
      try {
        res = await fetch(session, { method: 'PUT', headers: { 'Content-Length': String(len), 'Content-Range': `bytes ${offset}-${offset + len - 1}/${size}` }, body: buf, signal })
      } catch (e) {
        if (signal.aborted) throw new Error('Отменено')
        if (++fails > MAX_FAILS) throw netErr(e, signal)
        await sleep(backoff(fails), signal)
        const q = await queryProgress(session, size, signal).catch(() => ({ offset }))
        if ('done' in q) return q.done
        offset = q.offset
        continue
      }
      if (res.status === 200 || res.status === 201) {
        onProgress(1)
        return parseUploaded(await res.text())
      }
      if (res.status === 308) {
        const m = /-(\d+)$/.exec(res.headers.get('range') ?? '')
        offset = m ? Number(m[1]) + 1 : 0
        fails = 0
        onProgress(Math.min(0.99, offset / size))
        continue
      }
      const body = await res.text()
      if (res.status >= 500 || res.status === 429) {
        if (++fails > MAX_FAILS) throw new Error(googleError(res.status, body))
        await sleep(backoff(fails), signal)
        const q = await queryProgress(session, size, signal).catch(() => ({ offset }))
        if ('done' in q) return q.done
        offset = q.offset
        continue
      }
      throw new Error(googleError(res.status, body))
    }
  } finally {
    await fh.close()
  }
}

