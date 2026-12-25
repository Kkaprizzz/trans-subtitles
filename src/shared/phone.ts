/**
 * Режим «Телефон»: сценарий переписки на экране айфона с Telegram. Здесь модель (шаги, настройки), её проверка и раскладка
 * по времени: сценарий → сообщения, нажатия, звуки. Рисует это renderer/src/phone/engine.ts, одинаково в окне и в экспорте.
 */
import { clamp } from './num.ts'

export type Side = 'peer' | 'me'

/** Имена файлов подарка, собранного из коллекции (без расширения). */
export interface NftArt {
  model: string
  symbol: string
}
/** NFT-подарок: всё, что стоит на карточке. Анимация и узор лежат файлами в папке режима, имена — nftFile(). */
export interface NftInfo {
  slug: string
  number: number
  title: string
  model: string
  backdrop: string
  symbol: string
  /** цвета фона: центр и край */
  inner: string
  outer: string
  /** цвет узора */
  pattern: string
  /** собран из коллекции, а не взят по ссылке */
  art?: NftArt
}
/** Из чего собирают подарок коллекции. id — имя у источника, name — как в Telegram. */
export interface NftKit {
  models: Array<{ id: string; name: string; crafted: boolean }>
  backdrops: Array<{ name: string; inner: string; outer: string; pattern: string }>
  symbols: Array<{ id: string; name: string }>
}
export interface NftPick {
  model: string
  backdrop: string
  symbol: string
  number: number
}

interface StepBase {
  id: string
  /** пауза перед шагом, секунды */
  pause: number
}
export type PhoneStep =
  | (StepBase & { kind: 'in'; text: string; reply: string | null; typing: number })
  | (StepBase & { kind: 'out'; text: string; reply: string | null })
  | (StepBase & { kind: 'gift'; gift: string })
  | (StepBase & { kind: 'nft'; link: string; nft: NftInfo | null })
  | (StepBase & { kind: 'stars'; amount: number; price: string })
  | (StepBase & { kind: 'premium'; months: PremiumMonths; price: string })
  | (StepBase & { kind: 'react'; to: string | null; emoji: string; from: Side })
  | (StepBase & { kind: 'keyboard'; open: boolean })
export type StepKind = PhoneStep['kind']
export type PremiumMonths = 3 | 6 | 12

/** Сообщение, которое уже было в чате к началу ролика. */
export interface PastMessage {
  id: string
  side: Side
  text: string
}

export interface PhonePerson {
  name: string
  /** имя файла в папке картинок режима; null — кружок с буквой, 'avalanx' — вшитая аватарка */
  avatar: string | null
}

export type PhoneNetwork = 'wifi' | '5G' | 'LTE'

/** Обои экрана блокировки из iOS 27: у Apple для него свои, более тёмные версии. */
export const LOCK_PAPERS = ['dark', 'light', 'blue', 'copper'] as const
export type LockPaper = (typeof LOCK_PAPERS)[number]

export interface PhoneScenario {
  v: 1
  id: string
  name: string
  updatedAt: number
  theme: 'light' | 'dark'
  peer: PhonePerson & { bot: boolean }
  me: PhonePerson
  /** непрочитанные в кнопке «назад»; пусто — числа нет */
  unread: string
  status: { time: string; battery: number; network: PhoneNetwork }
  start: 'chat' | 'lock'
  /** wallpaper — своя картинка вместо стандартных обоев paper; airpods — виджет подключённых наушников, charge — их заряд */
  lock: { date: string; wallpaper: string | null; paper: LockPaper; airpods: boolean; charge: number }
  /** скорость набора, букв в секунду */
  speed: number
  pinKeyboard: boolean
  touches: boolean
  sound: boolean
  past: PastMessage[]
  steps: PhoneStep[]
  /** сколько держать последний кадр */
  hold: number
}

export interface PhoneSummary {
  id: string
  name: string
  updatedAt: number
  duration: number
  steps: number
}

/** Кадр: экран айфона 15 (393×852 пункта, три пикселя на пункт). H.264 нужна чётная ширина, поэтому в файле 1178. */
export const PHONE = { w: 393, h: 852, scale: 3, outW: 1178, outH: 2556, fps: 60, keyboard: 336 } as const

