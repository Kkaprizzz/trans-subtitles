/**
 * Проекты монтажки: userData/projects-v3/<id>.json. Список для стартового экрана, запись с запасной копией (projectFiles.ts),
 * копия, удаление, экспорт в файл и импорт из файла.
 */
import { app } from 'electron'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isNewerFormat, NEWER_FORMAT_TEXT, projectDuration, sanitizeProject, uid, type Project } from '../shared/project'
import { adaptProject, appOf } from '../shared/adapt'
import type { OpenProgress, ProjectSummary } from '../shared/types'
import { inspectBroken, keepOriginal, removeProjectFile, restoreProjectFile, saveProjectFile } from './projectFiles'

const dir = (): string => join(app.getPath('userData'), 'projects-v3')
const SAFE_ID = /^[a-z0-9]{4,40}$/i
const fileOf = (id: string): string => {
  if (!SAFE_ID.test(id)) throw new Error('Неверный id проекта')
  return join(dir(), `${id}.json`)
}

export async function listProjects(): Promise<ProjectSummary[]> {
  await mkdir(dir(), { recursive: true })
  const out: ProjectSummary[] = []
  for (const f of await readdir(dir())) {
    if (!f.endsWith('.json')) continue
    const id = f.slice(0, -'.json'.length)
    if (!SAFE_ID.test(id)) continue
    let newer: string | null = null
    try {
      const raw = JSON.parse(await readFile(join(dir(), f), 'utf8')) as unknown
      if (isNewerFormat(raw)) newer = String((raw as { name?: unknown }).name ?? '').slice(0, 120) || 'Проект'
      const p = sanitizeProject(raw)
      if (!p) throw new Error('Файл проекта повреждён')
      out.push({
        id,
        name: p.name,
        updatedAt: p.updatedAt || (await stat(join(dir(), f))).mtime.toISOString(),
        duration: projectDuration(p),
        files: p.media.length,
        canvas: p.canvas
      })
    } catch {
      // битый проект виден в списке: молча пропавший проект выглядел бы как потерянная работа
      const updatedAt = await stat(join(dir(), f)).then((s) => s.mtime.toISOString(), () => '')
      // цел, просто не для этой версии: старую запасную копию поверх него не предлагаем
      if (newer) {
        out.push({ id, name: newer, updatedAt, duration: 0, files: 0, canvas: null, broken: 'newer' })
        continue
      }
      const b = await inspectBroken(join(dir(), f), sanitizeProject)
      out.push({ id, name: b.name, updatedAt, duration: 0, files: 0, canvas: null, broken: b.restorable ? 'restorable' : 'lost' })
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Файл для обложки проекта: первое по времени видео на таймлайне. */
export async function projectCover(id: string): Promise<{ path: string; duration: number } | null> {
  const p = await readProject(id)
  const first = [...p.items].filter((i) => i.kind === 'media').sort((a, b) => a.start - b.start).find((i) => p.media.find((m) => m.id === i.mediaId)?.hasVideo)
  const m = first && p.media.find((x) => x.id === first.mediaId)
  return m ? { path: m.path, duration: m.duration } : null
}

export async function readProject(id: string): Promise<Project> {
  const p = sanitizeProject(JSON.parse(await readFile(fileOf(id), 'utf8')))
  if (!p) throw new Error('Файл проекта повреждён')
  return { ...p, id }
}

/** Шаг обновления виден хотя бы столько: сам он занимает миллисекунды, и полоска промелькнула бы нечитаемой. */
const STEP_SHOW = 250
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Открытие в редакторе. Проект из другой версии сначала откладывается рядом нетронутым, потом приводится к этой (adapt.ts)
 * и сразу записывается, чтобы второй раз этого не делать.
 */
export async function openProject(id: string, tell: (e: OpenProgress) => void): Promise<{ project: Project; notes: string[] }> {
  const file = fileOf(id)
  const text = await readFile(file, 'utf8')
  const raw: unknown = JSON.parse(text)
  const app_ = app.getVersion()
  const seen = sanitizeProject(raw)
  if (!seen) {
    throw new Error(isNewerFormat(raw) ? NEWER_FORMAT_TEXT : 'Файл проекта повреждён')
  }
  const head = { id, name: seen.name, canvas: seen.canvas }
  tell({ ...head, label: 'Читаю проект', value: 0.1 })
  if (appOf(raw) === app_) return { project: { ...seen, id }, notes: [] }
  tell({ ...head, label: 'Сохраняю копию старого проекта', value: 0.15 })
  const kept = await keepOriginal(file, app_, text).then(() => true, () => false)
  await pause(STEP_SHOW)
  const r = await adaptProject(raw, app_, async (label, part) => {
    tell({ ...head, label, value: 0.2 + part * 0.3 })
    await pause(STEP_SHOW)
  })
  if (!r) throw new Error('Файл проекта повреждён')
  const project = { ...r.project, id }
  // без копии оригинала поверх него не пишем: проект откроется, а запишется при первой правке
  if (kept) await saveProjectFile(file, project).catch(() => {})
  return { project, notes: r.notes }
}

export async function writeProject(p: Project): Promise<Project> {
  const clean = sanitizeProject(p)
  if (!clean) throw new Error('Некорректный проект')
  const next = { ...clean, updatedAt: new Date().toISOString() }
  await saveProjectFile(fileOf(next.id), next)
  return next
}

export async function deleteProject(id: string): Promise<void> {
  await removeProjectFile(fileOf(id))
}

/** Битый проект: на его место встаёт запасная копия. */
export async function restoreProject(id: string): Promise<void> {
  await restoreProjectFile(fileOf(id), sanitizeProject)
}

export async function duplicateProject(id: string): Promise<Project> {
  const p = await readProject(id)
  return writeProject({ ...p, id: uid('p'), name: `${p.name} (копия)`, createdAt: new Date().toISOString() })
}

/** Импорт: новый id, чтобы не затереть свой проект с тем же id. */
export async function importProjectFile(path: string): Promise<Project> {
  const p = sanitizeProject(JSON.parse(await readFile(path, 'utf8')))
  if (!p) throw new Error('Это не файл проекта Бобины или он повреждён')
  return writeProject({ ...p, id: uid('p'), createdAt: p.createdAt || new Date().toISOString() })
}

export async function exportProjectFile(id: string, path: string): Promise<void> {
  const p = await readProject(id)
  await writeFile(path, JSON.stringify(p, null, 1))
}
