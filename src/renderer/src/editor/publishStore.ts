/**
 * Публикация на YouTube: черновики полей, ход загрузки и список файлов — на всё время работы приложения.
 * Окно можно закрыть и открыть снова: ничего не теряется, загрузка идёт в фоне.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { errorText } from '../../../shared/errors'
import { parseHashtags, hashtagLine, type PublishEvent, type PublishFile, type PublishJob } from '../../../shared/youtube'

export interface Draft {
  title: string
  description: string
  /** как набрано в поле: «#один #два» */
  tags: string
  /** null — все отмеченные в шапке каналы */
  accountIds: string[] | null
  /** время выхода «ГГГГ-ММ-ДДTЧЧ:ММ» по местному времени; пусто — сразу */
  at: string
  /** текст ролика для подсказки ИИ; пусто — ИИ не из чего предлагать */
  text: string
  include: boolean
}

export interface PublishState {
  files: PublishFile[]
  drafts: Record<string, Draft>
  /** путь → канал → ход */
  status: Record<string, Record<string, PublishEvent>>
  busy: boolean
  error: string | null
}

let state: PublishState = { files: [], drafts: {}, status: {}, busy: false, error: null }
const subs = new Set<() => void>()
const set = (patch: Partial<PublishState>): void => {
  state = { ...state, ...patch }
  subs.forEach((f) => f())
}
const subscribe = (f: () => void): (() => void) => {
  subs.add(f)
  return () => subs.delete(f)
}

export const emptyDraft = (): Draft => ({ title: '', description: '', tags: '', accountIds: null, at: '', text: '', include: true })

export interface Seed {
  path: string
  title: string
  description: string
  hashtags: string[]
  text: string
}

/** Поля новых экспортов: для клипов «Нарезки» — то, что придумал ИИ; для остальных пустые. */
export function seedDrafts(seeds: Seed[]): void {
  const drafts = { ...state.drafts }
  const status = { ...state.status }
  for (const s of seeds) {
    drafts[s.path] = { ...emptyDraft(), title: s.title, description: s.description, tags: hashtagLine(s.hashtags), text: s.text }
    delete status[s.path]
  }
  set({ drafts, status })
}

export function patchDraft(path: string, patch: Partial<Draft>): void {
  set({ drafts: { ...state.drafts, [path]: { ...(state.drafts[path] ?? emptyDraft()), ...patch } } })
}

export async function refreshFiles(): Promise<PublishFile[]> {
  const files = await window.api.publishFiles()
  const drafts = { ...state.drafts }
  for (const f of files) if (!drafts[f.path]) drafts[f.path] = emptyDraft()
  set({ files, drafts })
  return files
}

export async function addFile(): Promise<void> {
  const f = await window.api.publishAddFile()
  if (f) await refreshFiles()
}

export async function removeFile(path: string): Promise<void> {
  await window.api.publishForget(path)
  const drafts = { ...state.drafts }
  const status = { ...state.status }
  delete drafts[path]
  delete status[path]
  set({ files: state.files.filter((f) => f.path !== path), drafts, status })
}

let listening = false
function ensureListener(): void {
  if (listening) return
  listening = true
  window.api.onPublish((e) => {
    set({ status: { ...state.status, [e.path]: { ...state.status[e.path], [e.accountId]: e } } })
  })
}

/** Задание из черновика: каналы, куда это видео уже ушло, пропускаем. */
export function buildJob(path: string, d: Draft, selectedIds: string[], knownIds: Set<string>, status: PublishState['status']): { job: PublishJob; noAccounts: boolean; allDone: boolean } {
  const ids = (d.accountIds ?? selectedIds).filter((id) => knownIds.has(id))
  const left = ids.filter((id) => status[path]?.[id]?.state !== 'done')
  const t = d.at ? new Date(d.at).getTime() : NaN
  return {
    job: { path, title: d.title, description: d.description, hashtags: parseHashtags(d.tags), accountIds: left, publishAt: Number.isFinite(t) ? t : null },
    noAccounts: ids.length === 0,
    allDone: ids.length > 0 && left.length === 0
  }
}

export async function startPublish(jobs: PublishJob[]): Promise<void> {
  if (state.busy) return
  ensureListener()
  const status = { ...state.status }
  for (const j of jobs) {
    const row = { ...status[j.path] }
    for (const a of j.accountIds) row[a] = { path: j.path, accountId: a, state: 'wait', value: 0 }
    status[j.path] = row
  }
  set({ busy: true, error: null, status })
  try {
    await window.api.publishStart(jobs)
  } catch (e) {
    set({ error: errorText(e) })
  } finally {
    set({ busy: false })
  }
}

export const cancelPublish = (): void => void window.api.publishCancel()

export function usePublish(): PublishState {
  const s = useSyncExternalStore(subscribe, () => state)
  useEffect(() => {
    ensureListener()
    void refreshFiles().catch(() => {})
  }, [])
  return s
}
