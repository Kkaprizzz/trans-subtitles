/**
 * Экспорт таймлайна одним файлом. Команда собирается в shared/exportGraph.ts. Каждый слой субтитров
 * (дорожка) сначала рисуется во временный прозрачный ролик тем же кодом, что и оверлей «для CapCut»,
 * потом ffmpeg вставляет эти ролики в свои слои среди видео и сводит звук.
 */
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { freemem } from 'node:os'
import { canStartClip, clipsLabel } from '../shared/clipPool'
import { clipCanvas, clipFileBase, clipHasText, clipMaster, clipSourceProject, clipStyleFor, clipText, clipView, cropProject, isPortrait, orderedClips, withClipBackground, withClipLook } from '../shared/cut'
import { resolveTransitions } from '../shared/transitions'
import { buildAudioExport, buildExport, concatList, loopRun, videoDecodeArgs, type ExportCommand, type FramingOpt, type GraphOpts, type SubLayerInput, type TextLayerInput } from '../shared/exportGraph'
import { plainIfOnePass } from '../shared/loop'
import { itemEnd, itemTrackKind, mediaOf, subtitleLayers, type Project } from '../shared/project'
import { DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from '../shared/timeline'
import { isAudioFormat, type ClipsExportRequest, type ClipsExportResult, type ExportRequest, type ExportResult, type ProgressEvent } from '../shared/types'
import { ffmpegErrorText, lastProgressBlock } from '../shared/ffmpeg'
import { av1InputArgs, withCodecs } from './decoder'
import { exportEncoder, markGpuFailed } from './gpu'
import { externalEncodeArgs, GPU_API_TITLE, gpuVideoArgs } from '../shared/gpu'
import { FFMPEG } from './paths'
import { renderLayerPng, type CancelToken } from './render'
import { builtinAssFont, subtitleFontsDir, writeAssLayer } from './assSubs'
import { readFontInfo } from './fontInfo'
import type { AssFont } from '../shared/ass'
import { writeExportLog } from './exportLog'
import { assertNotSource, writeOutput } from './safeOutput'
import { even } from '../shared/num'


interface Core {
  W: number
  H: number
  fps: number
  format: 'h264' | 'prores422'
  quality: ExportRequest['quality']
  burn: boolean
  style: SubtitleStyle
  framing?: FramingOpt
  master?: GraphOpts['master']
}

/** Второй ffmpeg, который кодирует готовые кадры из stdin первого (Linux: системный, с видеокартой). */
interface Encoder {
  ffmpeg: string
  args: string[]
}

/**
 * Запуск ffmpeg с прогрессом на шкале pre..1; при ошибке или отмене недописанный файл удаляется.
 * С encoder: встроенный ffmpeg собирает кадры и отдаёт их без сжатия в канал, encoder кодирует и пишет файл.
 */
async function runFfmpeg(
  cmd: ExportCommand,
  outPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken,
  pre = 0,
  prefix = '',
  diag?: { title: string; settings: string; inputs: string[] },
  encoder?: Encoder
): Promise<void> {
  const ff = spawn(FFMPEG, cmd.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const enc = encoder ? spawn(encoder.ffmpeg, encoder.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }) : null
  let err = ''
  let encErr = ''
  ff.stderr.on('data', (d) => (err += d))
  // для лога: когда начали, хвост отчётов о прогрессе и когда пришёл последний, чем кончились процессы (undefined — ещё работают)
  const startedAt = Date.now()
  let progressTail = ''
  let progressAt = 0
  let ffCode: number | null | undefined
  let encCode: number | null | undefined
  ff.on('close', (c) => (ffCode = c))
  enc?.on('close', (c) => (encCode = c))
  // прогресс пишет тот, кто кодирует
  const progressOut = enc ? enc.stdout : ff.stdout
  progressOut.on('data', (d: Buffer) => {
    progressTail = (progressTail + d.toString()).slice(-4000)
    progressAt = Date.now()
    const m = /out_time_us=(\d+)/.exec(d.toString())
    if (m) {
      const v = Math.min(1, Number(m[1]) / 1e6 / cmd.total)
      emit({ stage: 'render', value: pre + v * (1 - pre), label: `${prefix}Экспорт: ${Math.round(v * 100)}%` })
    }
  })
  if (enc) {
    enc.stderr.on('data', (d) => (encErr += d))
    // кодировщик упал — первый получит EPIPE; это не повод ронять приложение, ошибку покажет код выхода
    enc.stdin.on('error', () => {})
    ff.stdout.pipe(enc.stdin)
    // Один из двух упал — второго останавливаем сразу: иначе сборщик кадров повиснет на полном канале, который никто
    // не читает (кодировщик умер), а кодировщик — дописывать обрывок ролика как будто всё в порядке.
    enc.on('close', (c) => {
      if (c !== 0) ff.kill('SIGKILL')
    })
    ff.on('close', (c) => {
      if (c !== 0) enc.kill('SIGKILL')
    })
  }
  const exited = new Promise<number | null>((resolve) => ff.on('close', resolve))
  const encExited = enc ? new Promise<number | null>((resolve) => enc.on('close', resolve)) : Promise.resolve(0)
  const spawnFailed = new Promise<never>((_, reject) => {
    ff.on('error', reject)
    enc?.on('error', reject)
  })
  const kill = (): void => {
    ff.kill('SIGKILL')
    enc?.kill('SIGKILL')
  }
  /** ход экспорта для лога; при отмене снимается до остановки процессов — видно, где стояло */
  const progressNote = (): string => {
    const ago = (t: number): string => `${((Date.now() - t) / 1000).toFixed(1)} с`
    const state = (c: number | null | undefined): string => (c === undefined ? 'работал' : `уже завершился, код ${c}`)
    return [
      `с начала прошло: ${ago(startedAt)}`,
      progressAt ? `последний отчёт о прогрессе: ${ago(progressAt)} назад` : 'отчётов о прогрессе не было',
      `ffmpeg: ${state(ffCode)}`,
      ...(enc ? [`кодировщик (${encoder?.ffmpeg}): ${state(encCode)}`] : []),
      `длина ролика: ${cmd.total.toFixed(3)} с`,
      'последний отчёт ffmpeg:',
      lastProgressBlock(progressTail) || '(нет)'
    ].join('\n')
  }
  let atCancel: string | null = null
  const watch = setInterval(() => {
    if (cancel.cancelled) {
      atCancel ??= progressNote()
      kill()
    }
  }, 200)
  try {
    const [code, encCode] = await Promise.race([Promise.all([exited, encExited]), spawnFailed])
    if (cancel.cancelled) throw new Error('Отменено')
    if (encCode !== 0) throw new Error(`ffmpeg (видеокарта): ${ffmpegErrorText(encErr || err)}`)
    if (code !== 0) throw new Error(`ffmpeg: ${ffmpegErrorText(err)}`)
  } catch (e) {
    // полный лог в файл — по нему можно разобраться, не имея доступа к компьютеру пользователя. При отмене тоже:
    // отменяют обычно зависший экспорт, и лог показывает, где он стоял
    const cancelled = cancel.cancelled
    const logPath = await writeExportLog({
      title: diag?.title ?? (prefix.trim() || 'Экспорт'),
      error: cancelled ? 'Отменено пользователем' : e instanceof Error ? e.message : String(e),
      args: encoder ? [...cmd.args, '|', encoder.ffmpeg, ...encoder.args] : cmd.args,
      stderr: encoder ? `${err}\n--- кодировщик (${encoder.ffmpeg}) ---\n${encErr}` : err,
      inputs: diag?.inputs ?? [],
      settings: diag?.settings ?? '',
      cancelled,
      progress: cancelled ? (atCancel ?? progressNote()) : progressNote()
    })
    // клипы идут пачкой: у каждого свой лог, ошибка несёт путь к нему
    if (!cancelled && e instanceof Error && logPath) Object.assign(e, { logPath })
    kill()
    await Promise.all([exited, encExited])
    await rm(outPath, { force: true })
    throw e
  } finally {
    clearInterval(watch)
  }
}

/** Крутящиеся куски, которым нужна картинка: на видеодорожке, из файла с видео, дорожка не скрыта. */
function loopedPictures(p: Project): Project['items'] {
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  return p.items.map(plainIfOnePass).filter((i) => i.loop && i.kind === 'media' && itemTrackKind(p, i) === 'video' && !!mediaOf(p, i.mediaId)?.hasVideo && !hidden.has(i.trackId))
}

/**
 * Круг каждого крутящегося куска вырезается в отдельный файл почти без потерь (с прозрачностью — без потерь), а кусок
 * получает список ffmpeg, где этот файл повторён на всю его длину: один декодер вместо входа на каждый круг.
 * Одинаковые круги делаются один раз. Ответ — id куска → путь списка.
 */
async function renderLoops(p: Project, dir: string, av1: string[], emit: (value: number) => void, cancel: CancelToken, prefix: string): Promise<Record<string, string>> {
  const items = loopedPictures(p)
  const cycles = new Map<string, string>()
  const keyOf = (it: Project['items'][number]): string => `${it.mediaId}|${it.loop?.from}|${it.loop?.to}`
  const total = new Set(items.map(keyOf)).size
  const lists: Record<string, string> = {}
  for (let k = 0; k < items.length; k++) {
    const it = items[k]
    const m = mediaOf(p, it.mediaId)
    if (!m) continue
    const run = loopRun(it)
    let file = cycles.get(keyOf(it))
    if (!file) {
      if (cancel.cancelled) throw new Error('Отменено')
      const n = cycles.size
      file = `cycle${n}.nut`
      const out = join(dir, file)
      const lossless = !!m.hasAlpha || (m.width ?? 0) % 2 !== 0 || (m.height ?? 0) % 2 !== 0
      const args = [
        '-hide_banner', '-loglevel', 'error', '-y', '-nostats', '-progress', 'pipe:1',
        '-ss', run.from.toFixed(3), '-t', run.len.toFixed(3), ...videoDecodeArgs(m, { av1Args: av1 }), '-i', m.path,
        '-map', '0:v:0', '-an', '-sn', '-fps_mode', 'passthrough',
        ...(lossless ? ['-c:v', 'ffv1'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '10']),
        out
      ]
      await runFfmpeg(
        { args, total: run.len },
        out,
        (e) => emit((n + Math.min(1, e.value)) / total),
        cancel,
        0,
        prefix,
        { title: `${prefix}Круг зацикленного куска`, settings: `${run.from.toFixed(3)} + ${run.len.toFixed(3)} с`, inputs: [m.name] }
      )
      cycles.set(keyOf(it), file)
    }
    const list = join(dir, `loop${k}.ffconcat`)
    await writeFile(list, concatList(file, run.count, run.len), 'utf8')
    lists[it.id] = list
  }
  return lists
}

/** Один проход: слои субтитров во временные ролики, затем ffmpeg собирает всё в outPath. Прогресс — на шкале 0..1. */
/** Чем закодирован ролик и не пришлось ли откатиться с видеокарты на процессор. */
interface CoreResult {
  total: number
  encoder: string
  gpuFailed: boolean
}

const CPU_LABEL = 'процессор (x264)'

async function renderCore(project: Project, o: Core, outPath: string, emit: (e: ProgressEvent) => void, cancel: CancelToken, prefix = ''): Promise<CoreResult> {
  // переходы на стыках действуют в экспорте так же, как в предпросмотре
  const p = resolveTransitions(project)
  const layers = o.burn ? subtitleLayers(p) : []
  // надписи рисуются картинками (скрытая дорожка надпись скрывает)
  const hiddenTracks = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  const texts = p.items.filter((i) => ((i.kind === 'text' && i.plate) || (i.kind === 'shape' && i.shape)) && !hiddenTracks.has(i.trackId))
  const loops = loopedPictures(p).length > 0
  const tmp = layers.length > 0 || texts.length > 0 || loops ? await mkdtemp(join(app.getPath('temp'), 'ts-subs-')) : null
  // доля шкалы прогресса на подготовку: слои субтитров (раскладка и ASS — секунды) и круги зацикленных кусков
  const subsPre = layers.length > 0 ? 0.03 : 0
  const loopShare = loops ? 0.1 : 0
  const pre = subsPre + loopShare
  const subLayers: SubLayerInput[] = []

  try {
    // шрифт субтитров для libass: встроенный — из resources/fonts; свой — копия файла во временной папке
    let fontsDir = subtitleFontsDir()
    let font: AssFont | undefined
    if (layers.length > 0 && o.style.font === 'custom' && o.style.customFontPath) {
      const info = await readFontInfo(o.style.customFontPath)
      if (!info) throw new Error('Свой шрифт субтитров не читается: для экспорта нужен файл TTF или OTF')
      fontsDir = join(tmp as string, 'fonts')
      await mkdir(fontsDir, { recursive: true })
      await copyFile(o.style.customFontPath, join(fontsDir, `custom${extname(o.style.customFontPath).toLowerCase()}`))
      font = { family: info.family, weight: o.style.weight, metrics: info.metrics }
    }
    for (let k = 0; k < layers.length; k++) {
      if (cancel.cancelled) throw new Error('Отменено')
      const l = layers[k]
      const file = join(tmp as string, `layer${k}.ass`)
      emit({ stage: 'render', value: (k / layers.length) * subsPre, label: `${prefix}Субтитры${layers.length > 1 ? `: слой ${k + 1} из ${layers.length}` : ''}` })
      // время событий — время таймлайна: libass рисует их прямо на собранном кадре
      await writeAssLayer(
        { words: l.words.map((w, id) => ({ id, text: w.text, start: w.start, end: w.end, until: w.until })), style: o.style, W: o.W, H: o.H, fps: o.fps, duration: l.end },
        file,
        font ?? builtinAssFont(o.style)
      )
      subLayers.push({ trackId: l.trackId, ass: file, fontsDir, start: l.start, end: l.end })
    }

    const textLayers: TextLayerInput[] = []
    for (let k = 0; k < texts.length; k++) {
      if (cancel.cancelled) throw new Error('Отменено')
      const it = texts[k]
      const file = join(tmp as string, `plate${k}.png`)
      emit({ stage: 'render', value: subsPre * (k / texts.length) * 0.2, label: `${prefix}Надписи: ${k + 1} из ${texts.length}` })
      const box = await renderLayerPng({ plate: it.plate ?? undefined, shape: it.shape ?? undefined, flipH: it.frame.flipH === 1, flipV: it.frame.flipV === 1 }, o.W, o.H, file)
      textLayers.push({ itemId: it.id, trackId: it.trackId, path: file, start: it.start, end: itemEnd(it), box })
    }
    // сборка ffmpeg без libdav1d (Windows): AV1 читаем видеокартой (d3d11va) или запасным libaom, иначе поток пустой
    const av1 = await av1InputArgs()
    const pp = av1.length ? await withCodecs(p) : p
    const loopLists = loops ? await renderLoops(pp, tmp as string, av1, (v) => emit({ stage: 'render', value: subsPre + v * loopShare, label: `${prefix}Цикл: готовлю круг` }), cancel, prefix) : undefined
    const opts = { W: o.W, H: o.H, fps: o.fps, format: o.format, quality: o.quality, subLayers, framing: o.framing, master: o.master, textLayers, loops: loopLists, av1Args: av1.length ? av1 : undefined }
    const inputs = p.media.map((m) => `${m.name} · ${m.videoCodec ?? (m.hasVideo ? 'видео' : 'звук')} · ${m.width ?? '?'}x${m.height ?? '?'} · ${Math.round(m.duration)} с${m.hasAlpha ? ' · альфа' : ''}`)
    const settings = (enc: string): string =>
      `кадр ${o.W}x${o.H}, ${o.fps} к/с, ${o.format}, качество ${o.quality}, кодирует ${enc}, субтитры ${o.burn ? 'вшиваются' : 'нет'}${o.framing ? `, кадрирование ${o.framing.mode}` : ''}${av1.length ? `, AV1 читается: ${av1.join(' ')}` : ''}`
    const title = prefix.trim() || 'Экспорт таймлайна'

    // H.264 на видеокарте, если она есть и работает; упала — тот же ролик заново на процессоре (слои субтитров уже готовы)
    const gpu = o.format === 'h264' ? await exportEncoder() : null
    let gpuFailed = false
    if (gpu) {
      const label = `${gpu.card} · ${GPU_API_TITLE[gpu.api]}`
      // TS_GPU_BREAK=1 — для автотестов: заставить кодировщик видеокарты упасть и проверить откат на процессор
      const broken = process.env['TS_GPU_BREAK'] === '1' ? ['-this_option_breaks_gpu_encoding'] : []
      try {
        if (gpu.ffmpeg) {
          const cmd = buildExport(pp, { ...opts, pipeRaw: true }, outPath)
          await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(label), inputs }, { ffmpeg: gpu.ffmpeg, args: [...broken, ...externalEncodeArgs(gpu, o.quality, outPath)] })
          return { total: cmd.total, encoder: label, gpuFailed: false }
        }
        const g = gpuVideoArgs(gpu, o.quality)
        const cmd = buildExport(pp, { ...opts, gpu: { pre: g.pre, video: [...broken, ...g.video] } }, outPath)
        await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(label), inputs })
        return { total: cmd.total, encoder: label, gpuFailed: false }
      } catch (e) {
        if (cancel.cancelled) throw e
        // лог сбоя уже записан; до перезапуска приложения видеокарту больше не пробуем
        markGpuFailed()
        gpuFailed = true
        emit({ stage: 'render', value: pre, label: `${prefix}Видеокарта не справилась — повторяю на процессоре` })
      }
    }
    const cmd = buildExport(pp, opts, outPath)
    await runFfmpeg(cmd, outPath, emit, cancel, pre, prefix, { title, settings: settings(CPU_LABEL), inputs })
    return { total: cmd.total, encoder: CPU_LABEL, gpuFailed }
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true })
  }
}