/** Метка номера кадра при экспорте: сколько клеток и какой они высоты, пиксели. */
export const MARK = { bits: 16, cell: 8 } as const
/** Номер кадра (с единицы) по метке в крайнем правом столбце снимка BGRA шириной W. */
export function readMark(frame: Uint8Array, W: number): number {
  let n = 0
  for (let i = 0; i < MARK.bits; i++) if (frame[((i * MARK.cell + MARK.cell / 2) * W + W - 1) * 4 + 1] > 127) n |= 1 << i
  return n
}

// ---------- подарки ----------

export interface GiftDef {
  id: string
  name: string
  /** им подарок показан в списке выбора */
  emoji: string
  stars: number
  convert: number
}
const g = (id: string, name: string, emoji: string, stars: number, convert: number): GiftDef => ({ id, name, emoji, stars, convert })
export const GIFTS: GiftDef[] = [
  g('5170233102089322756', 'Мишка', '🧸', 15, 13),
  g('5170145012310081615', 'Сердце', '💝', 15, 13),
  g('5170250947678437525', 'Подарок', '🎁', 25, 21),
  g('5168103777563050263', 'Роза', '🌹', 25, 21),
  g('5170144170496491616', 'Торт', '🎂', 50, 43),
  g('5170314324215857265', 'Букет', '💐', 50, 43),
  g('5170564780938756245', 'Ракета', '🚀', 50, 43),
  g('6028601630662853006', 'Шампанское', '🍾', 50, 43),
  g('5168043875654172773', 'Кубок', '🏆', 100, 85),
  g('5170690322832818290', 'Кольцо', '💍', 100, 85),
  g('5170521118301225164', 'Бриллиант', '💎', 100, 85)
]
export const giftById = (id: string): GiftDef => GIFTS.find((x) => x.id === id) ?? GIFTS[0]

/** t.me/nft/PlushPepe-1 (с https и без, с хвостом) → имя и номер. */
export function parseNftLink(link: string): { slug: string; number: number } | null {
  const m = /(?:^|\/|slug=)([A-Za-z][A-Za-z0-9]{1,63})-(\d{1,9})(?:[/?#].*)?$/.exec(link.trim())
  return m ? { slug: m[1], number: Number(m[2]) } : null
}
export const nftKey = (n: { slug: string; number: number }): string => `${n.slug.toLowerCase()}-${n.number}`

export const nftSlug = (s: string): string => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
/** Файл анимации (json) или узора (img) в папке режима. */
export const nftFile = (n: Pick<NftInfo, 'slug' | 'number' | 'art'>, ext: 'json' | 'img'): string => `nft/${n.art ? (ext === 'json' ? n.art.model : n.art.symbol) : nftKey(n)}.${ext}`

/** Списки коллекции от источника → то, из чего выбирают; null — чего-то не хватает. */
export function parseNftKit(models: unknown, backdrops: unknown, symbols: unknown): NftKit | null {
  const rows = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec).filter((o) => nftSlug(str(o.name, 100)) !== '') : [])
  const hex = (v: unknown): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '')
  const abc = <T extends { name: string }>(l: T[]): T[] => l.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const kit: NftKit = {
    models: abc(rows(models).map((o) => ({ id: str(o.name, 100), name: str(o.telegramName, 100) || str(o.name, 100), crafted: o.crafted === true }))),
    backdrops: abc(rows(backdrops).map((o) => ({ name: str(o.name, 100), inner: hex(rec(o.hex).centerColor), outer: hex(rec(o.hex).edgeColor), pattern: hex(rec(o.hex).patternColor) })).filter((b) => b.inner && b.outer && b.pattern)),
    symbols: abc(rows(symbols).map((o) => ({ id: str(o.name, 100), name: str(o.name, 100) })))
  }
  return kit.models.length && kit.backdrops.length && kit.symbols.length ? kit : null
}
/** Случайный подарок коллекции; r — от 0 до 1. Модели из переплавки сами не выпадают, их выбирают руками. */
export function randomPick(kit: NftKit, r: () => number): NftPick {
  const one = <T,>(l: T[]): T => l[Math.min(l.length - 1, Math.floor(r() * l.length))]
  const plain = kit.models.filter((m) => !m.crafted)
  return { model: one(plain.length ? plain : kit.models).id, backdrop: one(kit.backdrops).name, symbol: one(kit.symbols).id, number: 1 + Math.floor(r() * 9999) }
}
/** Карточка собранного подарка. */
export function makeNft(gift: string, kit: NftKit, pick: NftPick, art: NftArt): NftInfo {
  const b = kit.backdrops.find((x) => x.name === pick.backdrop) ?? kit.backdrops[0]
  return {
    slug: gift.replace(/[^A-Za-z0-9]/g, ''), number: pick.number, title: gift.replace(/'/g, '’'),
    model: kit.models.find((x) => x.id === pick.model)?.name ?? pick.model, backdrop: b.name, symbol: pick.symbol,
    inner: b.inner, outer: b.outer, pattern: b.pattern, art
  }
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const unescapeHtml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e.toLowerCase()] ?? all)))

