/**
 * Загрузка роликов на YouTube (resumable upload) и список файлов, которые можно публиковать.
 * Публиковать можно только то, что Бобина сама экспортировала в этой сессии, или файл, выбранный через диалог.
 */
import { dialog, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { jobProblems, shortProblem, type PublishEvent, type PublishFile, type PublishJob } from '../shared/youtube'
import { probeMedia } from './media'
import { accessToken } from './youtube'
import { uploadFile } from './youtubeProtocol'

// --- файлы для публикации

const files = new Map<string, PublishFile>()

async function describe(path: string): Promise<PublishFile> {
  const info = await probeMedia(path)
  const problem = info.hasVideo ? shortProblem(info.width ?? 0, info.height ?? 0, info.duration) : 'нет видео'
  return { path, name: basename(path, extname(path)), width: info.width ?? 0, height: info.height ?? 0, duration: info.duration, problem }
}

/** Запомнить готовые экспорты: файлы с видео попадают в окно публикации. Звук и мусор молча пропускаем. */
export async function registerPublishFiles(paths: string[]): Promise<PublishFile[]> {
  const out: PublishFile[] = []
  for (const p of paths) {
    if (!/\.(mp4|mov|m4v|webm|mkv)$/i.test(p) || !existsSync(p)) continue
    try {
      const f = await describe(p)
      files.set(p, f)
      out.push(f)
    } catch {
      /* не открылся — публиковать нечего */
    }
  }
  return out
}

export function listPublishFiles(): PublishFile[] {
  // файл могли удалить после экспорта — такой из списка уходит
  for (const p of [...files.keys()]) if (!existsSync(p)) files.delete(p)
  return [...files.values()]
}

export function forgetPublishFile(path: string): void {
  files.delete(path)
}

/** «Добавить файл»: диалог выбора видео; null — отмена. Файл, не подходящий для Shorts, тоже добавляется — с причиной. */
export async function pickPublishFile(win: BrowserWindow): Promise<PublishFile | null> {
  const r = await dialog.showOpenDialog(win, {
    title: 'Выбери видео для публикации',
    properties: ['openFile'],
    filters: [{ name: 'Видео', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv'] }]
  })
  if (r.canceled || !r.filePaths[0]) return null
  const f = await describe(r.filePaths[0])
  files.set(f.path, f)
  return f
}

// --- загрузка

let current: AbortController | null = null

export function cancelPublish(): void {
  current?.abort()
}

export const publishing = (): boolean => current !== null

/** Загрузить пачку: по порядку, каждое видео на каждый выбранный канал. Сбой одного канала не останавливает остальные. */
export async function publishJobs(jobs: PublishJob[], emit: (e: PublishEvent) => void): Promise<void> {
  if (current) throw new Error('Публикация уже идёт')
  if (jobs.length === 0) throw new Error('Нечего публиковать')
  const now = Date.now()
  for (const j of jobs) {
    if (!files.has(j.path)) throw new Error('Файл не из экспорта этой сессии: добавьте его кнопкой «Добавить файл»')
    const problems = jobProblems(j, now)
    if (problems.length) throw new Error(`«${j.title.trim() || basename(j.path)}»: ${problems.join(', ')}`)
  }
  const ac = new AbortController()
  current = ac
  try {
    for (const j of jobs) for (const a of j.accountIds) emit({ path: j.path, accountId: a, state: 'wait', value: 0 })
    for (const j of jobs) {
      for (const accountId of j.accountIds) {
        if (ac.signal.aborted) {
          emit({ path: j.path, accountId, state: 'error', value: 0, message: 'Отменено' })
          continue
        }
        try {
          const token = await accessToken(accountId, ac.signal)
          const r = await uploadFile({ token, job: j, path: j.path, onProgress: (value) => emit({ path: j.path, accountId, state: 'upload', value }), signal: ac.signal })
          // проверка: непроверенное приложение Google может принудительно закрыть видео — об этом нужно сказать сразу
          const forcedPrivate = j.publishAt === null && r.privacy !== '' && r.privacy !== 'public'
          emit({
            path: j.path,
            accountId,
            state: 'done',
            value: 1,
            videoId: r.id,
            message: forcedPrivate ? 'YouTube сделал видео приватным: проект Google Cloud ещё не проверен. Откройте видео в Студии и поменяйте доступ вручную' : undefined
          })
        } catch (e) {
          emit({ path: j.path, accountId, state: 'error', value: 0, message: e instanceof Error ? e.message : String(e) })
        }
      }
    }
  } finally {
    current = null
  }
}
