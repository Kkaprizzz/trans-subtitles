/** Сценарии режима «Телефон»: по файлу на сценарий в папке данных. Проекты монтажки о них не знают. */
import { readdir, rm } from 'node:fs/promises'
import { copyScenario, nextScenario, sampleScenario, sanitizeScenario, summarize, type PhoneScenario, type PhoneSummary } from '../../shared/phone'
import { readJson, writeJson } from '../jsonFile'
import { phoneDir } from './dirs'

const fileOf = (id: string): string => {
  if (!/^[a-z0-9-]{1,40}$/i.test(id)) throw new Error('Некорректный сценарий')
  return phoneDir('scenarios', `${id}.json`)
}

async function all(): Promise<PhoneScenario[]> {
  const names = (await readdir(phoneDir('scenarios')).catch(() => [])).filter((n) => n.endsWith('.json'))
  const list = await Promise.all(names.map(async (n) => sanitizeScenario(await readJson(phoneDir('scenarios', n)))))
  return list.filter((s) => s !== null).sort((a, b) => b.updatedAt - a.updatedAt)
}

export const listScenarios = async (): Promise<PhoneSummary[]> => (await all()).map(summarize)

export async function readScenario(id: string): Promise<PhoneScenario> {
  const sc = sanitizeScenario(await readJson(fileOf(id)))
  if (!sc) throw new Error('Сценарий не читается')
  return sc
}

export async function writeScenario(raw: unknown): Promise<PhoneScenario> {
  const sc = sanitizeScenario(raw)
  if (!sc) throw new Error('Некорректный сценарий')
  const saved = { ...sc, updatedAt: Date.now() }
  await writeJson(fileOf(saved.id), saved, { indent: 1 })
  return saved
}

/** Новый сценарий: самый первый — готовый пример, дальше — пустой с настройками последнего. */
export async function createScenario(): Promise<PhoneScenario> {
  const list = await all()
  return writeScenario(list.length === 0 ? sampleScenario() : nextScenario(list[0], freeName(list, 'Сценарий')))
}

export async function duplicateScenario(id: string): Promise<PhoneScenario> {
  const sc = await readScenario(id)
  return writeScenario(copyScenario(sc, freeName(await all(), sc.name.replace(/ \(\d+\)$/, ''))))
}

export const deleteScenario = (id: string): Promise<void> => rm(fileOf(id), { force: true })

function freeName(list: PhoneScenario[], base: string): string {
  const names = new Set(list.map((s) => s.name))
  if (!names.has(base)) return base
  for (let i = 2; ; i++) if (!names.has(`${base} (${i})`)) return `${base} (${i})`
}
