/** Цвета Telegram iOS: DefaultDayPresentationTheme (classic) и DefaultDarkTintedPresentationTheme; стекло и блики — по записи экрана. */
type Hsb = [number, number, number]
export function hsb(hex: number): Hsb {
  const r = (hex >> 16) / 255
  const g = ((hex >> 8) & 255) / 255
  const b = (hex & 255) / 255
  const mx = Math.max(r, g, b)
  const d = mx - Math.min(r, g, b)
  let h = 0
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h / 6, mx ? d / mx : 0, mx]
}
export function rgb([h0, s, v]: Hsb): [number, number, number] {
  const h = Math.min(1, h0)
  const f = (n: number): number => {
    const k = (n + h * 6) % 6
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))))
  }
  return [f(5), f(3), f(1)]
}
export const mul = (c: Hsb, h: number, s: number, b: number): Hsb => [Math.min(1, c[0] * h), Math.min(1, c[1] * s), Math.min(1, c[2] * b)]
const css = (c: Hsb, a = 1): string => `rgba(${rgb(c).join(',')},${a})`
const A = hsb(0x2ea6ff), outB = mul(A, 1.019, 0.731, 0.59), outT = mul(outB, 0.966, 0.61, 0.98), sec = mul(A, 0.956, 0.17, 1)
export const themes = {
  light: {
    accent: '#0088ff', wall: [0xdbddbb, 0x6ba587, 0xd5d88d, 0x88b884],
    text: '#000', inFill: '#fff', inSec: '#77828c', inStroke: 'rgba(0,0,0,.09)',
    outFill: ['#e1ffc7', '#e1ffc7'], outSec: 'rgba(0,140,9,.8)', check: '#19c700', outText: '#000',
    reactBg: 'rgba(45,163,47,.13)', service: 'rgba(0,0,0,.2)', serviceText: '#fff', cardOverlay: 'rgba(0,0,0,.12)',
    glass: 'rgba(255,255,255,.74)', edgeIn: 0.4, edgeOut: 0.6, glassGlow: 'rgba(255,255,255,.25)', glassShadow: '0 1px 10px rgba(0,0,0,.09)', control: '#000', sub: 'rgba(0,0,0,.5)',
    badge: '#000', badgeText: '#fff', placeholder: 'rgba(0,0,0,.4)', inputIcon: 'rgba(0,0,0,.5)', edge: 'rgba(196,208,160,.55)',
    kb: 'rgba(222,224,229,.86)', kbEdge: 0.5, key: '#fff', keyText: '#000', keyDown: '#c3c6cd', pop: '#fff', popShadow: '0 1px 9px rgba(0,0,0,.24)', hint: '#3c3c43', hintLine: 'rgba(60,60,67,.18)', status: '#000',
  },
  dark: {
    accent: '#2ea6ff', wall: [0x1b2836, 0x121a22, 0x1b2836, 0x121a22],
    text: '#fff', inFill: css(mul(A, 1.024, 0.585, 0.25), 0.94), inSec: css(sec, 0.5), inStroke: 'transparent',
    outFill: [css(outT), css(outB)], outSec: 'rgba(255,255,255,.5)', check: 'rgba(255,255,255,.5)', outText: '#fff',
    reactBg: 'rgba(255,255,255,.14)', service: css(mul(A, 1.024, 0.573, 0.18), 0.6), serviceText: '#fff', cardOverlay: 'rgba(255,255,255,.12)',
    glass: 'rgba(40,49,60,.72)', edgeIn: 0.085, edgeOut: 0.14, glassGlow: 'rgba(255,255,255,.07)', glassShadow: '0 1px 10px rgba(0,0,0,.2)', control: '#fff', sub: 'rgba(255,255,255,.5)',
    badge: '#fff', badgeText: '#000', placeholder: css(sec, 0.4), inputIcon: css(sec, 0.45), edge: 'rgba(18,26,34,.6)',
    kb: 'rgba(30,31,33,.93)', kbEdge: 0.08, key: 'rgba(255,255,255,.135)', keyText: '#fff', keyDown: 'rgba(255,255,255,.36)', pop: '#4a4a4d', popShadow: '0 1px 9px rgba(0,0,0,.35)', hint: 'rgba(235,235,245,.6)', hintLine: 'rgba(255,255,255,.1)', status: '#fff',
  },
}
