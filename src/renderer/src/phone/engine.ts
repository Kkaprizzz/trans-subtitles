/**
 * Экран айфона с Telegram: render(t) рисует кадр по времени и ничего не помнит между кадрами, поэтому окно и экспорт
 * показывают одно и то же. Размеры — из записи экрана (iOS 27) и исходников Telegram iOS; единицы — пункты, экран 393×852.
 */
import lottie, { type AnimationItem } from 'lottie-web/build/player/lottie_light'
import { clamp } from '../../../shared/num'
import { buildTimeline, clockAt, emojiCode, graphemes, isEmoji, KB_ROWS, lockDate, nftFile, PHONE, premiumText, starsText, type Item, type KbPage, type NftInfo, type PhonePerson, type PhoneScenario, type PhoneTimeline, type Side } from '../../../shared/phone'
import avalanx from './avalanx.png'
import { keyboard, lerp, prog, rng, sendX, sendY, system, zoom, type Curve } from './curves'
import { APP_BADGE, ICON, RIBBON_MASK, SEND } from './icons'
import css from './phone.css?inline'
import { hsb, mul, rgb, themes } from './theme'

const { w: W, h: H, keyboard: KB } = PHONE
const GW = 180
const GH = 390
/** Все файлы режима (шрифты, эмодзи, подарки, картинки) отдаёт главный процесс по своей схеме. */
export const FILES = 'phone://local/'
/** Знаки клавиш из шрифта SF Pro. */
const SYM = { shift: '\u{10019D}', shiftFill: '\u{10019E}', del: '\u{10019B}', globe: '\u{1001AA}', mic: '\u{1002B0}', ret: '\u{100147}', wifi: '\u{100647}', smile: '\u{10064C}' }
const WORDS = 'я не это ну да привет как спасибо хочу хочется хочешь мишку мишка мишки можно мне меня нет вот все всё так что подарок подарки звёзды звезда давай ещё круто the you and what thanks hello yes good'.split(' ')

export interface Phone {
  render(t: number): void
  /** всё, что сейчас на экране, одной строкой: совпала — кадры одинаковые */
  state(): string
  timeline: PhoneTimeline
  /** картинки и анимации, которых не хватило: экспорт с ними не начинаем */
  missing: string[]
  destroy(): void
}

const el = (cls: string, parent: Element | null, style?: Record<string, string> | null, html?: string): HTMLElement => {
  const e = document.createElement('div')
  if (cls) e.className = cls
  if (style) Object.assign(e.style, style)
  if (html != null) e.innerHTML = html
  parent?.append(e)
  return e
}
const px = (v: number): string => `${v}px`
const place = (e: HTMLElement, x: number, y: number, w?: number, h?: number): void => {
  Object.assign(e.style, { left: px(x), top: px(y), ...(w != null && { width: px(w) }), ...(h != null && { height: px(h) }) })
}
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const emojiImg = (g: string, style = ''): string => `<img class="em" src="${FILES}emoji/${emojiCode(g)}.png" data-name="${esc(g)}"${style ? ` style="${style}"` : ''}>`
/** Текст с эмодзи Apple: картинками, чтобы вид не зависел от системы. */
const rich = (s: string): string => graphemes(s).map((g) => (isEmoji(g) ? emojiImg(g) : esc(g))).join('')

// ---------- общее на все экраны: шрифты, подарки, завитки фона ----------

const FACES: Array<[string, string, string]> = [
  ['SFT', '400', 'SF-Pro-Text-Regular.otf'], ['SFT', '500', 'SF-Pro-Text-Medium.otf'], ['SFT', '600', 'SF-Pro-Text-Semibold.otf'], ['SFT', '700', 'SF-Pro-Text-Bold.otf'],
  ['SFD', '400', 'SF-Pro-Display-Regular.otf'], ['SFD', '500', 'SF-Pro-Display-Medium.otf'], ['SFS', '100 900', 'SF-Pro.ttf']
]
let fonts: Promise<void> | null = null
/** Шрифты подключаются к документу один раз: @font-face внутри shadow root не работает. */
function loadFonts(): Promise<void> {
  fonts ??= Promise.all(FACES.map(async ([family, weight, file]) => {
    const f = new FontFace(family, `url(${FILES}kit/fonts/${file})`, { weight })
    document.fonts.add(await f.load())
  })).then(() => undefined, (e: unknown) => {
    fonts = null
    throw new Error(`Не загрузились шрифты Apple: ${String(e)}`)
  })
  return fonts
}
interface Anim { op: number; ip: number; fr: number }
const anims = new Map<string, Promise<Anim | null>>()
/** Анимация подарка по имени файла; не скачалась — null, в следующий раз попробуем снова. */
export function loadAnim(path: string): Promise<Anim | null> {
  let p = anims.get(path)
  if (!p) {
    p = fetch(FILES + path).then((r) => (r.ok ? (r.json() as Promise<Anim>) : null), () => null)
    anims.set(path, p)
    void p.then((a) => a || anims.delete(path))
  }
  return p
}
/** Файл анимации: у звёзд и Premium коробка зависит от количества и срока. */
export const starsArt = (amount: number): string => `gifts/Gift${amount <= 1000 ? 3 : amount < 2500 ? 6 : 12}.json`
export const premiumArt = (months: number): string => `gifts/Gift${months}.json`
export const giftArt = (id: string): string => `gifts/${id}.json`
export const nftArt = (n: NftInfo): string => nftFile(n, 'json')
let swirl: Float32Array | null = null
function getSwirl(): Float32Array {
  if (swirl) return swirl
  swirl = new Float32Array(GW * GH * 2)
  let i = 0
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const cx = x / GW - 0.5
    const cy = y / GH - 0.5
    const f = 0.35 * Math.hypot(cx, cy)
    const th = f * f * 6.4
    const s = Math.sin(th)
    const c = Math.cos(th)
    swirl[i++] = clamp(0.5 + cx * c - cy * s, 0, 1)
    swirl[i++] = clamp(0.5 + cx * s + cy * c, 0, 1)
  }
  return swirl
}

// ---------- аватарки ----------

const LETTER = [['#ff885e', '#ff516a'], ['#ffcd6a', '#ffa85c'], ['#82b1ff', '#665fff'], ['#a0de7e', '#54cb68'], ['#53edd6', '#28c9b7'], ['#72d5fd', '#2a9ef1'], ['#e0a2f3', '#d669ed']]
export const imageUrl = (name: string): string => (name === 'avalanx' ? avalanx : `${FILES}images/${name}`)
/** Кружок человека: своя картинка или буква на цветном фоне, как в Telegram. */
function avatar(p: PhonePerson, size: number, parent: Element, style: Record<string, string>): HTMLElement {
  const box = { width: px(size), height: px(size), borderRadius: '50%', ...style }
  if (p.avatar) return el('', parent, { ...box, background: `url("${imageUrl(p.avatar)}") center/cover` })
  const c = LETTER[[...p.name].reduce((a, ch) => a + ch.codePointAt(0)!, 0) % 7]
  return el('letter', parent, { ...box, background: `linear-gradient(${c[0]},${c[1]})`, fontSize: px(size * 0.45) }, esc((graphemes(p.name.trim())[0] ?? '').toUpperCase()))
}