/** Страница t.me/nft/… → всё для карточки, картинка узора (data: или ссылка) и ссылка на анимацию модели. null — это не страница подарка. */
export function parseNftPage(html: string, ref: { slug: string; number: number }): { nft: NftInfo; pattern: string; anim: string | null } | null {
  const title = /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1]
  const grad = /<radialGradient id="giftGradient"[\s\S]*?<\/radialGradient>/.exec(html)?.[0] ?? ''
  const stops = [...grad.matchAll(/stop-color="(#[0-9a-f]{6})"/gi)].map((m) => m[1])
  const ink = /id="giftGradienPatternColor"[^>]*flood-color="(#[0-9a-f]{6})"/i.exec(html)?.[1]
  const image = /<image id="giftPattern"[^>]*?(?:xlink:)?href="([^"]+)"/.exec(html)?.[1]
  const row = (name: string): string => {
    const cell = new RegExp(`<th>${name}</th>\\s*<td>([\\s\\S]*?)</td>`).exec(html)?.[1] ?? ''
    return unescapeHtml(cell.replace(/<mark>[\s\S]*?<\/mark>/g, '').replace(/<[^>]+>/g, '')).trim()
  }
  const [model, backdrop, symbol] = ['Model', 'Backdrop', 'Symbol'].map(row)
  if (!title || stops.length < 2 || !ink || !image || !model || !backdrop || !symbol) return null
  const src = /<source\b[^>]*type="application\/x-tgsticker"[^>]*srcset="([^"]+)"/.exec(html)
  const url = src ? unescapeHtml(src[1]) : ''
  const anim = url.startsWith('https://') ? url : null
  return {
    nft: { ...ref, title: unescapeHtml(title).replace(/\s*#[\d\s,.]+$/, ''), model, backdrop, symbol, inner: stops[0], outer: stops[1], pattern: ink },
    anim,
    pattern: unescapeHtml(image)
  }
}

/** Анимация подарка с Fragment: оставить только сам подарок (без фона и узора, их рисует карточка) и в полный размер. */
export function nftModelOnly(anim: unknown): unknown {
  const a = anim as { layers?: Array<{ nm?: string; ks?: { s?: { a?: number; k?: unknown } } }> }
  const gift = a.layers?.find((l) => l.nm === 'Gift')
  if (!gift) return anim
  return { ...a, layers: [{ ...gift, ks: { ...gift.ks, s: { a: 0, k: [100, 100, 100] } } }] }
}

// ---------- слова ----------

const pl = (n: number, one: string, few: string, many: string): string => {
  const b = n % 100
  const d = n % 10
  return b > 10 && b < 20 ? many : d === 1 ? one : d > 1 && d < 5 ? few : many
}
export const starsText = (n: number, acc = false): string => `${n} ${pl(n, acc ? 'звезду' : 'звезда', 'звезды', 'звёзд')}`
export const premiumText = (m: PremiumMonths): string => (m === 12 ? '1 год' : `${m} ${pl(m, 'месяц', 'месяца', 'месяцев')}`)
/** Цена набора звёзд в Telegram: около двух центов за звезду. */
export const starsPrice = (n: number): string => `${Math.max(0.01, Math.ceil(n * 0.02) - 0.01).toFixed(2).replace('.', ',')} $`
export const premiumPrice = (m: PremiumMonths): string => ({ 3: '11,99 $', 6: '15,99 $', 12: '28,99 $' })[m]

/** Дата экрана блокировки: «Четверг, 24 декабря». */
export function lockDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const s = new Date(y, m - 1, d).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Время по часам экрана через sec секунд после начала. */
export function clockAt(base: string, sec: number): string {
  const [h, m] = base.split(':').map(Number)
  const all = (((h * 60 + m + Math.floor(sec / 60)) % 1440) + 1440) % 1440
  return `${String(Math.floor(all / 60)).padStart(2, '0')}:${String(all % 60).padStart(2, '0')}`
}

const seg = new Intl.Segmenter('ru', { granularity: 'grapheme' })
/** Буквы и эмодзи по одному: составной эмодзи (семья, флаг) — один знак. */
export const graphemes = (s: string): string[] => [...seg.segment(s)].map((x) => x.segment)
export const isEmoji = (s: string): boolean => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(s) && !/^[©®™]\uFE0E?$/.test(s)
export const emojiCode = (s: string): string => [...s].map((c) => c.codePointAt(0)!.toString(16)).join('-')

// ---------- клавиатура ----------

export type KbPage = 'ru' | 'en' | 'num'
export const KB_ROWS: Record<KbPage, string[]> = {
  ru: ['йцукенгшщзх', 'фывапролджэ', 'ячсмитьбю'],
  en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  num: ['1234567890', '-/:;()₽&@"', '.,?!\'']
}
/** Клавиша знака: буквы, пробел, «ret»; ё и ъ на айфоне спрятаны под е и ь. null — такой клавиши нет (эмодзи, редкий знак). */
export function keyOf(ch: string): { page: KbPage | null; key: string } | null {
  if (ch === ' ') return { page: null, key: ' ' }
  if (ch === '\n') return { page: null, key: 'ret' }
  const c = ch.toLowerCase()
  const key = c === 'ё' ? 'е' : c === 'ъ' ? 'ь' : c === '—' || c === '–' ? '-' : c === '«' || c === '»' ? '"' : c
  for (const page of ['ru', 'en', 'num'] as const) if ([...key].length === 1 && KB_ROWS[page].some((r) => r.includes(key))) return { page, key }
  return null
}

// ---------- раскладка по времени ----------

export interface Reaction {
  at: number
  emoji: string
  from: Side
}
export type ItemBody =
  | { type: 'date'; text: string }
  | { type: 'in'; text: string; reply: string | null; reacts: Reaction[] }
  | { type: 'out'; text: string; reply: string | null; reacts: Reaction[] }
  | { type: 'gift'; gift: GiftDef }
  | { type: 'nft'; nft: NftInfo }
  | { type: 'stars'; amount: number; price: string }
  | { type: 'premium'; months: PremiumMonths; price: string }
export type Item = ItemBody & {
  key: string
  /** когда появляется; отрицательное — уже был в чате */
  at: number
  /** с какого момента играет анимация подарка */
  play: number
  /** подпись времени и минуты от начала (для склейки соседних) */
  time: string
  minute: number
}
export type SoundName = 'key' | 'modifier' | 'sent' | 'incoming'
export type TouchPoint = { at: number } & ({ x: number; y: number } | { key: string })

export interface PhoneTimeline {
  duration: number
  items: Item[]
  typings: Array<[number, number]>
  keyboard: Array<[number, boolean]>
  presses: Array<{ at: number; key: string; ch: string }>
  pages: Array<[number, KbPage]>
  drafts: Array<[number, string]>
  /** панель ответа над полем: на какое сообщение; null — убрана */
  replies: Array<[number, string | null]>
  sounds: Array<[SoundName, number]>
  touches: TouchPoint[]
  lock: { notify: number; open: number; title: string; body: string } | null
  /** начало и конец каждого шага */
  spans: Record<string, [number, number]>
}

const rng = (seed: number) => (): number => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const arrives = (s: PhoneStep): boolean =>
  s.kind === 'in' ? s.text.trim() !== '' : s.kind === 'gift' || s.kind === 'stars' || s.kind === 'premium' || (s.kind === 'nft' && s.nft !== null)

/** Сообщения, на которые можно ответить или поставить реакцию к моменту шага index: прошлые и текстовые шаги выше. */
export function targetsBefore(sc: PhoneScenario, index: number): Array<{ id: string; side: Side; text: string }> {
  const out: Array<{ id: string; side: Side; text: string }> = sc.past.filter((m) => m.text.trim()).map((m) => ({ id: m.id, side: m.side, text: m.text }))
  for (const s of sc.steps.slice(0, index)) if ((s.kind === 'in' || s.kind === 'out') && s.text.trim()) out.push({ id: s.id, side: s.kind === 'in' ? 'peer' : 'me', text: s.text })
  return out
}

/** Этап без главного: сообщение без текста, NFT без ссылки, реакция ни на что. */
export function isBlank(sc: PhoneScenario, index: number): boolean {
  const s = sc.steps[index]
  if (s.kind === 'in' || s.kind === 'out') return !s.text.trim()
  if (s.kind === 'nft') return !s.link.trim() && !s.nft
  return s.kind === 'react' && !targetsBefore(sc, index).some((x) => x.id === s.to)
}
/** Сценарий без этапа id, если тот так и остался пустым; иначе тот же объект. */
export function dropBlank(sc: PhoneScenario, id: string): PhoneScenario {
  const i = sc.steps.findIndex((s) => s.id === id)
  if (i >= 0) return isBlank(sc, i) ? { ...sc, steps: sc.steps.filter((s) => s.id !== id) } : sc
  const m = sc.past.find((x) => x.id === id)
  return m && !m.text.trim() ? { ...sc, past: sc.past.filter((x) => x.id !== id) } : sc
}

/** Открытие свайпом, секунды от касания: палец отпустил, размытый чат начал наводиться, чат резкий. */
export const LOCK_SWIPE = { release: 0.17, focus: 0.75, sharp: 0.88 } as const

/** Сценарий → события на шкале времени. Шаг без данных (пустой текст, NFT без ссылки) в ролик не попадает. */
export function buildTimeline(sc: PhoneScenario): PhoneTimeline {
  const items: Item[] = []
  const tl: PhoneTimeline = { duration: 0, items, typings: [], keyboard: [], presses: [], pages: [], drafts: [], replies: [], sounds: [], touches: [], lock: null, spans: {} }
  const rand = rng(7)
  const { w: W, h: H, keyboard: KB } = PHONE
  let t = 0
  let open = sc.pinKeyboard
  let page: KbPage | null = null
  let letters: KbPage = 'ru'
  if (open) tl.keyboard.push([-10, true])

  const put = (key: string, at: number, play: number, body: ItemBody): void => {
    const minute = at < 0 ? -2 : Math.floor(at / 60)
    items.push({ ...body, key, at, play, minute, time: clockAt(sc.status.time, minute * 60) } as Item)
  }
  const texts = (id: string | null): string | null => (id && items.some((i) => i.key === id && (i.type === 'in' || i.type === 'out')) ? id : null)
  const bodyOf = (s: PhoneStep): ItemBody | null =>
    s.kind === 'in' ? { type: 'in', text: s.text.trim(), reply: texts(s.reply), reacts: [] }
    : s.kind === 'gift' ? { type: 'gift', gift: giftById(s.gift) }
    : s.kind === 'nft' && s.nft ? { type: 'nft', nft: s.nft }
    : s.kind === 'stars' ? { type: 'stars', amount: s.amount, price: s.price || starsPrice(s.amount) }
    : s.kind === 'premium' ? { type: 'premium', months: s.months, price: s.price || premiumPrice(s.months) }
    : null

  put('date', -10, 0, { type: 'date', text: 'Сегодня' })
  for (const m of sc.past) if (m.text.trim()) put(m.id, -10, 0, { type: m.side === 'me' ? 'out' : 'in', text: m.text.trim(), reply: null, reacts: [] })

  let steps = sc.steps
  if (sc.start === 'lock') {
    // уведомление — это первый шаг, если он приходит от собеседника: в открывшемся чате сообщение уже лежит
    const first = steps[0] && arrives(steps[0]) ? steps[0] : null
    const notify = 0.3 + (first ? first.pause : 0.7)
    const opened = notify + 2
    const last = sc.past.filter((m) => m.side === 'peer' && m.text.trim()).at(-1)
    const body = !first ? (last?.text.trim() ?? 'Сообщение')
      : first.kind === 'in' ? first.text.trim()
      : first.kind === 'gift' ? `отправил(а) Вам подарок стоимостью ⭐️${giftById(first.gift).stars}`
      : 'отправил(а) Вам подарок'
    tl.lock = { notify, open: opened, title: sc.peer.name, body }
    tl.sounds.push(['incoming', notify])
    t = opened + LOCK_SWIPE.sharp + 0.15
    if (first) {
      put(first.id, -1, opened + LOCK_SWIPE.sharp, bodyOf(first)!)
      items.at(-1)!.minute = 0
      items.at(-1)!.time = sc.status.time
      tl.spans[first.id] = [0, t]
      steps = steps.slice(1)
    }
  }

  const press = (key: string, ch: string): void => {
    tl.presses.push({ at: t, key, ch })
    tl.sounds.push([key.length === 1 && key !== ' ' ? 'key' : 'modifier', t])
  }
  const toPage = (next: KbPage): void => {
    if (page === next) return
    if (page !== null) {
      press(next === 'num' ? '123' : page === 'num' && next === letters ? '123' : 'globe', '')
      t += 0.17
    }
    page = next
    if (next !== 'num') letters = next
    tl.pages.push([t, next])
  }

  for (const s of steps) {
    const from = t
    t += s.pause
    if (s.kind === 'in' && s.text.trim()) {
      if (s.typing > 0) {
        tl.typings.push([t, t + s.typing])
        t += s.typing
      }
      put(s.id, t, t, bodyOf(s)!)
      tl.sounds.push(['incoming', t])
    } else if (s.kind === 'out' && s.text.trim()) {
      const reply = texts(s.reply)
      const chars = graphemes(s.text.trim())
      if (reply) {
        tl.replies.push([t + 0.15, reply])
        tl.touches.push({ at: t, key: reply })
      }
      const first = chars.map(keyOf).find((k) => k?.page)?.page
      if (first && page === null) {
        page = first
        if (first !== 'num') letters = first
        // раскладка встаёт до выезда клавиатуры; у закреплённой — с первого кадра
        tl.pages.push([-10, first])
      }
      if (!open) {
        if (!reply) tl.touches.push({ at: t, x: 250, y: H - 48 })
        tl.keyboard.push([t, true])
        open = true
        t += 0.85
      } else if (reply) t += 0.5
      let draft = ''
      for (const [i, c] of chars.entries()) {
        const k = keyOf(c)
        if (k?.page) toPage(k.page)
        press(k?.key ?? '', c)
        draft += c
        tl.drafts.push([t + 0.012, draft])
        // живой темп: внутри слова ровнее, перед новым словом заминка
        t += (1 / sc.speed) * (0.7 + rand() * 0.6) * (c === ' ' ? 1.35 : 1)
        // после пробела айфон сам возвращается с цифр к буквам
        if (c === ' ' && page === 'num' && chars[i + 1] && keyOf(chars[i + 1])?.page !== 'num') {
          page = letters
          tl.pages.push([t, letters])
        }
      }
      t += 0.45
      put(s.id, t, t, { type: 'out', text: s.text.trim(), reply, reacts: [] })
      tl.drafts.push([t, ''])
      if (reply) tl.replies.push([t, null])
      if (page === 'num') {
        page = letters
        tl.pages.push([t, letters])
      }
      tl.sounds.push(['sent', t])
      tl.touches.push({ at: t, x: W - 28, y: H - KB - 28 })
      t += 0.3
    } else if (s.kind === 'react') {
      const m = items.find((i) => i.key === texts(s.to))
      if (m && (m.type === 'in' || m.type === 'out') && s.emoji) {
        if (s.from === 'me') tl.touches.push({ at: t - 0.22, key: m.key }, { at: t, key: m.key })
        m.reacts = [...m.reacts.filter((r) => r.from !== s.from), { at: t, emoji: s.emoji, from: s.from }]
        t += 0.3
      } else t = from
    } else if (s.kind === 'keyboard') {
      // закреплённая клавиатура не закрывается, а повторное «открыть» ничего не меняет
      if (sc.pinKeyboard || s.open === open) t = from
      else {
        if (s.open) tl.touches.push({ at: t, x: 250, y: H - 48 })
        tl.keyboard.push([t, s.open])
        open = s.open
        t += 0.5
      }
    } else {
      const body = bodyOf(s)
      if (body && s.kind !== 'in' && s.kind !== 'out') {
        put(s.id, t, t, body)
        tl.sounds.push(['incoming', t])
        t += 0.4
      } else t = from
    }
    tl.spans[s.id] = [from, t]
  }
  tl.duration = Math.max(0.5, t + sc.hold)
  return tl
}

// ---------- создание и проверка ----------

export const newId = (): string => Math.random().toString(36).slice(2, 10)
const today = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Первый сценарий — переписка из утверждённой пробы. */
export function sampleScenario(): PhoneScenario {
  const ask = newId()
  const step = <K extends StepKind>(kind: K, pause: number, rest: Omit<Extract<PhoneStep, { kind: K }>, 'id' | 'pause' | 'kind'>, id = newId()): PhoneStep => ({ id, kind, pause, ...rest }) as unknown as PhoneStep
  return {
    v: 1, id: newId(), name: 'Подарок от Avalanx', updatedAt: 0, theme: 'light',
    peer: { name: 'Avalanx', avatar: 'avalanx', bot: true }, me: { name: 'Я', avatar: null }, unread: '53',
    status: { time: '20:14', battery: 78, network: 'wifi' }, start: 'chat', lock: { date: today(), wallpaper: null, paper: 'dark', airpods: false, charge: 78 },
    speed: 6.2, pinKeyboard: false, touches: false, sound: true,
    past: [{ id: newId(), side: 'peer', text: 'Привет! 👋 Это Avalanx.' }, { id: newId(), side: 'peer', text: 'Задание дня выполнено 🎉' }],
    steps: [
      step('in', 0.7, { text: 'Какой подарок хочешь? 🎁', reply: null, typing: 1.3 }),
      step('out', 0.8, { text: 'Хочу мишку', reply: null }, ask),
      step('keyboard', 0.4, { open: false }),
      step('react', 0.35, { to: ask, emoji: '❤️', from: 'peer' }),
      step('in', 0.5, { text: 'Лови! 🧸', reply: ask, typing: 1 }),
      step('gift', 0.8, { gift: GIFTS[0].id })
    ],
    hold: 3.4
  }
}

/** Новый сценарий берёт собеседника и настройки из прошлого, а переписку — с чистого листа. */
export function nextScenario(prev: PhoneScenario | null, name: string): PhoneScenario {
  const base = prev ?? sampleScenario()
  return { ...base, id: newId(), name, updatedAt: 0, lock: { ...base.lock, date: today() }, past: [], steps: [] }
}

/** Копия с новыми id: ссылки ответов и реакций едут вместе с сообщениями. */
export function copyScenario(sc: PhoneScenario, name: string): PhoneScenario {
  const map = new Map([...sc.past, ...sc.steps].map((x) => [x.id, newId()]))
  const to = (id: string | null): string | null => (id ? (map.get(id) ?? null) : null)
  return {
    ...sc, id: newId(), name, updatedAt: 0,
    past: sc.past.map((m) => ({ ...m, id: map.get(m.id)! })),
    steps: sc.steps.map((s) => ({ ...s, id: map.get(s.id)!, ...(s.kind === 'in' || s.kind === 'out' ? { reply: to(s.reply) } : s.kind === 'react' ? { to: to(s.to) } : {}) }) as PhoneStep)
  }
}

/** Новый шаг после шагов before: пауза подбирается по предыдущему (подарку дают доиграть). */
export function newStep(kind: StepKind, before: PhoneStep[]): PhoneStep {
  const prev = before.at(-1)
  const pause = prev && (prev.kind === 'gift' || prev.kind === 'nft' || prev.kind === 'stars' || prev.kind === 'premium') ? 3 : 0.8
  const b = { id: newId(), pause }
  switch (kind) {
    case 'in': return { ...b, kind, text: '', reply: null, typing: 1 }
    case 'out': return { ...b, kind, text: '', reply: null }
    case 'gift': return { ...b, kind, gift: GIFTS[0].id }
    case 'nft': return { ...b, kind, link: '', nft: null }
    case 'stars': return { ...b, kind, amount: 100, price: '' }
    case 'premium': return { ...b, kind, months: 3, price: '' }
    case 'react': {
      const last = before.filter((s) => s.kind === 'in' || s.kind === 'out').at(-1)
      return { ...b, kind, to: last?.id ?? null, emoji: '❤️', from: last?.kind === 'in' ? 'me' : 'peer' }
    }
    case 'keyboard': return { ...b, kind, open: true }
  }
}

type Rec = Record<string, unknown>
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {})
const str = (v: unknown, max: number, def = ''): string => (typeof v === 'string' ? v.slice(0, max) : def)
const num = (v: unknown, lo: number, hi: number, def: number): number => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : def)
const one = <T,>(v: unknown, all: readonly T[], def: T): T => (all.includes(v as T) ? (v as T) : def)
const ident = (v: unknown): string | null => (typeof v === 'string' && /^[a-z0-9-]{1,40}$/i.test(v) ? v : null)
/** Имя картинки в папке режима: только имя файла, без путей. */
export const isImageName = (v: unknown): v is string => typeof v === 'string' && (v === 'avalanx' || /^[a-z0-9]{1,40}\.(png|jpg)$/.test(v))
const image = (v: unknown): string | null => (isImageName(v) ? v : null)
const color = (v: unknown): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#666666')

