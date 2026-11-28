/** Чтение и запись JSON-файлов настроек: запись через временный файл и rename, чтобы обрыв не оставил половину. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Содержимое файла или null, если файла нет или он не читается как JSON. */
export async function readJson(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

export async function writeJson(file: string, value: unknown, opts: { indent?: number; mode?: number } = {}): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, opts.indent), opts.mode ? { mode: opts.mode } : 'utf8')
  await rename(tmp, file)
}
