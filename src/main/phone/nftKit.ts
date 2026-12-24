/**
 * Готовые NFT: список коллекций, у каждой модели, фоны и значки (api.changes.tg — оттуда же, откуда обычные подарки).
 * Списки лежат на диске и раз в неделю обновляются; без сети работают старые. Файлы подарка качаются при выборе.
 */
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { nftSlug, parseNftKit, type NftArt, type NftKit } from '../../shared/phone'
import { phoneDir } from './dirs'
import { fetchBytes, saveFile } from './fetchFile'

const API = 'https://api.changes.tg/'
const WEEK = 7 * 24 * 3600 * 1000

async function list(name: string, url: string): Promise<unknown> {
  const file = phoneDir('nft', 'lists', `${name}.json`)
  const old = async (): Promise<unknown> => JSON.parse(await readFile(file, 'utf8'))
  const age = await stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity)
  if (age < WEEK) return old().catch(() => fresh())
  return fresh().catch((e: unknown) => old().catch(() => Promise.reject(e)))
  async function fresh(): Promise<unknown> {
    const data = JSON.parse((await fetchBytes(API + url)).toString('utf8')) as unknown
    await saveFile(file, JSON.stringify(data))
    return data
  }
}
const explain = (what: string) => (e: unknown): never => {
  throw new Error(`${what}: ${e instanceof Error ? e.message : String(e)}`)
}

export async function nftGifts(): Promise<string[]> {
  const v = await list('gifts', 'gifts').catch(explain('Не загрузился список NFT'))
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && nftSlug(x) !== '') : []
}
async function known(gift: string): Promise<string> {
  if (!(await nftGifts()).includes(gift)) throw new Error('Такой коллекции нет')
  return gift
}

export async function nftKit(gift: string): Promise<NftKit> {
  const g = encodeURIComponent(await known(gift))
  const raw = await Promise.all((['models', 'backdrops', 'symbols'] as const).map((k) => list(`${nftSlug(gift)}-${k}`, `${k}/${g}`))).catch(explain(`Не загрузилась коллекция ${gift}`))
  const kit = parseNftKit(raw[0], raw[1], raw[2])
  if (!kit) throw new Error(`Коллекция ${gift} пустая`)
  return kit
}

/** Анимация модели и картинка значка на диск; вернёт имена файлов для карточки. */
export async function nftFiles(gift: string, model: string, symbol: string): Promise<NftArt> {
  const kit = await nftKit(gift)
  if (!kit.models.some((x) => x.id === model) || !kit.symbols.some((x) => x.id === symbol)) throw new Error('Такой модели или значка нет')
  const [g, m, s] = [gift, model, symbol].map(encodeURIComponent)
  const art = { model: `${nftSlug(gift)}--${nftSlug(model)}`, symbol: `${nftSlug(gift)}--${nftSlug(symbol)}` }
  const need = async (file: string, url: string, check?: (b: Buffer) => unknown): Promise<void> => {
    const path = phoneDir('nft', file)
    if (existsSync(path)) return
    const data = await fetchBytes(API + url)
    check?.(data)
    await saveFile(path, data)
  }
  await Promise.all([need(`${art.model}.json`, `model/${g}/${m}.json`, (b) => JSON.parse(b.toString('utf8'))), need(`${art.symbol}.img`, `symbol/${g}/${s}.png?size=128`)]).catch(explain('Не скачался подарок'))
  return art
}
/** Картинка коллекции для выбора. */
export const nftPicture = (slug: string): Promise<Buffer> => fetchBytes(`${API}original/${slug}.png?size=128`)