// ---------- экран ----------

interface Lot { a: AnimationItem; frames: number; fps: number }
type Dot = { e: HTMLElement; x: number; y: number; s: number; p: number; v: number }
interface Pill { e: HTMLElement; emoji: HTMLElement; ats: number[]; faces: HTMLElement[] }
interface View {
  it: Item
  el: HTMLElement
  gap: number
  /** высота без реакций и с ними; ширина пузыря */
  h: number
  h1: number
  w0: number
  w1: number
  bub?: HTMLElement
  bg?: HTMLElement | null
  tail?: SVGPathElement | null
  meta?: HTMLElement
  sp?: HTMLElement | null
  pills: Pill[]
  lot?: Lot | null
  dots?: Dot[]
}
interface Draft { at: number; text: string; html: string; x: number; y: number; h: number }

/** Собирает экран в host (393×852). Элемент должен быть в документе: размеры текста меряет браузер. */
export async function createPhone(host: HTMLElement, sc: PhoneScenario, opts: { island?: boolean } = {}): Promise<Phone> {
  await loadFonts()
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
  shadow.innerHTML = ''
  const sheet = document.createElement('style')
  sheet.textContent = css
  shadow.append(sheet)
  const root = document.createElement('div')
  root.id = 'screen'
  shadow.append(root)

  const T = themes[sc.theme]
  const vars: Record<string, string | number> = { text: T.text, glass: T.glass, 'edge-in': T.edgeIn, 'edge-out': T.edgeOut, 'glass-glow': T.glassGlow, 'glass-shadow': T.glassShadow, kb: T.kb, 'kb-edge': T.kbEdge, key: T.key, 'key-text': T.keyText, pop: T.pop, 'pop-shadow': T.popShadow, hint: T.hint, 'service-text': T.serviceText, status: T.status }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(`--${k}`, String(v))
  await Promise.all(['400 17px SFT', '500 17px SFT', '600 17px SFT', '700 17px SFT', '400 23px SFD', '500 23px SFD', '400 20px SFS'].map((f) => document.fonts.load(f, 'Йa1')))

  const tl = buildTimeline(sc)
  const missing: string[] = []
  const app = el('app', root)

  // ---------- обои ----------
  const wall = el('wall', app)
  const cv = document.createElement('canvas')
  cv.width = GW
  cv.height = GH
  wall.append(cv, document.createElement('i'))
  const g2 = cv.getContext('2d')!
  const img = g2.createImageData(GW, GH)
  const POS = [[0.8, 0.1], [0.6, 0.2], [0.35, 0.25], [0.25, 0.6], [0.2, 0.9], [0.4, 0.8], [0.65, 0.75], [0.75, 0.4]]
  const sw = getSwirl()
  let wallKey: number | null = null
  const drawWall = (phase: number): void => {
    if (wallKey === phase) return
    wallKey = phase
    const pts = T.wall.map((_, i) => {
      const n = Math.floor(phase)
      const a = POS[(i * 2 + n) % 8]
      const b = POS[(i * 2 + n + 1) % 8]
      return [lerp(a[0], b[0], phase - n), 1 - lerp(a[1], b[1], phase - n)]
    })
    for (let p = 0; p < GW * GH; p++) {
      let sum = 1e-5
      let r = 0
      let g = 0
      let b = 0
      for (let i = 0; i < 4; i++) {
        let d = Math.max(0, 0.92 - Math.hypot(sw[p * 2] - pts[i][0], sw[p * 2 + 1] - pts[i][1]))
        d = d * d * d
        const c = T.wall[i]
        sum += d
        r += d * (c >> 16)
        g += d * ((c >> 8) & 255)
        b += d * (c & 255)
      }
      img.data[p * 4] = r / sum
      img.data[p * 4 + 1] = g / sum
      img.data[p * 4 + 2] = b / sum
      img.data[p * 4 + 3] = 255
    }
    g2.putImageData(img, 0, 0)
  }

  // ---------- сообщения ----------
  const list = el('list', app)
  const maxBub = W - 36 - 12
  const checks = `<svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="${T.check}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M1 6.1 3.7 8.9 9.9 1.6M6.9 8.2l.7.7 6.3-7.3"/></svg>`
  const tailSvg = (out: boolean, fill: string): string => `<svg class="tail" style="${out ? 'right:-6px' : 'left:-6px;transform:scaleX(-1)'}" viewBox="0 0 17 21"><path fill="${fill}" d="M0 21V4h11v5.2c0 4.4 2 8.2 5.4 10.6.7.5.4 1.2-.4 1.2-3.300 0-6.200-1-8.300-2.800C5.800 20 3 21 0 21Z"/></svg>`
  const measure = document.createElement('canvas').getContext('2d')!
  const lots: AnimationItem[] = []
  const loadLottie = async (box: HTMLElement, path: string, name: string): Promise<Lot | null> => {
    const data = await loadAnim(path)
    if (!data) {
      missing.push(name)
      return null
    }
    // lottie правит данные на месте, а подарок может стоять в чате дважды
    const a = lottie.loadAnimation({ container: box, renderer: 'svg', loop: false, autoplay: false, animationData: structuredClone(data) })
    box.querySelectorAll<HTMLElement>('*').forEach((n) => (n.style.position = 'static'))
    lots.push(a)
    return { a, frames: data.op - data.ip, fps: data.fr }
  }
  /** Служебная подпись: строки по центру, у каждой своя подложка. */
  const service = (box: Element, html: string, max = 300): number => {
    const p = el('fl', root, { visibility: 'hidden', position: 'absolute' }, html)
    const words: Array<[string, boolean]> = []
    const walk = (n: Node, b: boolean): void => {
      for (const c of n.childNodes) {
        if (c.nodeType === 3) (c as Text).data.split(/(?<= )/).forEach((w) => words.push([w, b]))
        else if ((c as Element).tagName === 'IMG') words.push([(c as Element).outerHTML, b])
        else walk(c, true)
      }
    }
    walk(p, false)
    p.remove()
    const lines: Array<Array<[string, boolean, number]>> = [[]]
    let w = 0
    for (const [s, b] of words) {
      const pic = s.startsWith('<img')
      measure.font = `${b ? 600 : 400} 13px SFT`
      const x = pic ? 16.4 : measure.measureText(s).width
      if (w > 0 && w + (pic ? x : measure.measureText(s.trimEnd()).width) > max) {
        lines.push([])
        w = 0
      }
      lines.at(-1)!.push([s, b, x])
      w += x
    }
    const s = el('svc', box, { top: '0', height: px(lines.length * 18 + 4) })
    const alpha = T.service.match(/rgba\((.*),([\d.]+)\)$/)
    const bg = el('bg', s, { opacity: alpha ? alpha[2] : '1' })
    lines.forEach((l, i) => {
      const lw = l.reduce((a, x) => a + x[2], 0)
      place(el('', bg, { background: `rgb(${alpha ? alpha[1] : '0,0,0'})`, borderRadius: '11px' }), (W - lw) / 2 - 7, i * 18, lw + 14, 22)
    })
    const text = (x: [string, boolean, number]): string => (x[0].startsWith('<img') ? x[0] : x[1] ? `<b style="font-weight:600">${esc(x[0])}</b>` : esc(x[0]))
    el('lines', s, null, lines.map((l) => `<div style="height:18px">${l.map(text).join('')}</div>`).join(''))
    return lines.length * 18 + 4
  }

  const scale = root.getBoundingClientRect().width / W || 1
  const personOf = (s: Side): PhonePerson => (s === 'peer' ? sc.peer : sc.me)
  const items = tl.items
  const views: View[] = []
  const bubble = (v: View, m: Extract<Item, { type: 'in' | 'out' }>, joinPrev: boolean, joinNext: boolean): void => {
    const out = m.type === 'out'
    const fill = out ? T.outFill : [T.inFill, T.inFill]
    const graded = out && fill[0] !== fill[1]
    const bub = el('bub', v.el, { maxWidth: px(maxBub), width: 'max-content', color: out ? T.outText : T.text, [out ? 'right' : 'left']: '10px' })
    const bg = el('', bub, { inset: '0', background: graded ? `linear-gradient(${fill[0]},${fill[1]}) 0 0/100% ${H}px` : fill[0], borderRadius: out ? `16px ${joinPrev ? 8 : 16}px 16px 16px` : `${joinPrev ? 8 : 16}px 16px 16px ${joinNext ? 8 : 16}px`, boxShadow: `0 .5px .5px ${T.inStroke}` })
    v.bub = bub
    v.bg = graded ? bg : null
    if (!joinNext) v.tail = el('', bub, { inset: '0' }, tailSvg(out, fill[1])).querySelector('path')
    const body = el('body', bub)
    const target = m.reply ? items.find((x) => x.key === m.reply) : null
    if (target && (target.type === 'in' || target.type === 'out')) {
      const c = out && sc.theme === 'light' ? '#00a700' : out ? '#fff' : T.accent
      el('reply', body, { background: `color-mix(in srgb, ${c} 12%, transparent)` }, `<i style="background:${c}"></i><div style="color:${c};font-weight:600">${rich(personOf(target.type === 'out' ? 'me' : 'peer').name)}</div><div>${rich(target.text.replace(/\s+/g, ' '))}</div>`)
    }
    el('txt', body, null, `${rich(m.text)}<span class="sp" style="width:${(out ? 56 : 38) - 4}px"></span>`)
    v.meta = el('meta', body, { color: out ? T.outSec : T.inSec }, `<span>${m.time}</span>${out ? checks : ''}`)
    v.h = v.h1 = bub.offsetHeight
    v.w0 = v.w1 = Math.ceil(bub.getBoundingClientRect().width / scale) + 1
    if (m.reacts.length === 0) return
    const row = el('reacts', body)
    for (const r of m.reacts) {
      let pill = v.pills.find((p) => p.e.dataset['emoji'] === r.emoji)
      if (!pill) {
        const mine = m.reacts.some((x) => x.emoji === r.emoji && x.from === 'me')
        const active = out ? (sc.theme === 'light' ? '#3fc33b' : '#fff') : T.accent
        const e = el('react', row, { background: mine ? active : out ? T.reactBg : sc.theme === 'light' ? 'rgba(0,136,255,.12)' : T.reactBg })
        e.dataset['emoji'] = r.emoji
        const big = el('', e, { left: '11px', top: '5px', width: '20px', height: '20px' }, isEmoji(r.emoji) ? emojiImg(r.emoji, 'width:20px;height:20px;margin:0') : '')
        pill = { e, emoji: big, ats: [], faces: [] }
        v.pills.push(pill)
      }
      pill.ats.push(r.at)
      pill.faces.push(avatar(personOf(r.from), 24, pill.e, { left: px(35 + (pill.faces.length ? 14 : 0)), top: '3px', ...(pill.faces.length ? { maskImage: 'radial-gradient(circle at -2px 12px, transparent 13.5px, #000 14px)' } : {}) }))
    }
    const total = v.pills.reduce((a, p) => a + 68 + (p.faces.length - 1) * 14 + 6, -6)
    v.w1 = Math.min(maxBub, Math.max(v.w0, total + (out ? 56 : 38) + 22))
    // время уезжает в строку реакций, место под него в тексте больше не нужно
    v.sp = body.querySelector<HTMLElement>('.sp')
    bub.style.width = px(v.w1)
    v.sp!.style.display = 'none'
    v.h1 = bub.offsetHeight
    v.sp!.style.display = ''
    bub.style.width = ''
    row.style.display = 'none'
  }
  /** Карточка подарка: подпись сверху, анимация, название, текст, кнопка; у NFT — цветной фон с узором и таблица. */
  const card = async (v: View, m: Exclude<Item, { type: 'in' | 'out' | 'date' }>, index: number): Promise<void> => {
    const uniq = m.type === 'nft' ? m.nft : null
    const who = `<b>${rich(sc.peer.name)}</b>`
    const cost = m.type === 'gift' ? starsText(m.gift.stars) : m.type === 'stars' || m.type === 'premium' ? esc(m.price) : ''
    const lh = service(v.el, uniq ? `${who} передал(а) Вам уникальный коллекционный подарок` : `${who} отправил(а) Вам подарок стоимостью ${cost}`, 280)
    const w = 224
    const box = el('card', v.el, { left: px((W - w) / 2), top: px(lh + 9), width: px(w) })
    const from = `Подарок от ${rich(sc.peer.name)}`
    const [title, sub, action] =
      m.type === 'nft' ? [from, `<b style="font-weight:600">${esc(m.nft.title)} #${m.nft.number}</b>`, 'Посмотреть']
      : m.type === 'gift' ? [from, `Добавьте его в свой профиль или обменяйте на ${starsText(m.gift.convert, true).replace(' ', '\u00a0')}.`, 'Посмотреть']
      : m.type === 'stars' ? [starsText(m.amount), 'Используйте звёзды, чтобы открывать контент и получать услуги в Telegram.', 'Подробнее']
      : [`Premium на ${premiumText(m.months)}`, 'Подписка на эксклюзивные функции Telegram.', 'Подробнее']
    el('', box, { inset: '0', borderRadius: '24px', background: T.service, backdropFilter: 'blur(16px)' })
    const headStyle = { top: '151px', fontSize: '15px', fontWeight: '600', lineHeight: '18px', padding: '0 18px' }
    const probe = el('c', box, headStyle, title)
    const titleH = probe.offsetHeight
    probe.remove()
    if (uniq) {
      const ph = titleH + 151 + 17 + 80 + 34 + 21 - 8
      const cover = el('', box, { inset: '4px', borderRadius: '20px', overflow: 'hidden', background: `radial-gradient(ellipse ${ph / 2}px ${ph - 104}px at 50% 104px, ${uniq.inner}, ${uniq.outer})` })
      const url = FILES + nftFile(uniq, 'img')
      if (!(await imageOk(url))) missing.push(`узор ${uniq.title}`)
      const r = rng(123)
      const ink = parseInt(uniq.pattern.slice(1), 16)
      for (let row = 0; row < 5; row++) for (let k = 0; k < 6; k++) {
        const a = -Math.PI / 2 + (k + (row % 2) / 2) * (Math.PI / 3)
        const d = 72 + row * 28
        const s = Math.floor(26 * (0.7 + r() * 0.3))
        const ix = Math.cos(a) * d
        const iy = Math.sin(a) * d
        const fade = 0.6 * clamp(1 - Math.hypot(ix / 190, iy / (ph / 2)), 0, 1) * 0.8
        if (fade > 0.01) el('', cover, { left: px(108 + ix - s / 2), top: px(104 + iy - s / 2), width: px(s), height: px(s), background: `rgba(${ink >> 16},${(ink >> 8) & 255},${ink & 255},${fade})`, webkitMask: `url("${url}") center/contain no-repeat` })
      }
    }
    // звёзды и Premium — крупная коробка из Telegram, она заходит за верхний край карточки
    const size = m.type === 'stars' || m.type === 'premium' ? 160 : 120
    const an = el('fl', box, { position: 'absolute', left: px((w - size) / 2), top: px(size === 160 ? -16 : 16), width: px(size), height: px(size) })
    const [path, name] =
      m.type === 'nft' ? [nftArt(m.nft), m.nft.title]
      : m.type === 'gift' ? [giftArt(m.gift.id), m.gift.name]
      : m.type === 'stars' ? [starsArt(m.amount), 'звёзды']
      : [premiumArt(m.months), 'Premium']
    v.lot = await loadLottie(an, path, name)
    el('c', box, headStyle, title)
    const s = el('c', box, { top: px(151 + titleH), fontSize: '13px', lineHeight: '17px', padding: '0 18px' }, sub)
    let y = 151 + titleH + s.offsetHeight
    if (uniq) {
      const rows = [['Модель', uniq.model], ['Фон', uniq.backdrop], ['Значок', uniq.symbol]]
      const wide = (t: string, f: string): number => {
        measure.font = `${f} 13px SFT`
        return measure.measureText(t).width
      }
      const mid = rows.reduce((a, [k, x]) => a + ((w - wide(k, '400') - wide(x, '600') - 6) / 2 + wide(k, '400') + 3) / 3, 0)
      rows.forEach(([k, x], j) => {
        el('', box, { right: px(w - mid + 3), top: px(y + 10 + j * 22), fontSize: '13px', lineHeight: '16px', color: `color-mix(in srgb, #fff 45%, ${uniq.inner})`, whiteSpace: 'nowrap' }, k)
        el('', box, { left: px(mid + 3), top: px(y + 10 + j * 22), fontSize: '13px', lineHeight: '16px', fontWeight: '600', whiteSpace: 'nowrap' }, esc(x))
      })
      const oc = hsb(parseInt(uniq.outer.slice(1), 16))
      el('', box, { right: '2px', top: '2px', width: '58px', height: '58px', background: `linear-gradient(135deg,rgb(${rgb(mul(oc, 0.97, 1.45, 0.89))}),rgb(${rgb(mul(oc, 1.01, 1.22, 1.04))}))`, webkitMask: `${RIBBON_MASK} center/contain no-repeat` })
      el('', box, { right: '-9px', top: '18px', width: '66px', textAlign: 'center', fontSize: '11px', lineHeight: '14px', fontWeight: '600', transform: 'rotate(45deg)' }, 'подарок')
      y += 80
    } else y += 10
    const btn = el('btn', box, { top: px(y), background: uniq ? 'rgba(0,0,0,.18)' : T.cardOverlay }, `<span style="position:static">${action}</span>`)
    const r = rng(index * 31 + 5)
    v.dots = Array.from({ length: 16 }, () => {
      const e = document.createElement('i')
      btn.append(e)
      return { e, x: r(), y: r(), s: 0.8 + r() * 1.2, p: r(), v: 0.3 + r() * 0.35 }
    })
    const full = y + 34 + (uniq ? 21 : 20)
    box.style.height = px(full)
    v.h = v.h1 = lh + 9 + full
  }
  for (const [i, m] of items.entries()) {
    const v: View = { it: m, el: el('msg', list), gap: 0, h: 0, h1: 0, w0: 0, w1: 0, pills: [] }
    views.push(v)
    // соседние сообщения одного человека Telegram склеивает, если между ними меньше десяти минут
    const joined = (a?: Item, b?: Item): boolean => !!a && !!b && a.type === b.type && (a.type === 'in' || a.type === 'out') && Math.abs(a.minute - b.minute) < 10
    v.gap = i === 0 ? 0 : joined(items[i - 1], m) ? 2.33 : 7
    if (m.type === 'date') {
      v.h = v.h1 = service(v.el, esc(m.text))
      v.gap = 8
    } else if (m.type === 'in' || m.type === 'out') bubble(v, m, joined(items[i - 1], m), joined(m, items[i + 1]))
    else await card(v, m, i)
  }
  const viewOf = (key: string | null): View | undefined => views.find((v) => v.it.key === key)

  // ---------- верх ----------
  el('top', app, { background: `linear-gradient(${T.edge},transparent)` })
  const navY = 62
  const unread = sc.unread.trim()
  const back = el('glass', app, { left: '16px', top: px(navY), height: '44px', borderRadius: '22px', width: px(unread ? 55 + unread.length * 9.5 : 44) })
  el('', back, { left: unread ? '8px' : '6px', top: '7px', width: '30px', height: '30px', color: T.control }, ICON.back)
  if (unread) el('', back, { right: '11px', top: '12.5px', height: '19px', minWidth: '19px', borderRadius: '9.5px', padding: '0 6px', background: T.badge, color: T.badgeText, fontWeight: '600', fontSize: '14px', lineHeight: '19px' }, esc(unread))
  const title = el('glass', app, { left: '50%', transform: 'translateX(-50%)', top: px(navY), height: '44px', borderRadius: '22px', width: 'max-content', minWidth: '190px', maxWidth: '215px', padding: '0 15px' })
  el('fl', title, { position: 'relative', textAlign: 'center', fontWeight: '600', fontSize: '17px', lineHeight: '21px', paddingTop: '4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: T.control, letterSpacing: '-.2px' }, rich(sc.peer.name) || '&nbsp;')
  const subA = el('', title, { left: '0', right: '0', top: '24px', textAlign: 'center', fontSize: '12.5px', lineHeight: '16px', color: sc.peer.bot ? T.sub : T.accent }, sc.peer.bot ? 'бот' : 'в сети')
  const subB = el('', title, { left: '50%', top: '24px', width: '78px', marginLeft: '-39px', height: '16px', fontSize: '12.5px', lineHeight: '16px', color: T.accent })
  const dots = [0, 1, 2].map((i) => el('', subB, { left: px(2 + i * 5), top: '6.5px', width: '3.5px', height: '3.5px', borderRadius: '50%', background: T.accent }))
  el('', subB, { left: '20px', top: '0' }, 'печатает')
  const ava = el('glass', app, { right: '14px', top: px(navY), width: '44px', height: '44px', borderRadius: '50%' })
  avatar(sc.peer, 38, ava, { left: '3px', top: '3px' })

  // ---------- поле ввода ----------
  const bar = el('', app, { left: '0', top: '0', width: px(W), height: '40px' })
  const pic = (p: Element, name: string, s: number, color: string): HTMLElement => el('', p, { left: '50%', top: '50%', width: px(s), height: px(s), margin: px(-s / 2), background: color, webkitMask: `url(${FILES}kit/icons/${name}.png) center/contain no-repeat` })
  const attach = el('glass', bar, { width: '40px', height: '40px', borderRadius: '50%' })
  pic(attach, 'attach', 30, T.control)
  const field = el('glass', bar, { height: '40px', borderRadius: '20px', overflow: 'hidden' })
  const panel = el('panel', field)
  const line = el('', field, { left: '0', right: '0', height: '40px' })
  const ph = el('', line, { left: '12px', top: '9px', lineHeight: '22px', color: T.placeholder, whiteSpace: 'nowrap' }, 'Сообщение')
  const textW = 241
  const ftxt = el('ftxt', line, { left: '12px', top: '9px', width: px(textW), color: T.text })
  const caret = el('', line, { width: '2px', height: '22px', borderRadius: '1px', background: T.accent })
  const stk = el('', field, { width: '24px', height: '24px', background: T.inputIcon, webkitMask: `url(${FILES}kit/icons/sticker.png) center/contain no-repeat` })
  const smile = el('', field, { width: '24px', height: '24px', color: T.inputIcon }, ICON.smile)
  const send = el('shine', field, { width: '40px', height: '34px', borderRadius: '17px', background: T.accent })
  el('', send, { left: '5px', top: '2px', width: '30px', height: '30px' }, SEND)
  const mic = el('glass', bar, { width: '40px', height: '40px', borderRadius: '50%' })
  pic(mic, 'mic', 30, T.control)

  // черновики меряются заранее: место курсора и высота поля на каждую букву
  await Promise.all([...new Set(tl.drafts.flatMap((d) => graphemes(d[1]).filter(isEmoji)))].map(async (g) => {
    if (!(await imageOk(`${FILES}emoji/${emojiCode(g)}.png`))) missing.push(`эмодзи ${g}`)
  }))
  const drafts: Draft[] = tl.drafts.map(([at, text]) => {
    const html = rich(text)
    ftxt.innerHTML = `${html}<span style="display:inline-block;width:0;height:1px"></span>`
    const mark = ftxt.lastElementChild as HTMLElement
    const lines = Math.max(1, Math.round((mark.offsetTop + 11) / 22))
    return { at, text, html, x: mark.offsetLeft, y: (lines - 1) * 22, h: 40 + (Math.min(6, lines) - 1) * 22 }
  })
  ftxt.innerHTML = ''
  const draftAt = (t: number): Draft | undefined => drafts.findLast((d) => t >= d.at)

  // ---------- клавиатура ----------
  const kb = el('kb', app)
  const hints = [0, 1, 2].map((i) => el('hint', kb, { left: px(i * 131) }))
  for (const x of [131, 262]) el('', kb, { left: px(x), top: '14px', width: '1px', height: '22px', background: T.hintLine })
  interface Key { k: HTMLElement; x: number; y: number; w: number; span: HTMLElement | null }
  const KH = 44.5
  const rowY = (r: number): number => 52.5 + r * 56.2
  const y3 = rowY(2)
  const y4 = 52.5 + 168.6
  const key = (box: Element, x: number, y: number, w: number, html: string, st?: Record<string, string>): HTMLElement => {
    const k = el('key', box, st, html)
    place(k, x, y, w, KH)
    return k
  }
  const symKey = { fontFamily: 'SFS', fontSize: '17px', fontWeight: '500' }
  const pages = Object.fromEntries((['ru', 'en', 'num'] as KbPage[]).map((id) => {
    const box = el('', kb, { inset: '0' })
    const keys: Record<string, Key> = {}
    const cols = id === 'ru' ? 11 : 10
    const pitch = (W - 13 + 6.4) / cols
    const kw = pitch - 6.4
    KB_ROWS[id].forEach((row, r) => {
      const chars = [...row]
      // на цифровой раскладке нижний ряд шире: пять клавиш на то же место
      const wide = id === 'num' && r === 2
      const kw2 = wide ? (W - 13 - 2 * (kw + 14) - 4 * 6.4) / 5 : kw
      const x0 = wide ? 6.5 + kw + 14 : (W - (chars.length * pitch - 6.4)) / 2
      chars.forEach((c, i) => {
        const x = x0 + i * (kw2 + 6.4)
        const k = key(box, x, rowY(r), kw2, `<span>${esc(c)}</span>`)
        keys[c] = { k, x, y: rowY(r), w: kw2, span: k.firstElementChild as HTMLElement }
      })
    })
    const side = id === 'en' ? kw + 8 : kw
    const shift = id === 'num' ? key(box, 6.5, y3, kw + 4, '#+=', { fontSize: '15px', fontFamily: 'SFT' }) : key(box, 6.5, y3, side, '', symKey)
    const del = key(box, W - 6.5 - side, y3, side, SYM.del, { ...symKey, fontSize: '16px' })
    keys['123'] = { k: key(box, 6.5, y4, 41.5, id === 'num' ? 'АБВ' : '123', { fontSize: id === 'num' ? '15px' : '18px', fontFamily: 'SFT' }), x: 0, y: 0, w: 0, span: null }
    return [id, { box, keys, shift: id === 'num' ? null : shift, del, kw }]
  })) as Record<KbPage, { box: HTMLElement; keys: Record<string, Key>; shift: HTMLElement | null; del: HTMLElement; kw: number }>
  key(kb, 54.4, y4, 41.5, SYM.smile, { fontFamily: 'SFS', fontSize: '20px', fontWeight: '500' })
  const space = key(kb, 102.3, y4, 188, '')
  const lang = el('', kb, { left: '262px', width: '24px', textAlign: 'right', top: px(y4 + 27), fontSize: '11px', lineHeight: '13px', color: T.keyText, opacity: '0.35' })
  const ret = key(kb, 296.7, y4, 89.8, SYM.ret, { fontFamily: 'SFS', fontSize: '20px', fontWeight: '500' })
  const globe = el('sym', kb, { left: '35px', top: '283px', fontSize: '26px', color: T.keyText }, SYM.globe)
  el('sym', kb, { right: '38px', top: '282px', fontSize: '27px', color: T.keyText }, SYM.mic)
  const pop = el('pop', kb, { width: '54px', height: '66px' })

  // подсказки: слова самого сценария и немного ходовых
  const own = items.flatMap((m) => (m.type === 'out' ? (m.text.toLowerCase().match(/[\p{L}-]{3,}/gu) ?? []) : []))
  const vocab = [...new Set([...own, ...WORDS])]
  const suggest = (text: string, page: KbPage): string[] => {
    const cap = (w: string): string => w.charAt(0).toUpperCase() + w.slice(1)
    if (!text) return page === 'en' ? ['I', 'The', 'I’m'] : ['Я', 'Не', 'Привет']
    const word = /[\p{L}-]+$/u.exec(text)?.[0]
    if (!word) return page === 'en' ? ['the', 'a', 'to'] : ['и', 'не', 'на']
    const low = word.toLowerCase()
    const c = vocab.filter((w) => w.startsWith(low) && w !== low).slice(0, 2).map((w) => (word[0] === low[0] ? w : cap(w)))
    return [`«${word}»`, c[0] ?? '', c[1] ?? '']
  }

  // ---------- экран блокировки, статус-бар, касание ----------
  let lock: { box: HTMLElement; push: HTMLElement; dim: HTMLElement; y: number; h: number } | null = null
  if (tl.lock) {
    const box = el('lock', root)
    const paper = sc.lock.wallpaper ? `url("${imageUrl(sc.lock.wallpaper)}")` : ''
    if (sc.lock.wallpaper && !(await imageOk(imageUrl(sc.lock.wallpaper)))) missing.push('обои экрана блокировки')
    el('paper', box, paper ? { backgroundImage: paper } : { background: 'radial-gradient(120% 60% at 15% 8%,#7fb2ff 0,transparent 70%),radial-gradient(90% 55% at 95% 30%,#ff9d8a 0,transparent 70%),radial-gradient(110% 60% at 10% 78%,#5b4bd6 0,transparent 72%),radial-gradient(100% 60% at 100% 100%,#1b2a78 0,transparent 75%),#6a63c9' })
    el('date', box, null, lockDate(sc.lock.date))
    el('clock', box, null, sc.status.time.replace(/^0/, ''))
    const glass = { background: 'rgba(60,60,70,.32)' }
    for (const [x, ic] of [[46, ICON.torch], [W - 96, ICON.camera]] as Array<[number, string]>) el('', el('glass round', box, { ...glass, left: px(x), top: px(H - 98) }), { left: '13px', top: '13px', width: '24px', height: '24px' }, ic)
    el('', box, { left: px((W - 139) / 2), top: px(H - 13), width: '139px', height: '5px', borderRadius: '2.5px', background: '#fff' })
    const push = el('glass push', box, { background: 'rgba(245,245,250,.62)', color: '#000' })
    avatar(sc.peer, 38, push, { left: '11px', top: '50%', marginTop: '-19px' })
    el('', push, { left: '34px', top: '50%', marginTop: '3px', width: '18px', height: '18px' }, APP_BADGE)
    el('b', push, null, `<div class="t">${rich(tl.lock.title)}</div><div class="x">${rich(tl.lock.body)}</div>`)
    el('now', push, null, 'сейчас')
    const h = push.offsetHeight
    lock = { box, push, dim: el('dim', box, { opacity: '0' }), y: H - 128 - h, h }
    push.style.top = px(lock.y)
  }
  const status = el('status', root)
  const clockEl = el('', status, { left: '0', width: '134px', top: '20px', textAlign: 'center', fontWeight: '600', fontSize: '17px', lineHeight: '22px', letterSpacing: '-.2px' }, sc.status.time)
  const right = el('', status, { left: '288px', top: '20px', height: '22px', width: '90px' })
  const wifi = sc.status.network === 'wifi'
  // размеры сняты с официальной картинки iOS 27 (Dynamic Island) и записи экрана: полоски-капсулы, батарея без рамки
  const bars = [[0, 4.7], [5.33, 7.05], [10.66, 9.7], [16, 12.4]].map(([x, h]) => `<rect x="${x}" y="${12.4 - h}" width="3.45" height="${h}" rx="1.72"/>`).join('')
  el('', right, { left: wifi ? '0' : '-4px', top: '5px' }, `<svg width="19.5" height="12.4" viewBox="0 0 19.5 12.4" fill="currentColor">${bars}</svg>`)
  if (wifi) el('sym', right, { left: '26.2px', top: '1.2px', fontSize: '15.1px', lineHeight: '20px', fontWeight: '600' }, SYM.wifi)
  else el('', right, { right: px(90 - 45), top: '1px', fontSize: '15px', lineHeight: '20px', fontWeight: '600', letterSpacing: '-.3px' }, sc.status.network)
  const charge = sc.status.battery
  el('', right, { left: '51px', top: '4.6px' }, `<svg width="28" height="13.2" viewBox="0 0 28 13.2" fill="currentColor"><clipPath id="ph-bat"><rect width="25" height="13.2" rx="4.6"/></clipPath><g clip-path="url(#ph-bat)"><rect width="25" height="13.2" fill-opacity=".4"/><rect width="${charge / 4}" height="13.2"${charge <= 20 ? ' fill="#ff3b30"' : ''}/></g><path d="M25.95 4.45v4.3a2.35 2.35 0 0 0 0-4.3Z" fill-opacity="${charge >= 100 ? 1 : 0.4}"/></svg>`)
  if (opts.island !== false) el('', root, { left: px((W - 126) / 2), top: '11px', width: '126px', height: '37px', borderRadius: '19px', background: '#000' })
  const touch = el('touch', root)

  // ---------- готово: дождаться картинок и посчитать то, что от кадра не зависит ----------
  await Promise.all([...root.querySelectorAll('img')].map(async (i) => {
    await i.decode().catch(() => undefined)
    if (!i.naturalWidth) missing.push(`эмодзи ${i.dataset['name'] ?? ''}`)
  }))
  await Promise.all([sc.peer, sc.me].flatMap((p) => (p.avatar ? [imageOk(imageUrl(p.avatar)).then((ok) => ok || missing.push(`аватарка ${p.name}`))] : [])))

  const openness = (t: number, dur: number, curve: Curve, lead: number): number => {
    let v = 0
    for (const [at, open] of tl.keyboard) v = lerp(v, open ? 1 : 0, prog(t, at + (open ? lead : 0), dur, curve))
    return v
  }
  // высота строки ввода и панель ответа меняются редко: храним только моменты перемен
  const heights = drafts.reduce<Array<[number, number]>>((a, d) => ((a.at(-1)?.[1] ?? 40) === d.h ? a : [...a, [d.at, d.h]]), [])
  const outs = items.filter((m) => m.type === 'out' && m.at >= 0)
  const PANEL = 47

  function render(t: number): void {
    // сперва разворачивается поле, потом едет клавиатура
    const k = openness(t, 0.42, keyboard, 0.16)
    const f = openness(t, 0.3, system, 0)
    const draft = draftAt(t)
    const text = draft?.text ?? ''
    drawWall(outs.reduce((a, m) => a + prog(t, m.at, 0.5, sendY), 0) % 8)

    // поле ввода
    let lineH = 40
    for (const [at, h] of heights) lineH = lerp(lineH, h, prog(t, at, 0.2, system))
    let panelH = 0
    let quoted: string | null = null
    for (const [at, id] of tl.replies) {
      panelH = lerp(panelH, id ? PANEL : 0, prog(t, at, 0.3, system))
      if (id && t >= at) quoted = id
    }
    const fieldH = lineH + panelH
    const mar = lerp(27, 8, k)
    const bottom = lerp(H - 28, H - KB - 8, k)
    const barY = bottom - fieldH
    bar.style.transform = `translateY(${bottom - 40}px)`
    const fx = mar + 46
    place(attach, mar, 0)
    const emptied = draft && !draft.text ? draft : null
    const firstChar = text ? drafts.findLast((d, i) => t >= d.at && d.text && !drafts[i - 1]?.text) : null
    const full = firstChar ? prog(t, firstChar.at, 0.2, system) : emptied ? 1 - prog(t, emptied.at, 0.25, system) : 0
    const fr = lerp(W - mar - 46, W - mar + 1, full)
    place(field, fx, 40 - fieldH, fr - fx, fieldH)
    place(mic, W - mar - 40, 0)
    Object.assign(mic.style, { opacity: String(1 - full), transform: `translateX(${full * 30}px) scale(${lerp(1, 0.6, full)})` })
    place(send, fr - fx - 43, fieldH - 37)
    Object.assign(send.style, { opacity: String(full), transform: `scale(${lerp(0.4, 1, full)})` })
    const ix = fr - fx - lerp(33, 73, full)
    place(stk, ix, fieldH - 32)
    place(smile, ix, fieldH - 32)
    stk.style.opacity = String(1 - full)
    smile.style.opacity = String(full)
    line.style.top = px(panelH)
    ph.style.opacity = String(text ? 0 : emptied ? prog(t, emptied.at + 0.12, 0.15) : 1)
    if (ftxt.dataset['v'] !== text) {
      ftxt.dataset['v'] = text
      ftxt.innerHTML = draft?.html ?? ''
    }
    const scrolled = text && draft ? Math.max(0, draft.y - 5 * 22) : 0
    ftxt.style.top = px(9 - scrolled)
    const lastKey = tl.presses.findLast((p) => t >= p.at)
    const idle = t - (lastKey?.at ?? tl.keyboard[0]?.[0] ?? 0)
    place(caret, text && draft ? 12.5 + draft.x : 10.5, 9 + (text && draft ? draft.y : 0) - scrolled)
    caret.style.opacity = String(f < 0.5 ? 0 : idle < 0.5 ? 1 : clamp(Math.sin(((idle - 0.5) * Math.PI * 2) / 1.06) * 3 + 1, 0, 1))
    panel.style.opacity = String(clamp((panelH / PANEL - 0.6) / 0.4, 0, 1))
    if ((quoted ?? '') !== (panel.dataset['v'] ?? '')) {
      panel.dataset['v'] = quoted ?? ''
      const q = viewOf(quoted)?.it
      panel.innerHTML = q && (q.type === 'in' || q.type === 'out')
        ? `<i style="background:${T.accent}"></i><div style="top:8px;font-weight:600;color:${T.accent}">В ответ ${rich(personOf(q.type === 'out' ? 'me' : 'peer').name)}</div><div style="top:25px;color:${T.inputIcon}">${rich(q.text.replace(/\s+/g, ' '))}</div><span style="right:10px;top:12px;width:24px;height:24px;color:${T.inputIcon}">${ICON.close}</span>`
        : ''
    }

    // список: снизу вверх, новое сообщение «вырастает» и толкает остальные
    let y = barY - 11
    const tops = new Map<string, [number, number]>()
    for (let i = views.length - 1; i >= 0; i--) {
      const v = views[i]
      const m = v.it
      if (t < m.at) {
        v.el.style.display = 'none'
        continue
      }
      v.el.style.display = ''
      const out = m.type === 'out'
      const e = m.at < 0 ? 1 : out ? prog(t, m.at, 0.3, sendY) : prog(t, m.at, 0.4, system)
      let h = v.h
      if (v.pills.length && v.bub) {
        const first = Math.min(...v.pills.flatMap((p) => p.ats))
        const on = t >= first
        const r = prog(t, first, 0.3, system)
        h = lerp(v.h, v.h1, r)
        ;(v.pills[0].e.parentElement as HTMLElement).style.display = on ? '' : 'none'
        Object.assign(v.bub.style, { height: on ? px(h) : '', width: on ? px(lerp(v.w0, v.w1, r)) : '' })
        if (v.sp) v.sp.style.display = on ? 'none' : ''
        if (v.meta) v.meta.style.bottom = on ? px(5 + (v.h1 - h)) : ''
        let x = 0
        for (const p of v.pills) {
          const at = p.ats[0]
          const d = t - at
          const pw = lerp(68, 82, p.ats[1] === undefined ? 0 : prog(t, p.ats[1], 0.25, system))
          const grow = prog(t, at, 0.25, system)
          Object.assign(p.e.style, { left: px(x), width: px(pw), transform: `scale(${grow})` })
          p.emoji.style.transform = `scale(${Math.max(0, d < 0.18 ? 1.32 * system(clamp(d / 0.18, 0, 1)) : lerp(1.32, 1, prog(d, 0.18, 0.22, system)))})`
          p.faces.forEach((a, j) => (a.style.opacity = String(prog(t, p.ats[j], 0.15))))
          x += (pw + 6) * grow
        }
      }
      y -= (h + v.gap) * e
      let ty = y + v.gap
      let tx = 0
      let alpha = 1
      v.el.style.zIndex = ''
      if (out && m.at >= 0 && t - m.at < 0.3 && v.bub) {
        // пузырь летит из строки ввода поверх неё
        const typed = drafts.findLast((d) => d.at < m.at && d.text)?.h ?? 40
        ty = lerp(bottom - typed + 2, barY - 11 - h, e)
        tx = lerp(fx + 12 - (W - 10 - (v.w0 - 1) + 11), 0, prog(t, m.at, 0.3, sendX))
        alpha = prog(t, m.at, 0.07)
        v.el.style.zIndex = '3'
      } else if (m.at >= 0) alpha = prog(t, m.at, 0.2)
      // свайп влево, которым отвечают на сообщение
      for (const [at, id] of tl.replies) if (id === m.key) tx -= 46 * (prog(t, at - 0.15, 0.17, system) - prog(t, at + 0.05, 0.3, system))
      v.el.style.opacity = String(alpha)
      tops.set(m.key, [ty, h])
      if (ty > H || ty + h < -40) {
        v.el.style.display = 'none'
        continue
      }
      v.el.style.transform = `translate(${tx}px,${ty}px)`
      if (v.bg) {
        v.bg.style.backgroundPositionY = px(-ty)
        if (v.tail) v.tail.style.fill = `color-mix(in srgb, ${T.outFill[1]} ${clamp((ty + h - 8) / H, 0, 1) * 100}%, ${T.outFill[0]})`
      }
      if (v.lot) v.lot.a.goToAndStop(clamp((t - m.play) * v.lot.fps, 0, v.lot.frames - 1), true)
      for (const p of v.dots ?? []) {
        const a = (t * p.v + p.p) % 1
        Object.assign(p.e.style, { left: `${(p.x * 100 + (p.x - 0.5) * a * 26).toFixed(2)}%`, top: `${(p.y * 100).toFixed(1)}%`, width: px(p.s), height: px(p.s), opacity: (Math.sin(a * Math.PI) * 0.75).toFixed(3) })
      }
    }

    // «печатает»
    const busy = tl.typings.reduce((a, [s, e]) => Math.max(a, Math.min(prog(t, s, 0.15), 1 - prog(t, e, 0.12))), 0)
    subA.style.opacity = String(1 - busy)
    subB.style.opacity = String(busy)
    dots.forEach((d, i) => {
      const p = (t * 1.5 - i * 0.18) % 1
      d.style.transform = `scale(${0.6 + 0.4 * Math.max(0, Math.sin((p < 0 ? p + 1 : p) * Math.PI * 2))})`
    })

    // клавиатура
    kb.style.transform = `translateY(${H - KB * k}px)`
    kb.style.visibility = k > 0.001 ? 'visible' : 'hidden'
    if (k > 0.001) {
      const page = tl.pages.findLast((p) => t >= p[0])?.[1] ?? 'ru'
      // регистр — по букве, которую сейчас наберут: заглавная сама включает шифт
      const ahead = tl.presses.find((p) => p.at > t - 0.02 && /\p{L}/u.test(p.ch))
      const upper = ahead ? ahead.ch !== ahead.ch.toLowerCase() : !text
      for (const [id, p] of Object.entries(pages)) {
        p.box.style.display = id === page ? '' : 'none'
        if (id !== page) continue
        if (p.shift) p.shift.textContent = upper ? SYM.shiftFill : SYM.shift
        for (const [c, o] of Object.entries(p.keys)) {
          if (o.span && id !== 'num') o.span.textContent = upper ? c.toUpperCase() : c
          o.k.style.background = T.key
        }
      }
      space.style.background = ret.style.background = T.key
      globe.style.opacity = '1'
      lang.textContent = page === 'en' ? 'EN' : 'РУ'
      suggest(text, page).forEach((s, i) => (hints[i].textContent = s))
      pop.style.display = 'none'
      const cur = tl.presses.findLast((p) => t >= p.at && t < p.at + 0.1)
      if (cur) {
        const o = pages[page].keys[cur.key]
        if (cur.key === ' ') space.style.background = T.keyDown
        else if (cur.key === 'ret') ret.style.background = T.keyDown
        else if (cur.key === 'globe') globe.style.opacity = '.4'
        else if (o) {
          o.k.style.background = T.keyDown
          if (o.span) {
            pop.style.display = ''
            pop.textContent = page === 'num' ? cur.key : cur.ch !== cur.ch.toLowerCase() ? cur.key.toUpperCase() : cur.key
            place(pop, clamp(o.x + o.w / 2 - 27, 3, W - 57), o.y - 70)
          }
        }
      }
    }

    // экран блокировки: уведомление выезжает снизу, касание раскрывает из него чат
    if (lock && tl.lock) {
      const { notify, open } = tl.lock
      const o = prog(t, open + 0.08, 0.55, zoom)
      const show = prog(t, notify, 0.5, system)
      const press = prog(t, open - 0.08, 0.12, system) - prog(t, open + 0.06, 0.2, system)
      lock.box.style.display = o < 1 ? '' : 'none'
      lock.push.style.transform = `translateY(${(1 - show) * 90}px) scale(${lerp(0.9, 1, show) * (1 - press * 0.04)})`
      lock.push.style.opacity = String(show * (1 - prog(t, open + 0.08, 0.15)))
      lock.dim.style.opacity = String(o * 0.35)
      app.style.visibility = o > 0 ? 'visible' : 'hidden'
      if (o < 1) {
        const sx = lerp(375 / W, 1, o)
        const vis = lerp(lock.h, H * sx, o)
        Object.assign(app.style, { transform: `translate(${(W - W * sx) / 2}px,${lerp(lock.y, 0, o)}px) scale(${sx})`, clipPath: `inset(0 0 ${Math.max(0, H - vis / sx)}px 0 round ${lerp(25, 55, o)}px)`, opacity: String(prog(t, open + 0.08, 0.12)) })
        app.style.zIndex = '1'
      } else Object.assign(app.style, { transform: '', clipPath: '', opacity: '', zIndex: '' })
      status.style.zIndex = '2'
      status.style.color = o > 0.95 ? T.status : '#fff'
      clockEl.style.opacity = String(prog(t, open + 0.3, 0.2))
    }
    const now = clockAt(sc.status.time, t)
    if (clockEl.textContent !== now) clockEl.textContent = now

    const tc = sc.touches ? tl.touches.find((p) => t >= p.at - 0.12 && t < p.at + 0.12) : undefined
    touch.style.display = 'none'
    if (tc) {
      const at = 'key' in tc ? tops.get(tc.key) : null
      const v = 'key' in tc ? viewOf(tc.key) : null
      const x = 'x' in tc ? tc.x : v ? (v.it.type === 'out' ? W - 10 - v.w0 / 2 : 10 + v.w0 / 2) : 0
      const ty = 'y' in tc ? tc.y : at ? at[0] + Math.min(at[1], v!.h) / 2 : -100
      Object.assign(touch.style, { display: '', zIndex: '4', opacity: String(1 - prog(t, tc.at, 0.12)) })
      place(touch, x - 23, ty - 23)
    }
  }

  return {
    render,
    state: () => `${wallKey}|${root.innerHTML}`,
    timeline: tl,
    missing: [...new Set(missing)],
    destroy: () => {
      for (const a of lots) a.destroy()
      shadow.innerHTML = ''
    }
  }
}

const checked = new Map<string, Promise<boolean>>()
/** Картинка есть и читается. Удачный ответ помним, неудачный проверим ещё раз. */
function imageOk(url: string): Promise<boolean> {
  let p = checked.get(url)
  if (!p) {
    p = new Promise((resolve) => {
      const i = new Image()
      i.onload = () => resolve(true)
      i.onerror = () => resolve(false)
      i.src = url
    })
    checked.set(url, p)
    void p.then((ok) => ok || checked.delete(url))
  }
  return p
}
