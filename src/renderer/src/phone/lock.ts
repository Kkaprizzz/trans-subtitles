/**
 * Экран блокировки iOS 27. Размеры, стекло часов и ход свайпа сняты с записи экрана: обои стоят на месте, вверх
 * уезжает только содержимое, под ним проступает размытый чат и потом рывком наводится резкость.
 */
import { clamp } from '../../../shared/num'
import { lockDate, PHONE, type PhoneScenario, type PhoneTimeline } from '../../../shared/phone'
import { lerp } from './curves'
import { avatar, el, FILES, imageOk, imageUrl, px, rich } from './engine'
import { APP_BADGE } from './icons'

const { w: W, h: H } = PHONE
/** Знаки из шрифта SF Pro. */
const SYM = { torch: '\u{10078B}', camera: '\u{10031F}', airpods: '\u{100AB7}' }
/** Базовая линия часов и самая большая ширина, которая помещается между полями. */
const BASE = 311
const FIT = 340

export interface Lock {
  /** lift — насколько содержимое уехало вверх, show — уведомление, fog — размытие чата */
  render(lift: number, show: number, fog: number, done: boolean): void
  time(now: string): void
}

/** Светло ли на полосе обоев: белое на ней не прочитать, айфон в таком месте пишет тёмным. */
function bright(g: CanvasRenderingContext2D, y: number, h: number): boolean {
  const d = g.getImageData(0, y, W, h).data
  let sum = 0
  for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
  return sum / (d.length / 4) > 185
}

/** Обои под стеклом часов: размыты и осветлены (на светлых — затемнены) заранее, чтобы не считать фильтр на каждом кадре. */
async function frost(url: string | null): Promise<{ glass: string; top: boolean; bottom: boolean }> {
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const g = cv.getContext('2d')!
  g.fillStyle = '#16161e'
  g.fillRect(0, 0, W, H)
  if (url) {
    const i = new Image()
    i.crossOrigin = 'anonymous'
    i.src = url
    await i.decode()
    const k = Math.max(W / i.naturalWidth, H / i.naturalHeight)
    const [w, h] = [i.naturalWidth * k, i.naturalHeight * k]
    g.filter = 'blur(5px) saturate(1.5)'
    g.drawImage(i, (W - w) / 2, (H - h) / 2, w, h)
    g.filter = 'none'
  }
  const top = bright(g, 60, 260)
  const bottom = bright(g, H - 200, 200)
  for (const [mode, color] of top ? [['multiply', 'rgb(118,120,128)']] : [['multiply', 'rgb(235,235,235)'], ['lighter', 'rgb(64,68,84)']]) {
    g.globalCompositeOperation = mode as GlobalCompositeOperation
    g.fillStyle = color
    g.fillRect(0, 0, W, H)
  }
  return { glass: cv.toDataURL('image/jpeg', 0.95), top, bottom }
}

const light = (azimuth: number, k: number, name: string): string =>
  `<feSpecularLighting in="soft" surfaceScale="3" specularConstant="${k}" specularExponent="22" lighting-color="#fff" result="${name}"><feDistantLight azimuth="${azimuth}" elevation="38"/></feSpecularLighting>`
/** Кромка стекла: тонкая линия по краю и два мягких блика, сверху слева и снизу справа. */
const RIM = `<filter id="ph-rim" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
<feMorphology in="SourceAlpha" operator="erode" radius=".55" result="in"/><feComposite in="SourceAlpha" in2="in" operator="out" result="edge"/>
<feGaussianBlur in="SourceAlpha" stdDeviation="1.5" result="soft"/>${light(235, 0.5, 'a')}${light(55, 0.32, 'b')}
<feMerge result="ab"><feMergeNode in="a"/><feMergeNode in="b"/></feMerge><feComposite in="ab" in2="SourceAlpha" operator="in" result="shine"/>
<feFlood flood-color="#fff" flood-opacity=".42"/><feComposite in2="edge" operator="in" result="line"/>
<feMerge><feMergeNode in="shine"/><feMergeNode in="line"/></feMerge></filter>`

