/**
 * Безголовая проверка конвейера (только для разработки и CI, включается переменными окружения).
 *
 *   TS_SELFTEST=/файл            что проверяем
 *   TS_SELFTEST_OUT=/out.json    полный результат в JSON (слова, ошибки, время, пик памяти)
 *   TS_PROBE_ONLY=1              только прочитать свойства файла
 *   TS_MODEL=gigaam-v3|whisper-small|whisper-turbo
 *   TS_EXPORT=1  TS_RENDER_DIR=/папка   экспорт таймлайна из этого файла (проверка чтения видео, например AV1 без libdav1d)
 *   TS_WORDS_FILE=/words.json    вместе с TS_EXPORT: ещё экспорт с вшитыми субтитрами из этих слов (рисует libass в ffmpeg;
 *                                проверка, что шрифты субтитров на месте и субтитры действительно рисуются)
 *   TS_STYLE='{"mode":"highlight"}'  стиль субтитров для этого экспорта
 */
import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { normalizeStyle } from '../shared/timeline'
import type { MediaInfo, ModelId, Word } from '../shared/types'
import { addMedia, addSubtitles, applyRecognized, insertMedia, newProject } from '../shared/project'
import { transcribe } from './asr'
import { exportTimeline } from './exportTimeline'
import { probeMedia } from './media'
import { downloadModel, listModels } from './models'

interface Report {
  file: string
  probe?: MediaInfo
  probeError?: string
  model?: string
  asrSeconds?: number
  words?: Word[]
  asrError?: string
  /** результат TS_EXPORT: файл экспорта (с субтитрами, если были слова) или причина, почему не вышло */
  exported?: { path: string; bytes: number }
  /** тот же экспорт без субтитров — для сравнения: субтитры должны менять картинку */
  exportedPlain?: { path: string; bytes: number }
  exportError?: string
  /** пик рабочего набора по типам процессов, МБ */
  peakMemMB: Record<string, number>
  fatal?: string
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export async function runSelfTest(file: string): Promise<void> {
  const log = (s: string): void => {
    process.stdout.write(`[selftest] ${s}\n`)
  }
  const report: Report = { file, peakMemMB: {} }

  // замер памяти всех процессов Electron (главный, окна, utility-воркер)
  const mem = setInterval(() => {
    const sums: Record<string, number> = {}
    for (const m of app.getAppMetrics()) {
      const key = m.serviceName ? `${m.type}:${m.serviceName}` : m.type
      sums[key] = (sums[key] ?? 0) + m.memory.workingSetSize / 1024
    }
    sums['total'] = Object.values(sums).reduce((a, b) => a + b, 0)
    for (const [k, v] of Object.entries(sums)) report.peakMemMB[k] = Math.max(report.peakMemMB[k] ?? 0, Math.round(v))
  }, 300)

  const finish = (code: number): void => {
    clearInterval(mem)
    if (process.env['TS_SELFTEST_OUT']) writeFileSync(process.env['TS_SELFTEST_OUT'], JSON.stringify(report, null, 1))
    app.exit(code)
  }

  try {
    let info: MediaInfo
    try {
      info = await probeMedia(file)
      report.probe = info
      log(`файл: ${info.name}, ${info.duration.toFixed(1)} с, ${info.width ?? '-'}x${info.height ?? '-'}`)
    } catch (e) {
      report.probeError = errText(e)
      log(`ОШИБКА чтения файла: ${report.probeError}`)
      return finish(0)
    }
    if (process.env['TS_PROBE_ONLY'] === '1') return finish(0)

    if (process.env['TS_EXPORT'] === '1') {
      // экспорт таймлайна из одного файла: так видно, читает ли ffmpeg этого приложения его видео (AV1 в сборке без libdav1d и т.п.)
      const out = `${process.env['TS_RENDER_DIR'] ?? '.'}/selftest_export.mp4`
      try {
        const added = addMedia(newProject('selftest'), { path: info.path, name: info.name, duration: info.duration, hasVideo: info.hasVideo, hasAudio: info.hasAudio, width: info.width, height: info.height, fps: info.fps, videoCodec: info.videoCodec, needsPreview: info.needsPreview })
        const placed = insertMedia(added.p, added.id, 0)
        const opts = { format: 'h264' as const, quality: 'small' as const, width: 640, height: 360, fps: 30, burnSubtitles: true }
        if (process.env['TS_WORDS_FILE']) {
          // с субтитрами: слова → кусок субтитров на верхней дорожке; рисует libass прямо в ffmpeg
          const words = JSON.parse(readFileSync(process.env['TS_WORDS_FILE'], 'utf8')) as Word[]
          const style = normalizeStyle(JSON.parse(process.env['TS_STYLE'] ?? '{}'))
          const withSubs = { ...addSubtitles(applyRecognized(placed.p, added.id, 0, info.duration, words), [placed.id]), style }
          const subs = await exportTimeline(withSubs, opts, out.replace(/\.mp4$/, '_subs.mp4'), () => undefined, { cancelled: false })
          report.exported = { path: subs.path, bytes: subs.bytes }
          log(`экспорт с субтитрами: ${(subs.bytes / 1048576).toFixed(2)} МБ · ${subs.seconds.toFixed(1)} с`)
          const plain = await exportTimeline(placed.p, opts, out, () => undefined, { cancelled: false })
          report.exportedPlain = { path: plain.path, bytes: plain.bytes }
        } else {
          const res = await exportTimeline(placed.p, opts, out, () => undefined, { cancelled: false })
          report.exported = { path: res.path, bytes: res.bytes }
          log(`экспорт: ${(res.bytes / 1048576).toFixed(2)} МБ · ${res.seconds.toFixed(1)} с`)
        }
      } catch (e) {
        report.exportError = errText(e)
        log(`экспорт: ОШИБКА ${report.exportError}`)
      }
      return finish(0)
    }

    // распознавание речи этого файла
    {
      const modelId = (process.env['TS_MODEL'] ?? 'gigaam-v3') as ModelId
      report.model = modelId
      const m = listModels().find((x) => x.id === modelId)
      if (!m) throw new Error(`неизвестная модель ${modelId}`)
      if (!m.installed) {
        log('скачиваю модель…')
        await downloadModel(modelId, () => undefined)
      }
      const t0 = Date.now()
      try {
        const words = await transcribe(file, modelId, () => undefined)
        report.asrSeconds = (Date.now() - t0) / 1000
        report.words = words
        log(`слов: ${words.length}, время: ${report.asrSeconds.toFixed(1)} с (x${(info.duration / report.asrSeconds).toFixed(1)} от реального)`)
      } catch (e) {
        report.asrError = errText(e)
        log(`ОШИБКА распознавания: ${report.asrError}`)
        return finish(0)
      }
    }

    finish(0)
  } catch (e) {
    report.fatal = e instanceof Error ? (e.stack ?? e.message) : String(e)
    log(`ОШИБКА: ${report.fatal}`)
    finish(1)
  }
}
