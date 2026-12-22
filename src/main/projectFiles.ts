/**
 * Файлы проектов на диске: запись с запасной копией, поиск битых и восстановление. Без Electron — проверяется тестами.
 * Проект лежит в <id>.json, запасная копия — рядом в <id>.json.bak (целый проект не старше BACKUP_EVERY на момент записи).
 */
import { readFile, rename, rm, stat } from 'node:fs/promises'
import { inFileQueue, writeText } from './jsonFile.ts'

/** Чаще копию не обновляем: автосохранение идёт после каждой правки. */
export const BACKUP_EVERY = 2 * 60_000

export const backupOf = (file: string): string => `${file}.bak`

const age = async (file: string): Promise<number> => {
  try {
    return Date.now() - (await stat(file)).mtimeMs
  } catch {
    return Infinity
  }
}

export function saveProjectFile(file: string, value: unknown, every = BACKUP_EVERY): Promise<void> {
  const text = JSON.stringify(value)
  return inFileQueue(file, async () => {
    await writeText(file, text)
    // копия пишется из того же целого текста, а не с диска: битый файл в неё не попадёт. Не вышла — сам проект уже сохранён
    if ((await age(backupOf(file))) >= every) await writeText(backupOf(file), text).catch(() => {})
  })
}

/** Что известно о файле, который не читается: имя (сколько удалось достать) и есть ли целая копия. */
export async function inspectBroken(file: string, valid: (raw: unknown) => { name: string } | null): Promise<{ name: string; restorable: boolean }> {
  try {
    const p = valid(JSON.parse(await readFile(backupOf(file), 'utf8')))
    if (p) return { name: p.name, restorable: true }
  } catch {
    /* копии нет или она тоже битая */
  }
  const raw = await readFile(file, 'utf8').catch(() => '')
  const m = /"name":("(?:[^"\\]|\\.)*")/.exec(raw)
  try {
    if (m) return { name: JSON.parse(m[1]) as string, restorable: false }
  } catch {
    /* имя тоже побито */
  }
  return { name: 'Проект без имени', restorable: false }
}

/** Ставит запасную копию на место битого файла; сам битый файл остаётся рядом как <id>.json.broken. */
export function restoreProjectFile(file: string, valid: (raw: unknown) => unknown | null): Promise<void> {
  return inFileQueue(file, async () => {
    const text = await readFile(backupOf(file), 'utf8').catch(() => {
      throw new Error('Запасной копии этого проекта нет')
    })
    let ok = false
    try {
      ok = !!valid(JSON.parse(text))
    } catch {
      ok = false
    }
    if (!ok) throw new Error('Запасная копия тоже повреждена')
    await rename(file, `${file}.broken`).catch(() => {})
    await writeText(file, text)
  })
}

export function removeProjectFile(file: string): Promise<void> {
  return inFileQueue(file, async () => {
    for (const f of [file, backupOf(file), `${file}.broken`]) await rm(f, { force: true })
  })
}