export async function exportTimeline(
  p: Project,
  req: ExportRequest,
  outPath: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken
): Promise<ExportResult> {
  const started = Date.now()
  await assertNotSource(outPath, p.media)
  if (isAudioFormat(req.format)) {
    // переходы действуют на звук так же, как в видео
    const resolved = resolveTransitions(p)
    const format = req.format
    const { path, result } = await writeOutput(outPath, async (tmp) => {
      const cmd = buildAudioExport(resolved, { format, quality: req.quality }, tmp)
      await runFfmpeg(cmd, tmp, emit, cancel)
      return cmd.total
    })
    emit({ stage: 'render', value: 1, label: 'Экспорт готов' })
    return { path, seconds: (Date.now() - started) / 1000, bytes: (await stat(path)).size, duration: result }
  }
  const format = req.format
  const { path, result: r } = await writeOutput(outPath, (tmp) =>
    renderCore(
      p,
      { W: even(req.width), H: even(req.height), fps: req.fps, format, quality: req.quality, burn: req.burnSubtitles, style: normalizeStyle(p.style ?? DEFAULT_STYLE) },
      tmp,
      emit,
      cancel
    )
  )
  emit({ stage: 'render', value: 1, label: 'Экспорт готов' })
  return { path, seconds: (Date.now() - started) / 1000, bytes: (await stat(path)).size, duration: r.total, encoder: r.encoder, gpuFailed: r.gpuFailed }
}

