/**
 * Файлы режима «Телефон» для окна: phone://local/<путь>. Эмодзи и подарки докачиваются сами, когда понадобились первый
 * раз, и остаются на диске. Отдаются только имена по списку ниже, путь наружу папки режима собрать нельзя.
 */
import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { LOCK_PAPERS, nftKey, nftModelOnly, parseNftLink, parseNftPage, type LockPaper, type NftInfo } from '../../shared/phone'
import { serveFile } from '../serveFile'
import { phoneDir } from './dirs'
import { fetchBytes, saveFile } from './fetchFile'
import { nftPicture } from './nftKit'

const EMOJI = 'https://cdn.jsdelivr.net/npm/emoji-datasource-apple@16.0.0/img/apple/64/'
const GIFTS = 'https://cdn.changes.tg/gifts/originals/'
/** большие коробки звёзд и Premium — из веб-клиента Telegram */
const BOXES = 'https://raw.githubusercontent.com/morethanwords/tweb/e37907d1a27e39f07743571e68fbf13aa803f7c7/public/assets/tgs/'
/** обои экрана блокировки iOS 27, 1320×2868 */
const PAPERS = 'https://media.idownloadblog.com/wp-content/uploads/2026/06/iOS-27-wallpaper-'
const PAPER_FILE: Record<LockPaper, string> = { dark: 'Dark-Ink', light: 'Mud', blue: 'Dark-Blue', copper: 'Dark-Brown' }

const STATIC = /^(kit\/(fonts|icons|sound)\/[\w-]+\.(otf|ttf|png|wav)|kit\/pattern\.svg|nft\/[a-z0-9-]+\.(json|img)|images\/[a-z0-9]+\.(png|jpg))$/

/** Имена эмодзи в наборе: где-то с пометкой fe0f, где-то без неё. */
const emojiNames = (code: string): string[] => {
  const bare = code.split('-').filter((c) => c !== 'fe0f').join('-')
  return [...new Set([code, bare, `${bare}-fe0f`, ...(bare.endsWith('-20e3') ? [bare.replace('-20e3', '-fe0f-20e3')] : [])])]
    .map((c) => c.split('-').map((x) => x.padStart(4, '0')).join('-'))
}

async function fetchMissing(path: string): Promise<Buffer | null> {
  const emoji = /^emoji\/([0-9a-f]{2,5}(?:-[0-9a-f]{2,5}){0,12})\.png$/.exec(path)
  if (emoji) {
    for (const name of emojiNames(emoji[1])) {
      try {
        return await fetchBytes(`${EMOJI}${name}.png`)
      } catch (e) {
        // такого имени в наборе нет — пробуем следующее; нет сети — остальные тоже не ответят
        if (!/HTTP 40[34]/.test(String(e))) return null
      }
    }
    return null
  }
  const paper = LOCK_PAPERS.find((p) => path === `papers/${p}.jpg`)
  if (paper) return fetchBytes(`${PAPERS}${PAPER_FILE[paper]}.jpg`).then((b) => (b.readUInt16BE(0) === 0xffd8 ? b : null)).catch(() => null)
  const box = /^gifts\/(Gift(?:3|6|12)\.json)$/.exec(path)
  if (box) return fetchBytes(BOXES + box[1]).catch(() => null)
  const pic = /^nft\/pic\/([a-z0-9-]+)\.png$/.exec(path)
  if (pic) return nftPicture(pic[1]).catch(() => null)
  const gift = /^gifts\/(\d{10,24})\.json$/.exec(path)
  if (gift) return fetchBytes(`${GIFTS}${gift[1]}/Original.json`).catch(() => null)
  return null
}

const inFlight = new Map<string, Promise<boolean>>()
function ensure(path: string): Promise<boolean> {
  let p = inFlight.get(path)
  if (!p) {
    p = (async () => {
      const data = await fetchMissing(path)
      if (!data) return false
      await saveFile(phoneDir(...path.split('/')), data)
      return true
    })().finally(() => inFlight.delete(path))
    inFlight.set(path, p)
  }
  return p
}

/** Тип картинки по первым байтам: узор NFT приходит без расширения. */
async function sniff(file: string): Promise<string> {
  const f = await open(file, 'r')
  try {
    const b = Buffer.alloc(16)
    await f.read(b, 0, 16, 0)
    const s = b.toString('latin1')
    return s.startsWith('RIFF') ? 'image/webp' : s.startsWith('\x89PNG') ? 'image/png' : s.startsWith('\xff\xd8') ? 'image/jpeg' : 'image/svg+xml'
  } finally {
    await f.close()
  }
}

export async function servePhoneFile(url: string): Promise<Response> {
  const path = decodeURIComponent(new URL(url).pathname.slice(1))
  const lazy = /^(emoji\/[0-9a-f-]+\.png|gifts\/\w+\.json|nft\/pic\/[a-z0-9-]+\.png|papers\/[a-z]+\.jpg)$/.test(path)
  if (!lazy && !STATIC.test(path)) return new Response('forbidden', { status: 403 })
  const file = phoneDir(...path.split('/'))
  if (!existsSync(file) && !(lazy && (await ensure(path)))) return new Response('not found', { status: 404 })
  const extra: Record<string, string> = { 'Access-Control-Allow-Origin': '*' }
  if (path.endsWith('.img')) extra['Content-Type'] = await sniff(file)
  else if (path.endsWith('.svg')) extra['Content-Type'] = 'image/svg+xml'
  else if (path.endsWith('.json')) extra['Content-Type'] = 'application/json'
  return serveFile(file, null, extra)
}

/** NFT по ссылке: страница t.me, анимация и узор. Всё ложится на диск, сценарий хранит только данные карточки. */
export async function loadNft(link: string): Promise<NftInfo> {
  const ref = parseNftLink(link)
  if (!ref) throw new Error('Нужна ссылка вида t.me/nft/PlushPepe-1')
  const page = await fetchBytes(`https://t.me/nft/${ref.slug}-${ref.number}`).catch((e: unknown) => {
    throw new Error(`Не открылась страница подарка: ${e instanceof Error ? e.message : String(e)}`)
  })
  const parsed = parseNftPage(page.toString('utf8'), ref)
  if (!parsed) throw new Error(`Подарок ${ref.slug} #${ref.number} не найден`)
  const key = nftKey(ref)
  try {
    const lottie = async (url: string): Promise<unknown> => JSON.parse(gunzipSync(await fetchBytes(url)).toString('utf8'))
    const fragment = async (): Promise<unknown> => nftModelOnly(await lottie(`https://nft.fragment.com/gift/${key}.tgs`))
    // на странице лежит сама модель; Fragment запасной: он бывает недоступен, и там подарок вместе с фоном
    const anim = parsed.anim ? await lottie(parsed.anim).catch(fragment) : await fragment()
    const data = /^data:[^,]*;base64,(.*)$/s.exec(parsed.pattern)
    if (!data && !parsed.pattern.startsWith('https://')) throw new Error('узор без картинки')
    await saveFile(phoneDir('nft', `${key}.img`), data ? Buffer.from(data[1], 'base64') : await fetchBytes(parsed.pattern))
    await saveFile(phoneDir('nft', `${key}.json`), JSON.stringify(anim))
  } catch (e) {
    throw new Error(`Не скачалась анимация подарка: ${e instanceof Error ? e.message : String(e)}`)
  }
  return parsed.nft
}
