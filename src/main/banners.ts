/**
 * Библиотека баннеров: готовые анимированные оверлеи пользователя. Хранится список ссылок на файлы на диске
 * (userData/banners.json), общий для всех проектов; сами файлы не копируются и при удалении из списка не трогаются.
 * У каждого запомнен отпечаток файла (размер и время изменения): файл, перезаписанный под тем же именем,
 * перечитывается ffprobe при следующем показе списка, иначе библиотека отдавала бы в проект старую длину.
 */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BannerEntry, MediaInfo } from '../shared/types'
import { readJson, writeJson } from './jsonFile'
import { probeMedia } from './media'

/** sig — отпечаток файла «размер|время изменения», по нему видно, что файл перезаписали. */
type Stored = MediaInfo & { id: string; sig?: string }
const file = (): string => join(app.getPath('userData'), 'banners.json')
let cache: Stored[] | null = null

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)

function clean(raw: unknown): Stored[] {
  if (!Array.isArray(raw)) return []
  const out: Stored[] = []
  for (const x of raw as Array<Record<string, unknown>>) {
    if (!x || typeof x.path !== 'string' || typeof x.id !== 'string' || out.some((o) => o.path === x.path)) continue
    out.push({
      id: x.id,
      path: x.path,
      name: typeof x.name === 'string' && x.name ? x.name.slice(0, 120) : x.path.split(/[\\/]/).pop() || 'Баннер',
      duration: num(x.duration) ?? 0,
      hasVideo: x.hasVideo !== false,
      hasAudio: x.hasAudio === true,
      videoCodec: typeof x.videoCodec === 'string' ? x.videoCodec : undefined,
      needsPreview: x.needsPreview === true,
      hasAlpha: x.hasAlpha === true ? true : undefined,
      width: num(x.width),
      height: num(x.height),
      fps: num(x.fps),
      sig: typeof x.sig === 'string' ? x.sig : undefined
    })
  }
  return out
}

async function load(): Promise<Stored[]> {
  if (cache) return cache
  cache = clean(await readJson(file()))
  return cache
}

async function save(list: Stored[]): Promise<void> {
  cache = list
  await writeJson(file(), list, { indent: 1 })
}

/** Отпечаток файла; null — файла нет или он не читается. */
async function signature(path: string): Promise<string | null> {
  try {
    const st = await stat(path)
    return `${st.size}|${Math.floor(st.mtimeMs)}`
  } catch {
    return null
  }
}

/** Свежие данные ffprobe поверх записи: имя (его мог задать пользователь) и id остаются. */
const withInfo = (b: Stored, i: MediaInfo, sig: string | undefined): Stored => ({ ...i, id: b.id, name: b.name, sig })

/** Перечитывает файлы, отпечаток которых изменился (или ещё не записан). */
async function refresh(list: Stored[]): Promise<Stored[]> {
  let changed = false
  const out: Stored[] = []
  for (const b of list) {
    const sig = await signature(b.path)
    if (!sig || sig === b.sig) {
      out.push(b)
      continue
    }
    try {
      out.push(withInfo(b, await probeMedia(b.path), sig))
    } catch {
      // файл как раз перезаписывают или он испорчен: оставляем прежнюю запись, попробуем при следующем показе
      out.push(b)
      continue
    }
    changed = true
  }
  if (changed) await save(out)
  return out
}

/** Список для окна: у каждого видно, на месте ли файл. Перезаписанные файлы перечитываются. */
export async function listBanners(): Promise<BannerEntry[]> {
  return (await refresh(await load())).map(({ sig: _sig, ...b }) => ({ ...b, missing: !existsSync(b.path) }))
}

/** Добавляет файлы в библиотеку (повторный путь обновляет данные файла, имя и место в списке остаются). */
export async function addBanners(infos: MediaInfo[]): Promise<BannerEntry[]> {
  const list = [...(await load())]
  for (const i of infos) {
    if (!i.hasVideo) continue
    const sig = (await signature(i.path)) ?? undefined
    const at = list.findIndex((b) => b.path === i.path)
    if (at >= 0) list[at] = withInfo(list[at], i, sig)
    else list.push({ ...i, id: randomUUID(), sig })
  }
  await save(list)
  return listBanners()
}

export async function removeBanner(id: string): Promise<BannerEntry[]> {
  await save((await load()).filter((b) => b.id !== id))
  return listBanners()
}

export async function renameBanner(id: string, name: string): Promise<BannerEntry[]> {
  const nm = name.trim().slice(0, 120)
  if (nm) await save((await load()).map((b) => (b.id === id ? { ...b, name: nm } : b)))
  return listBanners()
}
