/**
 * Проекты монтажки: userData/projects-v3/<id>.json. Список для стартового экрана, запись с запасной копией (projectFiles.ts),
 * копия, удаление, экспорт в файл и импорт из файла.
 */
import { app } from 'electron'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { projectDuration, sanitizeProject, uid, type Project } from '../shared/project'
import type { ProjectSummary } from '../shared/types'
import { inspectBroken, removeProjectFile, restoreProjectFile, saveProjectFile } from './projectFiles'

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
    try {
      const p = sanitizeProject(JSON.parse(await readFile(join(dir(), f), 'utf8')))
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
      const b = await inspectBroken(join(dir(), f), sanitizeProject)
      const updatedAt = await stat(join(dir(), f)).then((s) => s.mtime.toISOString(), () => '')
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
