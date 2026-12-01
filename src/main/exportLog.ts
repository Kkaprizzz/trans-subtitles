/** Лог сбоя (и отмены) экспорта: полный вывод ffmpeg и сведения о системе в файл, чтобы причину можно было разобрать без доступа к компьютеру. */
import { app } from 'electron'
import { arch, cpus, freemem, release, totalmem } from 'node:os'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { formatExportLog } from '../shared/ffmpeg'

const KEEP = 5
let last: string | null = null
/** в этом экспорте уже записан лог отмены (его пишет ffmpeg, работавший в момент отмены) */
let cancelLogged = false

export const lastExportLog = (): string | null => last
export const cancelLogWritten = (): boolean => cancelLogged
export const resetExportLog = (): void => {
  last = null
  cancelLogged = false
}

export interface ExportFailure {
  title: string
  error: string
  args: string[]
  stderr: string
  inputs: string[]
  settings: string
  /** экспорт отменили, а не сбой */
  cancelled?: boolean
  /** ход экспорта: работали ли процессы, последний отчёт о прогрессе */
  progress?: string
}

/** Записать лог и вернуть путь; не получилось записать — null (экспорт из-за этого не ломаем). Хранятся последние KEEP логов. */
export async function writeExportLog(f: ExportFailure): Promise<string | null> {
  try {
    const dir = join(app.getPath('userData'), 'logs')
    await mkdir(dir, { recursive: true })
    const when = new Date()
    const file = join(dir, `export-${when.toISOString().replace(/[:.]/g, '-')}.log`)
    const mb = (b: number): number => Math.round(b / 1048576)
    await writeFile(
      file,
      formatExportLog({ ...f, appVersion: app.getVersion(), platform: process.platform, osRelease: release(), arch: arch(), cpus: cpus().length, totalMemMB: mb(totalmem()), freeMemMB: mb(freemem()), when }),
      'utf8'
    )
    const old = (await readdir(dir)).filter((n) => /^export-.*\.log$/.test(n)).sort().slice(0, -KEEP)
    await Promise.all(old.map((n) => rm(join(dir, n), { force: true })))
    last = file
    if (f.cancelled) cancelLogged = true
    return file
  } catch {
    return null
  }
}
