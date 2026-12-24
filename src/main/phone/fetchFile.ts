/** Скачивание файла целиком или никак: во временный .part, с проверкой размера, потом переименование. */
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

let counter = 0

/** Обрыв и таймаут своими словами: «fetch failed» человеку ничего не говорит. Отмену не трогаем. */
const offline = (e: unknown): never => {
  if (e instanceof TypeError || (e instanceof Error && e.name === 'TimeoutError')) throw new Error('нет связи с сервером', { cause: e })
  throw e
}

/** Содержимое по ссылке; понятная ошибка с кодом ответа. */
export async function fetchBytes(url: string, signal?: AbortSignal): Promise<Buffer> {
  const res = await fetch(url, { redirect: 'follow', signal: signal ?? AbortSignal.timeout(30_000) }).catch(offline)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer().catch(offline))
}

export async function saveFile(file: string, data: Buffer | string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const part = `${file}.${++counter}.part`
  try {
    await writeFile(part, data)
    await rename(part, file)
  } catch (e) {
    await rm(part, { force: true })
    throw e
  }
}

/** Большой файл потоком; onBytes — сколько уже скачано и сколько всего (0 — сервер не сказал). */
export async function downloadTo(url: string, file: string, onBytes: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const res = await fetch(url, { redirect: 'follow', signal }).catch(offline)
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length') ?? 0)
  const part = `${file}.part`
  let done = 0
  try {
    const source = Readable.fromWeb(res.body as never)
    source.on('data', (chunk: Buffer) => {
      done += chunk.length
      onBytes(done, total)
    })
    await pipeline(source, createWriteStream(part), { signal })
    if (total && done !== total) throw new Error(`скачано ${done} из ${total} байт`)
    await rename(part, file)
  } catch (e) {
    await rm(part, { force: true })
    throw e
  }
}
