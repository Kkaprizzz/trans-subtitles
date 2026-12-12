/**
 * Что окно приложения (Chromium) умеет показывать само. Проверено на сборке 2026-11-16:
 * видно — H.264 (8/10 бит, 4:4:4), VP9, AV1; картинки нет — HEVC 8/10 бит, ProRes;
 * не открываются — MPEG-2 (.mpg), MPEG-4 Part 2 (.avi).
 */
export const PLAYABLE_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1'])
/** Контейнеры по имени формата ffprobe. */
const PLAYABLE_CONTAINERS = [/mp4|mov/, /matroska|webm/]

/** Нужна ли H.264-копия для превью: кодек или контейнер окно не покажет. */
export function needsPreview(videoCodec: string | undefined, formatName: string | undefined): boolean {
  if (!videoCodec) return false
  if (!PLAYABLE_CODECS.has(videoCodec)) return true
  return !PLAYABLE_CONTAINERS.some((re) => re.test(formatName ?? ''))
}

/** Есть ли в формате пикселей прозрачность (ProRes 4444, Animation и т.п.). */
export function hasAlphaPixFmt(pixFmt: string | undefined): boolean {
  return !!pixFmt && /^(yuva|ya8|ya16|rgba|bgra|argb|abgr|gbrap|ayuv)/.test(pixFmt)
}

/**
 * Есть ли у видео прозрачность. VP8/VP9 в WebM хранят её отдельным слоем с тегом alpha_mode=1, а ffprobe при этом
 * пишет обычный yuv420p — по одному формату пикселей такой оверлей выглядел непрозрачным.
 */
export function hasAlpha(pixFmt: string | undefined, codec: string | undefined, alphaMode: string | undefined): boolean {
  return hasAlphaPixFmt(pixFmt) || ((codec === 'vp8' || codec === 'vp9') && alphaMode === '1')
}

/**
 * Декодер для прозрачного VP8/VP9: встроенные декодеры ffmpeg слой прозрачности выбрасывают (в экспорте вместо оверлея
 * чёрный прямоугольник), libvpx его читает. Для остальных файлов — null.
 */
export function alphaDecoder(codec: string | undefined, alpha: boolean | undefined): string | null {
  if (!alpha) return null
  return codec === 'vp9' ? 'libvpx-vp9' : codec === 'vp8' ? 'libvpx' : null
}