function sanitizeNft(v: unknown): NftInfo | null {
  const o = rec(v)
  const ref = parseNftLink(`${str(o.slug, 64)}-${typeof o.number === 'number' ? o.number : ''}`)
  if (!ref) return null
  const a = rec(o.art)
  const art = [a.model, a.symbol].every((x) => typeof x === 'string' && /^[a-z0-9-]{1,220}$/.test(x)) ? { art: { model: a.model as string, symbol: a.symbol as string } } : {}
  return { ...ref, ...art, title: str(o.title, 100), model: str(o.model, 100), backdrop: str(o.backdrop, 100), symbol: str(o.symbol, 100), inner: color(o.inner), outer: color(o.outer), pattern: color(o.pattern) }
}

function sanitizeStep(v: unknown): PhoneStep | null {
  const o = rec(v)
  const id = ident(o.id)
  if (!id) return null
  const b = { id, pause: num(o.pause, 0, 60, 0.8) }
  switch (o.kind) {
    case 'in': return { ...b, kind: 'in', text: str(o.text, 2000), reply: ident(o.reply), typing: num(o.typing, 0, 30, 1) }
    case 'out': return { ...b, kind: 'out', text: str(o.text, 2000), reply: ident(o.reply) }
    case 'gift': return { ...b, kind: 'gift', gift: giftById(str(o.gift, 40)).id }
    case 'nft': return { ...b, kind: 'nft', link: str(o.link, 300), nft: sanitizeNft(o.nft) }
    case 'stars': return { ...b, kind: 'stars', amount: Math.round(num(o.amount, 1, 1_000_000, 100)), price: str(o.price, 20) }
    case 'premium': return { ...b, kind: 'premium', months: one(o.months, [3, 6, 12] as const, 3), price: str(o.price, 20) }
    case 'react': return { ...b, kind: 'react', to: ident(o.to), emoji: str(o.emoji, 32), from: one(o.from, ['peer', 'me'] as const, 'peer') }
    case 'keyboard': return { ...b, kind: 'keyboard', open: o.open === true }
    default: return null
  }
}