/** Клипы «Нарезки» в папку: на каждую выбранную рамку — ролик 9:16 из того, что лежит на таймлайне в её границах, и .txt. */
export async function exportClips(
  p: Project,
  req: ClipsExportRequest,
  dir: string,
  emit: (e: ProgressEvent) => void,
  cancel: CancelToken
): Promise<ClipsExportResult> {
  const started = Date.now()
  const order = orderedClips(p)
  const chosen = order.filter((c) => req.clipIds.includes(c.clip.id))
  // имя файла несёт номер клипа в общем списке (как в панели «Клипы»), а не номер среди отмеченных
  const numberOf = new Map(order.map((c, i) => [c.clip.id, i]))
  if (chosen.length === 0) throw new Error('Не выбрано ни одного клипа')
  // клип без видео на таймлайне режется из своего файла; ошибка — только если и файла в проекте уже нет
  const missing = chosen.find((c) => !c.at && !mediaOf(p, c.clip.mediaId))
  if (missing) throw new Error(`Файла клипа «${missing.clip.title || 'без названия'}» уже нет в проекте — сними галочку`)
  await mkdir(dir, { recursive: true })

  // клипы по одному: замеры показали, что после субтитров через ASS один клип уже загружает процессор (или единственный
  // кодировщик видеокарты), а параллельные клипы дают ≤10 % скорости при тройной памяти. Пул оставлен с пределом 1.
  const total = chosen.length
  const freeMB = (): number => Math.round(freemem() / 1048576)
  // TS_CLIP_JOBS=<n> — только для замеров: сколько клипов сразу
  const forced = Number(process.env['TS_CLIP_JOBS'] ?? 0)
  const limit = forced > 0 ? Math.min(forced, total) : 1
  const fraction = new Map<number, number>()
  const items: Array<{ k: number; clipId: string; path: string; text?: string; bytes: number }> = []
  const failed: NonNullable<ClipsExportResult['failed']> = []
  let encoder = CPU_LABEL
  let gpuFailed = false
  /** сколько клипов осталось без .txt: у них нет ни заголовка, ни описания, ни хэштегов */
  let noText = 0
  let next = 0
  let done = 0
  const report = (): void => {
    let part = 0
    for (const v of fraction.values()) part += v
    emit({ stage: 'render', value: Math.min(1, (done + failed.length + part) / total), label: clipsLabel(done, total, fraction.size, failed.length) })
  }

  const one = async (k: number): Promise<void> => {
    const { clip, at } = chosen[k]
    const base = clipFileBase(numberOf.get(clip.id) ?? k, clip)
    const out = join(dir, `${base}.mp4`)
    fraction.set(k, 0)
    report()
    try {
      // TS_CLIP_FAIL=<номер с 1> — только для автотестов: этот клип падает (проверка «остальные доделываются»)
      if (Number(process.env['TS_CLIP_FAIL'] ?? 0) === k + 1) throw new Error('Проверка сбоя клипа')
      // кадр клипа свой; клип со своим мини-таймлайном рендерится из него, остальные — из общего таймлайна (или файла) с кропом/блюром
      const cv = clipCanvas(clip)
      const cp = withClipLook(clip.seq ? withClipBackground(clipView(p, clip, clip.seq), clip.look?.bgBlur) : at ? cropProject(p, at.start, at.end) : (clipSourceProject(p, clip) as Project), clip.look)
      await assertNotSource(out, p.media)
      const { path, result: r } = await writeOutput(out, (tmp) => renderCore(
        cp,
        { W: cv.w, H: cv.h, fps: p.fps, format: 'h264', quality: req.quality, burn: req.burnSubtitles, style: clipStyleFor(p.style, clip.look, isPortrait(cv)), framing: clip.seq ? undefined : { mediaId: clip.mediaId, mode: clip.framing, offsetX: clip.offsetX }, master: clipMaster(clip.look) },
        tmp,
        (e) => {
          fraction.set(k, e.value)
          report()
        },
        cancel,
        `Клип ${k + 1}. `
      ))
      encoder = r.encoder
      gpuFailed ||= r.gpuFailed
      let text: string | undefined
      // .txt только у клипа, где есть что записать: пустой файл рядом с роликом бесполезен
      if (req.writeText && clipHasText(clip)) {
        text = join(dir, `${base}.txt`)
        await writeFile(text, clipText(clip))
      } else if (req.writeText) noText++
      items.push({ k, clipId: clip.id, path, text, bytes: (await stat(path)).size })
      done++
    } catch (e) {
      if (cancel.cancelled) throw e
      // сбой одного клипа пачку не останавливает: остальные доделываются, этот — в список «не вышли»
      failed.push({ name: base, error: e instanceof Error ? e.message : String(e), log: (e as { logPath?: string }).logPath ?? null })
    } finally {
      fraction.delete(k)
      report()
    }
  }

  // пул: запускаем, пока есть место и память; ждём любой завершившийся
  const running = new Set<Promise<void>>()
  while (next < total || running.size > 0) {
    if (cancel.cancelled) break
    if (next < total && canStartClip(running.size, limit, freeMB())) {
      const job: Promise<void> = one(next++).finally(() => running.delete(job))
      running.add(job)
      continue
    }
    await Promise.race([...running, new Promise((r) => setTimeout(r, 500))])
  }
  // отмена: дождаться, пока все запущенные остановятся и уберут недописанное
  await Promise.allSettled([...running])
  if (cancel.cancelled) throw new Error('Отменено')
  if (items.length === 0 && failed.length > 0) throw new Error(`Ни один клип не вышел: ${failed[0].error}`)

  items.sort((a, b) => a.k - b.k)
  const files = items.flatMap((x) => (x.text ? [x.path, x.text] : [x.path]))
  emit({ stage: 'render', value: 1, label: failed.length ? `Готово ${items.length} из ${total}, не вышло ${failed.length}` : `Готово: ${total} клипов` })
  return {
    dir,
    files,
    clips: items.length,
    seconds: (Date.now() - started) / 1000,
    bytes: items.reduce((n, x) => n + x.bytes, 0),
    encoder,
    gpuFailed,
    items: items.map((x) => ({ clipId: x.clipId, path: x.path })),
    failed: failed.length ? failed : undefined,
    noText: noText > 0 ? noText : undefined,
    parallel: limit
  }
}

