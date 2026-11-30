// Дымовой тест СОБРАННОГО приложения (CI, Linux и Windows): node scripts/ci-smoke.mjs <путь к исполняемому файлу>
// Генерирует тестовое видео встроенным ffmpeg, гоняет самотест приложения (TS_SELFTEST) и проверяет результаты.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const app = resolve(process.argv[2] ?? '')
if (!existsSync(app)) throw new Error(`нет приложения: ${app}`)
const FFMPEG = require('ffmpeg-static')
const FFPROBE = require('ffprobe-static').path

const dir = join(tmpdir(), `ts-smoke-${Date.now()}`)
mkdirSync(dir, { recursive: true })
const video = join(dir, 'smoke.mp4')
const DUR = 8
const FPS = 30

const gen = spawnSync(FFMPEG, [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=${FPS}`,
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
  '-t', String(DUR), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video
], { encoding: 'utf8' })
if (gen.status !== 0) throw new Error(`ffmpeg: ${gen.stderr}`)

const words = [
  { id: 0, text: 'проверка', start: 1.0, end: 1.6 },
  { id: 1, text: 'рендера', start: 1.7, end: 2.3 },
  { id: 2, text: 'на', start: 4.0, end: 4.2 },
  { id: 3, text: 'сборке', start: 4.3, end: 5.0 }
]
const wordsFile = join(dir, 'words.json')
writeFileSync(wordsFile, JSON.stringify(words))

const failures = []
function run(name, env) {
  const out = join(dir, `${name}.json`)
  // ELECTRON_RUN_AS_NODE нужно именно УДАЛИТЬ: даже пустое значение на Windows включает режим Node
  const childEnv = { ...process.env, TS_SELFTEST: video, TS_SELFTEST_OUT: out, ...env }
  delete childEnv.ELECTRON_RUN_AS_NODE
  const r = spawnSync(app, [], {
    env: childEnv,
    encoding: 'utf8',
    timeout: 15 * 60 * 1000
  })
  if (!existsSync(out)) {
    failures.push(`${name}: приложение не записало отчёт (код ${r.status}, сигнал ${r.signal}) ${(r.stderr || '').slice(-400)}`)
    return null
  }
  const rep = JSON.parse(readFileSync(out, 'utf8'))
  if (rep.fatal) failures.push(`${name}: ${rep.fatal}`)
  if (rep.probeError) failures.push(`${name}: ${rep.probeError}`)
  console.log(`${name}: ${JSON.stringify({ probe: rep.probe && `${rep.probe.width}x${rep.probe.height} ${rep.probe.duration}с`, words: rep.words?.length, asrSeconds: rep.asrSeconds, asrError: rep.asrError, peakMemMB: rep.peakMemMB?.total })}`)
  return rep
}

// 1) распознавание: тон вместо речи — слов может не быть, но конвейер не должен падать
const g = run('gigaam', { TS_MODEL: 'gigaam-v3' })
if (g?.asrError) failures.push(`gigaam: ${g.asrError}`)
const w = run('whisper', { TS_MODEL: 'whisper-small' })
if (w?.asrError && !/не нашёл речи/.test(w.asrError)) failures.push(`whisper: ${w.asrError}`)

// 2) экспорт с вшитыми субтитрами по готовым словам: их рисует libass в ffmpeg — заодно проверка, что шрифты субтитров
//    попали в сборку (иначе libass подставит запасной шрифт или не нарисует ничего)
const r = run('subs-export', { TS_WORDS_FILE: wordsFile, TS_EXPORT: '1', TS_RENDER_DIR: dir, TS_STYLE: JSON.stringify({ mode: 'highlight', plateOn: true, shadowOn: true }) })
if (r?.exportError) failures.push(`subs-export: ${r.exportError}`)
else if (!r?.exported || !r?.exportedPlain) failures.push('subs-export: нет результата')
else {
  const p = JSON.parse(spawnSync(FFPROBE, ['-v', 'error', '-count_frames', '-print_format', 'json', '-show_streams', r.exported.path], { encoding: 'utf8' }).stdout)
  const v = p.streams.find((s) => s.codec_type === 'video')
  const a = p.streams.find((s) => s.codec_type === 'audio')
  const frames = Number(v?.nb_read_frames)
  console.log(`  subs-export: ${v?.codec_name} ${v?.width}x${v?.height} кадров ${frames} звук ${a ? a.codec_name : 'нет'}`)
  if (frames !== DUR * FPS) failures.push(`subs-export: кадров ${frames}, ожидалось ${DUR * FPS}`)
  if (!a) failures.push('subs-export: нет звука')
  // субтитры должны менять картинку: с ними и без них ролики заметно различаются
  const cmp = spawnSync(FFMPEG, ['-hide_banner', '-i', r.exported.path, '-i', r.exportedPlain.path, '-lavfi', 'psnr', '-f', 'null', '-'], { encoding: 'utf8' })
  const psnr = Number(/average:([\d.]+|inf)/.exec(cmp.stderr ?? '')?.[1] ?? 'NaN')
  console.log(`  subs-export: PSNR с субтитрами против без них ${psnr}`)
  if (!(psnr < 45)) failures.push(`subs-export: субтитры не нарисовались (PSNR ${psnr})`)
}

// 3) экспорт видео в AV1: в сборках ffmpeg без libdav1d (Windows) AV1 читается только запасным декодером, без него поток пустой и экспорт падает
const av1 = join(dir, 'smoke-av1.mp4')
const genAv1 = spawnSync(FFMPEG, [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30',
  '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=44100',
  '-t', '3', '-c:v', 'libaom-av1', '-cpu-used', '8', '-crf', '45', '-b:v', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', av1
], { encoding: 'utf8' })
if (genAv1.status !== 0) {
  failures.push(`av1: не удалось сделать тестовый файл: ${genAv1.stderr}`)
} else {
  const x = run('av1-export', { TS_SELFTEST: av1, TS_EXPORT: '1', TS_RENDER_DIR: dir })
  if (x?.exportError) failures.push(`av1-export: ${x.exportError}`)
  else if (x?.exported) {
    const p = JSON.parse(spawnSync(FFPROBE, ['-v', 'error', '-count_frames', '-print_format', 'json', '-show_streams', x.exported.path], { encoding: 'utf8' }).stdout)
    const v = p.streams.find((s) => s.codec_type === 'video')
    const a = p.streams.find((s) => s.codec_type === 'audio')
    console.log(`  av1-export: ${v?.codec_name} кадров ${v?.nb_read_frames} звук ${a ? a.codec_name : 'нет'}`)
    if (!v || Number(v.nb_read_frames) < 80) failures.push(`av1-export: кадров ${v?.nb_read_frames}, ожидалось около 90`)
    if (!a) failures.push('av1-export: нет звука')
  } else failures.push('av1-export: нет результата')
}

rmSync(dir, { recursive: true, force: true })
if (failures.length) {
  console.error('ПРОВАЛ:\n' + failures.join('\n'))
  process.exit(1)
}
console.log('Дымовой тест собранного приложения пройден')
