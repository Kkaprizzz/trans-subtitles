/**
 * Кодирование на видеокарте: какие кодировщики пробуем, их параметры качества и подписи для интерфейса.
 * Чистая логика; поиск карты и запуск ffmpeg — main/gpu.ts.
 */

/** Семейство аппаратного кодировщика H.264. */
export type GpuApi = 'nvenc' | 'amf' | 'qsv' | 'vaapi'
export type ExportQualityLevel = 'high' | 'medium' | 'small'

export const GPU_CODEC: Record<GpuApi, string> = { nvenc: 'h264_nvenc', amf: 'h264_amf', qsv: 'h264_qsv', vaapi: 'h264_vaapi' }
export const GPU_API_TITLE: Record<GpuApi, string> = { nvenc: 'NVENC', amf: 'AMF', qsv: 'Quick Sync', vaapi: 'VAAPI' }
export const GPU_API_VENDOR: Record<GpuApi, string> = { nvenc: 'NVIDIA', amf: 'AMD', qsv: 'Intel', vaapi: '' }

/** Порядок проверки: NVIDIA, AMD, Intel; на Linux AMF нет, зато есть VAAPI (любой производитель). */
export function apiOrder(platform: string): GpuApi[] {
  if (platform === 'win32') return ['nvenc', 'amf', 'qsv']
  if (platform === 'linux') return ['nvenc', 'vaapi', 'qsv']
  return []
}

/** Найденный рабочий кодировщик. */
export interface GpuEncoder {
  api: GpuApi
  /** название карты, если удалось узнать («NVIDIA GeForce RTX 2050»), иначе производитель */
  card: string
  /** для VAAPI — узел карты (/dev/dri/renderD129) */
  device?: string
  /** путь к ffmpeg, которым кодировать; не задан — встроенный (Windows). На Linux — системный ffmpeg */
  ffmpeg?: string
}

/** Что показать в настройках и окне экспорта. */
export interface GpuStatus {
  mode: 'auto' | 'off'
  /** идёт проверка */
  checking: boolean
  /** рабочий кодировщик или null (карты нет, не умеет, проверка не дала результата) */
  encoder: GpuEncoder | null
  /** видеокарта сломалась при экспорте в этой сессии — до перезапуска экспорт на процессоре */
  failed: boolean
  /** найденные видеокарты (названия) */
  cards: string[]
  /** только Windows: AV1 читается видеокартой (true), процессором через libaom (false); null — не проверялось/не нужно */
  av1Gpu: boolean | null
  /** почему кодировщика нет (коротко, для подсказки) */
  note: string | null
}

/**
 * Параметры качества: подобраны так, чтобы «Высокое / Среднее / Малый размер» выглядели как у x264 (crf 16/20/25).
 * NVENC откалиброван по SSIM на настоящем подкасте (1080×1920): cq 19/24/28 ≈ crf 16/20/25, файл в 1.5–1.7 раза больше.
 * AMF, Quick Sync и VAAPI проверить было не на чем — числа взяты по той же шкале с запасом в сторону качества.
 */
const NV_CQ: Record<ExportQualityLevel, number> = { high: 19, medium: 24, small: 28 }
const QP: Record<ExportQualityLevel, number> = { high: 18, medium: 22, small: 26 }

/**
 * Аргументы ffmpeg: pre — до первого -i (устройство VAAPI), video — кодек и качество (вместо libx264).
 * Для VAAPI кадры перед кодированием загружаются в память карты (format=nv12,hwupload).
 */
export function gpuVideoArgs(enc: Pick<GpuEncoder, 'api' | 'device'>, q: ExportQualityLevel): { pre: string[]; video: string[] } {
  switch (enc.api) {
    case 'nvenc':
      return {
        pre: [],
        video: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(NV_CQ[q]), '-b:v', '0', '-profile:v', 'high', '-spatial-aq', '1', '-bf', '3', '-pix_fmt', 'yuv420p']
      }
    case 'amf':
      return {
        pre: [],
        video: ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(QP[q]), '-qp_p', String(QP[q] + 2), '-profile:v', 'high', '-pix_fmt', 'yuv420p']
      }
    case 'qsv':
      return { pre: [], video: ['-c:v', 'h264_qsv', '-preset', 'slower', '-global_quality', String(QP[q]), '-profile:v', 'high', '-pix_fmt', 'nv12'] }
    case 'vaapi':
      return {
        pre: ['-vaapi_device', enc.device ?? '/dev/dri/renderD128'],
        video: ['-vf', 'format=nv12,hwupload', '-c:v', 'h264_vaapi', '-rc_mode', 'CQP', '-qp', String(QP[q]), '-profile:v', 'high']
      }
  }
}

/** Пробное кодирование полсекунды чёрного кадра: успех = карта действительно кодирует (одного кодека в сборке мало). */
export function gpuProbeArgs(enc: Pick<GpuEncoder, 'api' | 'device'>): string[] {
  const { pre, video } = gpuVideoArgs(enc, 'medium')
  return ['-hide_banner', '-loglevel', 'error', ...pre, '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=30:d=0.5', ...video, '-frames:v', '10', '-f', 'null', '-']
}

/** Производитель по PCI-идентификатору. */
export function vendorName(id: number): string {
  return id === 0x10de ? 'NVIDIA' : id === 0x1002 ? 'AMD' : id === 0x8086 ? 'Intel' : ''
}

/** Строка «на чём пойдёт экспорт» для настроек и окна экспорта. */
export function encoderSummary(s: GpuStatus | null): string {
  if (!s) return 'проверяю…'
  if (s.mode === 'off') return 'процессор (видеокарта выключена в настройках)'
  if (s.checking) return 'проверяю видеокарту…'
  if (s.failed) return 'процессор (видеокарта дала сбой в этой сессии)'
  if (s.encoder) return `${s.encoder.card} · ${GPU_API_TITLE[s.encoder.api]}`
  return s.note ? `процессор (${s.note})` : 'процессор'
}

/** Linux: системный ffmpeg читает кадры и звук без сжатия из stdin (nut) и кодирует на видеокарте в итоговый MP4. */
export function externalEncodeArgs(enc: Pick<GpuEncoder, 'api' | 'device'>, q: ExportQualityLevel, outPath: string): string[] {
  const { pre, video } = gpuVideoArgs(enc, q)
  return [
    '-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1',
    ...pre,
    '-f', 'nut', '-i', 'pipe:0',
    '-map', '0:v', '-map', '0:a',
    ...video,
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    outPath
  ]
}
