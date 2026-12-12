/**
 * Выбор декодера видео для ffmpeg. В сборке без libdav1d (Windows) AV1 надо читать явно через libaom: обычный путь даёт пустой
 * поток. Здесь проверяется сборка и определяется кодек файла; сами правила — в shared/ffmpeg.ts.
 */
import { execFile } from 'node:child_process'
import { AV1_FALLBACK, needsAv1Fallback } from '../shared/ffmpeg'
import { alphaDecoder, hasAlpha } from '../shared/formats'
import type { Project } from '../shared/project'
import { FFMPEG, FFPROBE } from './paths'
import { av1OnGpu } from './gpu'

let fallback: Promise<boolean> | null = null

/** Нужен ли запасной декодер AV1 в этой сборке ffmpeg (проверяется один раз). */
export function av1Fallback(): Promise<boolean> {
  // TS_FORCE_AV1_FALLBACK=1 — для проверки на Linux, где libdav1d есть: включить запасной декодер принудительно
  if (process.env['TS_FORCE_AV1_FALLBACK'] === '1') return Promise.resolve(true)
  fallback ??= new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-decoders'], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 22 }, (err, stdout) => resolve(!err && needsAv1Fallback(String(stdout))))
  })
  return fallback
}

interface VideoStream {
  codec: string
  alpha: boolean
}
const streams = new Map<string, Promise<VideoStream | null>>()

/** Кодек и прозрачность первого видеопотока файла (null — видео нет или файл не читается). */
function videoStreamOf(path: string): Promise<VideoStream | null> {
  let c = streams.get(path)
  if (!c) {
    c = new Promise((resolve) => {
      execFile(
        FFPROBE,
        ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,pix_fmt:stream_tags', '-of', 'json', path],
        { windowsHide: true, timeout: 20000 },
        (err, stdout) => {
          if (err) return resolve(null)
          try {
            const s = (JSON.parse(String(stdout)) as { streams?: Array<{ codec_name?: string; pix_fmt?: string; tags?: Record<string, string> }> }).streams?.[0]
            if (!s?.codec_name) return resolve(null)
            resolve({ codec: s.codec_name, alpha: hasAlpha(s.pix_fmt, s.codec_name, s.tags?.['alpha_mode'] ?? s.tags?.['ALPHA_MODE']) })
          } catch {
            resolve(null)
          }
        }
      )
    })
    streams.set(path, c)
  }
  return c
}

/** Кодек первого видеопотока файла (null — видео нет или файл не читается). */
export async function videoCodecOf(path: string): Promise<string | null> {
  return (await videoStreamOf(path))?.codec ?? null
}

/**
 * Как читать AV1 в этой сборке ffmpeg: пусто — сама (есть dav1d); иначе видеокартой (d3d11va, Windows), если карта умеет AV1,
 * или запасным libaom (медленнее, ~250 МБ памяти на каждый открытый файл).
 */
export async function av1InputArgs(): Promise<string[]> {
  if (!(await av1Fallback())) return []
  if (await av1OnGpu()) return ['-hwaccel', 'd3d11va']
  return ['-c:v', AV1_FALLBACK]
}

/**
 * Параметры входа для ffmpeg перед `-i path`, где без них не обойтись: прозрачный VP8/VP9 — через libvpx (иначе альфа
 * теряется), AV1 — как умеет эта сборка; иначе пусто.
 */
export async function videoInputArgs(path: string): Promise<string[]> {
  const s = await videoStreamOf(path)
  const alpha = alphaDecoder(s?.codec, s?.alpha)
  if (alpha) return ['-c:v', alpha]
  if (s?.codec !== 'av1') return []
  return av1InputArgs()
}

/** Проект с кодеками видео у файлов, где их не записали (старые проекты): экспорту нужно знать, где AV1. */
export async function withCodecs(p: Project): Promise<Project> {
  const media = await Promise.all(p.media.map(async (m) => (m.hasVideo && !m.videoCodec ? { ...m, videoCodec: (await videoCodecOf(m.path)) ?? undefined } : m)))
  return { ...p, media }
}