export async function buildLock(root: HTMLElement, status: HTMLElement, sc: PhoneScenario, note: NonNullable<PhoneTimeline['lock']>, missing: string[]): Promise<Lock> {
  const url = sc.lock.wallpaper ? imageUrl(sc.lock.wallpaper) : `${FILES}papers/${sc.lock.paper}.jpg`
  const ok = await imageOk(url)
  const { glass, top, bottom } = await frost(ok ? url : null)
  const ink = (dark: boolean): string => (dark ? '#1c1c1e' : '#fff')
  if (!ok) missing.push('обои экрана блокировки')

  // снизу вверх: размытие чата, обои, статус-бар чата, содержимое блокировки
  const fogEl = el('fog', null)
  const paper = el('paper', null, ok ? { backgroundImage: `url("${url}")` } : null)
  status.before(fogEl, paper)
  const box = el('lock', root)
  const sheet = el('sheet', box)
  const bar = status.cloneNode(true) as HTMLElement
  bar.firstElementChild!.remove()
  bar.style.color = ink(top)
  box.append(bar)
  el('', box, { left: '304px', top: '50px', width: '48px', height: '2.6px', borderRadius: '1.3px', background: ink(top), opacity: '.26' })
  el('date', box, { color: ink(top) }, lockDate(sc.lock.date))

  const text = (wdth: number, fill: string): string => `<text x="${W / 2}" y="${BASE}" text-anchor="middle" fill="${fill}" style="font-family:SFS;font-size:252px;letter-spacing:-3.5px;font-variation-settings:'wdth' ${wdth},'wght' 510,'opsz' 28"></text>`
  const clock = el('clock', box, null, `<svg width="${W}" height="330" viewBox="0 0 ${W} 330"><defs>${RIM}<clipPath id="ph-clock">${text(38, '#fff')}</clipPath></defs><g clip-path="url(#ph-clock)"><image width="${W}" height="${H}" href="${glass}"/></g><g filter="url(#ph-rim)"><rect width="${W}" height="330" fill="none"/>${text(38, '#fff')}</g></svg>`)
  const glassy = clock.querySelector('image')!
  const texts = [...clock.querySelectorAll('text')]
  let shown = ''
  const time = (now: string): void => {
    if (shown === now) return
    shown = now
    for (const x of texts) x.textContent = now
    // широкие цифры вроде 04:44 чуть сужаем: у iPhone часы всегда между полями
    for (let wdth = 38; wdth >= 30; wdth -= 2) {
      for (const x of texts) x.style.fontVariationSettings = `'wdth' ${wdth},'wght' 510,'opsz' 28`
      if (texts[1].getBBox().width <= FIT) break
    }
  }

  for (const [side, sym, size] of [['left', SYM.torch, 27], ['right', SYM.camera, 25]] as Array<[string, string, number]>) el('sym', el('glass round', box, { [side]: '46px', top: px(H - 111) }), { inset: '0', textAlign: 'center', fontSize: px(size), lineHeight: '60px', fontWeight: '500' }, sym)
  el('', box, { left: px((W - 141) / 2), top: px(H - 13), width: '141px', height: '5px', borderRadius: '2.5px', background: ink(bottom) })
  if (sc.lock.airpods) {
    const pods = el('pods', box, { color: ink(bottom) })
    el('sym', pods, { left: '0', top: '3px', fontSize: '16px', fontWeight: '600' }, SYM.airpods)
    el('', pods, { left: '28px', top: '0' }, `${sc.lock.charge}\u00a0%`)
    el('', pods, { left: '0', top: '19px' }, 'AirPods Pro')
    el('', el('gauge', pods), { left: '0', top: '0', bottom: '0', width: `${Math.max(6, sc.lock.charge)}%`, borderRadius: 'inherit', background: 'currentColor' })
  }

  const push = el('glass push', box)
  avatar(sc.peer, 38, push, { left: '11px', top: '50%', marginTop: '-19px' })
  el('', push, { left: '34px', top: '50%', marginTop: '3px', width: '18px', height: '18px' }, APP_BADGE)
  el('b', push, null, `<div class="t">${rich(note.title)}</div><div class="x">${rich(note.body)}</div>`)
  el('now', push, null, 'сейчас')
  push.style.bottom = sc.lock.airpods ? '214px' : '128px'

  return {
    time,
    render: (lift, show, fog, done) => {
      const y = lift * (H + 8)
      for (const e of [fogEl, paper, box]) e.style.display = done ? 'none' : ''
      if (done) return
      const seen = clamp((lift - 0.5) / 0.48, 0, 1) ** 1.4
      box.style.transform = `translateY(${-y}px)`
      sheet.style.opacity = String(clamp(lift / 0.3, 0, 1))
      paper.style.opacity = String(1 - seen)
      fogEl.style.opacity = String(fog)
      glassy.setAttribute('y', String(y))
      push.style.transform = `translateY(${(1 - show) * 90}px) scale(${lerp(0.9, 1, show)})`
      push.style.opacity = String(show)
    }
  }
}
