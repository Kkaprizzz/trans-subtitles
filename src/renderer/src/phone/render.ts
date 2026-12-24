/** Страница экспорта режима «Телефон» в скрытом окне: собирает экран один раз и рисует его по команде на нужный момент. */
import { MARK, PHONE, type PhoneScenario, type SoundName } from '../../../shared/phone'
import { createPhone, type Phone } from './engine'

declare global {
  interface Window {
    __phoneInit(sc: PhoneScenario): Promise<{ frames: number; duration: number; sounds: Array<[SoundName, number]>; missing: string[] }>
    /** нарисовать кадр и дождаться, пока он попадёт на экран; false — он не отличается от прошлого, снимать незачем */
    __phoneFrame(n: number, force?: boolean): Promise<boolean>
  }
}

let phone: Phone
let last = ''

/**
 * Номер кадра в самом кадре: столбик из 16 клеток в крайнем правом столбце пикселей, который в ролик не попадает.
 * По нему главный процесс видит, что снял именно этот кадр, а не прошлый: снимок скрытого окна иногда отстаёт.
 */
const cells = Array.from({ length: MARK.bits }, (_, i) => {
  const c = document.createElement('div')
  Object.assign(c.style, { position: 'fixed', zIndex: '9', left: `${PHONE.w * PHONE.scale - 1}px`, top: `${i * MARK.cell}px`, width: '1px', height: `${MARK.cell}px` })
  document.body.append(c)
  return c
})
window.__phoneInit = async (sc) => {
  const host = document.getElementById('phone')!
  // снимок скрытого окна всегда один к одному, поэтому увеличена сама страница, а не плотность пикселей
  host.style.zoom = String(PHONE.scale)
  phone = await createPhone(host, sc)
  last = ''
  const { duration, sounds } = phone.timeline
  return { frames: Math.ceil(duration * PHONE.fps), duration, sounds, missing: phone.missing }
}
window.__phoneFrame = async (n, force) => {
  phone.render(n / PHONE.fps)
  const now = phone.state()
  if (now === last && !force) return false
  last = now
  cells.forEach((c, i) => (c.style.background = ((n + 1) >> i) & 1 ? '#fff' : '#000'))
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return true
}
