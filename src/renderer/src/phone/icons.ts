/** Значки экрана, нарисованные кодом. Скрепка, микрофон и стикер — картинки из набора (kit/icons). */
const line = (box: number, d: string, w = 2): string =>
  `<svg width="100%" height="100%" viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`

export const ICON = {
  back: line(30, '<path d="M17.85 6.8 9.4 15l8.45 8.2"/>', 2.1),
  close: line(24, '<path d="M7 7l10 10M17 7 7 17"/>', 1.7),
  reply: line(24, '<path d="M10 7 5.500 11.500 10 16M6 11.500h7c3.500 0 5.500 2 5.500 5.500"/>', 1.8),
  smile: line(24, '<circle cx="12" cy="12" r="9.75"/><path d="M7.9 14c.9 1.500 2.400 2.300 4.100 2.300s3.200-.8 4.100-2.300"/><path d="M8.900 9.800h.01M15.100 9.800h.01" stroke-width="2.700"/>', 1.5),
  torch: line(24, '<path d="M8 3h8v3.200L14.200 9v10.500a1.500 1.500 0 0 1-1.500 1.500h-1.400a1.500 1.500 0 0 1-1.500-1.500V9L8 6.200zM12 12v2" fill="currentColor"/>', 1),
  camera: line(24, '<path d="M4 7.500h3.500L9 5.200h6l1.500 2.300H20a1.500 1.500 0 0 1 1.500 1.500v8.500A1.500 1.500 0 0 1 20 19H4a1.500 1.500 0 0 1-1.500-1.500V9A1.500 1.500 0 0 1 4 7.500z" fill="currentColor"/><circle cx="12" cy="13" r="3.600" fill="rgba(60,60,70,1)" stroke="none"/>', 0.5),
  wifi: '<svg width="17" height="12.500" viewBox="0 0 17 12.500" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"><path d="M1.300 4.300a10.300 10.300 0 0 1 14.400 0M4 7.200a6.400 6.400 0 0 1 9 0"/><path d="M8.500 10.600h.01" stroke-width="3"/></svg>'
}
const plane = (fill: string): string =>
  `<path fill="${fill}" d="M5.400 14.050 22 7.150c1.250-.5 2.150.05 1.950 1.450-.45 4.300-1.250 8.700-2.050 12.950-.35 1.900-1.300 2.350-2.800 1.350l-4.350-2.950c-.55-.4-.55-.85-.05-1.350l5.700-5.350c.45-.45.1-.8-.45-.45l-7.200 4.550c-.85.5-1.500.6-2.400.3l-4.850-1.500c-1.100-.4-1.100-1.500-.1-2.100Z"/>`
export const SEND = `<svg width="30" height="30" viewBox="0 0 30 30">${plane('#fff')}</svg>`
/** значок приложения на уведомлении */
export const APP_BADGE = `<svg width="18" height="18" viewBox="0 0 30 30"><defs><linearGradient id="tgb" x2="0" y2="1"><stop stop-color="#37bbfe"/><stop offset="1" stop-color="#007dbb"/></linearGradient></defs><rect width="30" height="30" rx="7.500" fill="url(#tgb)"/><g transform="translate(1.500 1.200) scale(.88)">${plane('#fff')}</g></svg>`
/** лента «подарок» на углу карточки: маска 58×58 */
const ribbon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 58 58"><path d="M7.700 0H20c5.300 0 7.900 0 10.300 1a13 13 0 0 1 4.100 2.800L54.200 23.600a13 13 0 0 1 2.800 4.100c1 2.400 1 5 1 10.300v12.300c0 5.200-1.600 6.200-5.300 2.500L5.200 5.300C1.500 1.600 2.500 0 7.700 0Z"/></svg>'
export const RIBBON_MASK = `url("data:image/svg+xml,${encodeURIComponent(ribbon)}")`