/** Сценарий из файла или из окна: всё лишнее и битое отброшено. null — это не сценарий. */
export function sanitizeScenario(v: unknown): PhoneScenario | null {
  const o = rec(v)
  const id = ident(o.id)
  if (o.v !== 1 || !id || !Array.isArray(o.steps)) return null
  const peer = rec(o.peer)
  const me = rec(o.me)
  const st = rec(o.status)
  const lock = rec(o.lock)
  return {
    v: 1, id, name: str(o.name, 120).trim() || 'Без названия', updatedAt: num(o.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    theme: one(o.theme, ['light', 'dark'] as const, 'light'),
    peer: { name: str(peer.name, 60), avatar: image(peer.avatar), bot: peer.bot !== false },
    me: { name: str(me.name, 60), avatar: image(me.avatar) },
    unread: str(o.unread, 6),
    status: { time: /^([01]\d|2[0-3]):[0-5]\d$/.test(str(st.time, 5)) ? str(st.time, 5) : '20:14', battery: Math.round(num(st.battery, 1, 100, 78)), network: one(st.network, ['wifi', '5G', 'LTE'] as const, 'wifi') },
    start: one(o.start, ['chat', 'lock'] as const, 'chat'),
    lock: { date: /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(str(lock.date, 10)) ? str(lock.date, 10) : today(), wallpaper: image(lock.wallpaper), paper: one(lock.paper, LOCK_PAPERS, 'dark'), airpods: lock.airpods === true, charge: Math.round(num(lock.charge, 1, 100, 78)) },
    speed: num(o.speed, 2, 20, 6.2), pinKeyboard: o.pinKeyboard === true, touches: o.touches === true, sound: o.sound !== false,
    past: (Array.isArray(o.past) ? o.past : []).slice(0, 100).flatMap((m) => {
      const x = rec(m)
      const mid = ident(x.id)
      return mid ? [{ id: mid, side: one(x.side, ['peer', 'me'] as const, 'peer'), text: str(x.text, 2000) }] : []
    }),
    steps: o.steps.slice(0, 300).flatMap((s) => sanitizeStep(s) ?? []),
    hold: num(o.hold, 0, 60, 3)
  }
}

export const summarize = (sc: PhoneScenario): PhoneSummary => ({ id: sc.id, name: sc.name, updatedAt: sc.updatedAt, duration: buildTimeline(sc).duration, steps: sc.steps.length })

/** Громкость звуков, подобрана в утверждённой пробе. */
export const SOUND_GAIN: Record<SoundName, number> = { key: 0.5, modifier: 0.5, sent: 3.2, incoming: 0.32 }
/** Щелчки клавиш чуть разные, иначе очередь звучит как пулемёт. */
export const soundLevel = (name: SoundName, i: number): number => SOUND_GAIN[name] * (name === 'key' || name === 'modifier' ? 0.88 + ((i * 37) % 24) / 100 : 1)
