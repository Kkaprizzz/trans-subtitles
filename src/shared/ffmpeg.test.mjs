import assert from 'node:assert/strict'
import { AV1_FALLBACK, EXPORT_LOG_STDERR_MAX, ffmpegErrorText, formatExportLog, lastProgressBlock, needsAv1Fallback } from './ffmpeg.ts'
import { buildExport } from './exportGraph.ts'
import { addMedia, insertMedia, newProject, setTrack } from './project.ts'

// --- нужен ли запасной декодер AV1: по выводу `ffmpeg -decoders`
const withDav1d = ' V..... libdav1d             dav1d AV1 decoder by VideoLAN (codec av1)\n V....D libaom-av1           libaom AV1 (codec av1)\n V....D av1                  Alliance for Open Media AV1\n'
const gyan = ' V....D libaom-av1           libaom AV1 (codec av1)\n V....D av1                  Alliance for Open Media AV1\n VFS... h264                 H.264\n'
const nothing = ' V....D av1                  Alliance for Open Media AV1\n'
assert.equal(needsAv1Fallback(withDav1d), false, 'есть libdav1d — всё как обычно (Linux)')
assert.equal(needsAv1Fallback(gyan), true, 'нет libdav1d, есть libaom — запасной декодер (Windows)')
assert.equal(needsAv1Fallback(nothing), false, 'нет и libaom — переключаться некуда')
assert.equal(needsAv1Fallback(''), false)
assert.equal(AV1_FALLBACK, 'libaom-av1')

// --- текст ошибки: причина, а не только «ничего не записано»
const real = [
  'Input #0, mov,mp4, from "podcast.mp4":',
  '[av1 @ 0000019b] Your platform doesn\'t support hardware accelerated AV1 decoding.',
  '[av1 @ 0000019b] Failed to get pixel format.',
  '[vist#0:0/av1 @ 0000019c] Decoding error: Function not implemented',
  '[out#0/mp4 @ 000000cd063ec080] Nothing was written into output file, because at least one of its streams received no packets.',
  'Conversion failed!'
].join('\n')
assert.equal(
  ffmpegErrorText(real),
  'Failed to get pixel format. · Decoding error: Function not implemented',
  'две последние причины, служебные «Nothing was written» и «Conversion failed» убраны, приставки [фильтр @ 0x…] срезаны'
)
assert.equal(ffmpegErrorText(real, 1), 'Decoding error: Function not implemented')
assert.equal(ffmpegErrorText('Conversion failed!'), 'Conversion failed!', 'кроме служебной строки ничего нет — показываем её')
assert.equal(ffmpegErrorText(''), 'неизвестная ошибка')
assert.equal(ffmpegErrorText('  \n\nУ файла нет звука\n'), 'У файла нет звука')

// --- в команде экспорта запасной декодер стоит только перед входами AV1, где картинка нужна
const V = (path, extra = {}) => ({ path, name: path, duration: 20, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false, ...extra })
const build = (p, av1Decoder) => buildExport(p, { W: 1080, H: 1920, fps: 30, format: 'h264', quality: 'small', subLayers: [], av1Decoder }, '/o.mp4').args
const inputArgs = (args, path) => {
  const i = args.indexOf(path)
  assert.ok(i > 0 && args[i - 1] === '-i', `вход ${path} найден`)
  // параметры этого входа: от предыдущего «-i» (или начала) до его собственного «-i»
  const prev = args.lastIndexOf('-i', i - 2)
  return args.slice(prev + 2, i - 1)
}
let p = newProject('t')
const a = addMedia(p, V('/av1.mp4', { videoCodec: 'av1' }))
const b = addMedia(a.p, V('/h264.mp4', { videoCodec: 'h264' }))
p = insertMedia(insertMedia(b.p, a.id, 0).p, b.id, 20).p
const on = build(p, AV1_FALLBACK)
assert.deepEqual(inputArgs(on, '/av1.mp4').slice(-2), ['-c:v', 'libaom-av1'], 'AV1: запасной декодер перед -i')
assert.ok(!inputArgs(on, '/h264.mp4').includes('-c:v'), 'H.264 читается как обычно')
const off = build(p)
assert.ok(!off.includes('libaom-av1'), 'без опции (Linux, есть dav1d) команда прежняя')
// AV1 без картинки на экране (дорожка скрыта) декодировать незачем: звук идёт из другого потока
const hiddenTrack = p.items.find((i) => i.mediaId === a.id).trackId
const hidden = setTrack(p, hiddenTrack, { hidden: true })
assert.ok(!build(hidden, AV1_FALLBACK).includes('libaom-av1'), 'скрытая дорожка: видео не нужно — декодер не навязываем')
// у файла в проекте кодек не записан — опция его не знает, команда прежняя (кодеки дописывает экспорт перед сборкой)
const unknown = addMedia(newProject('u'), V('/x.mp4'))
assert.ok(!build(insertMedia(unknown.p, unknown.id, 0).p, AV1_FALLBACK).includes('libaom-av1'))

console.log('ffmpeg.ts: все проверки прошли')

// --- лог сбоя экспорта: есть всё нужное для разбора, длинный вывод обрезается с хвоста
{
  const base = { title: 'Клип 3 из 12', appVersion: '0.5.2', platform: 'win32', osRelease: '10.0.19045', arch: 'x64', cpus: 8, totalMemMB: 8192, freeMemMB: 1500, error: 'ffmpeg: Cannot allocate memory', args: ['-i', 'C:\\Мои видео\\подкаст 4k.mp4', '-filter_complex', '[0:v]scale=1080:1920[o]'], stderr: 'line1\nCannot allocate memory\n', inputs: ['подкаст 4k.mp4 · av1 · 3840x2160 · 3600 с'], settings: '1080x1920 @ 30, h264', when: new Date('2026-11-30T12:00:00Z') }
  const log = formatExportLog(base)
  for (const need of ['Бобина 0.5.2', '2026-11-30T12:00:00.000Z', 'Клип 3 из 12', 'свободно 1500 МБ', 'win32 10.0.19045', 'av1 · 3840x2160', 'Cannot allocate memory']) assert.ok(log.includes(need), `в логе есть «${need}»`)
  assert.ok(log.includes('"C:\\Мои видео\\подкаст 4k.mp4"'), 'путь с пробелом взят в кавычки, чтобы команду можно было повторить')
  assert.ok(log.includes('[0:v]scale=1080:1920[o]') || log.includes('"[0:v]scale=1080:1920[o]"'), 'граф фильтров целиком')
  const big = formatExportLog({ ...base, stderr: 'x'.repeat(EXPORT_LOG_STDERR_MAX + 5000) + 'КОНЕЦ' })
  assert.ok(big.includes('КОНЕЦ') && big.includes('начало обрезано') && big.length < EXPORT_LOG_STDERR_MAX + 3000, 'длинный вывод обрезается, хвост остаётся')
  assert.ok(formatExportLog({ ...base, stderr: '', inputs: [] }).includes('(пусто)'))
  // отмена: свой заголовок и ход экспорта (где стояло)
  const c = formatExportLog({ ...base, cancelled: true, error: 'Отменено пользователем', progress: 'ffmpeg: работал\nprogress=end' })
  assert.ok(c.includes('экспорт отменён') && !c.includes('сбой экспорта') && c.includes('== Ход экспорта ==') && c.includes('progress=end'))
  assert.ok(!log.includes('== Ход экспорта =='), 'без сведений о ходе — без раздела')
}

// --- последний полный отчёт -progress из хвоста вывода
{
  const tail = 'frame=10\nout_time_us=100\nprogress=continue\nframe=20\nout_time_us=200\nprogress=continue\nframe=30\nout_time_us=300\nprogress=end\n'
  assert.equal(lastProgressBlock(tail), 'frame=30\nout_time_us=300\nprogress=end')
  assert.equal(lastProgressBlock('frame=20\nout_time_us=200\nprogress=continue\nframe=21\nout_ti'), 'frame=20\nout_time_us=200\nprogress=continue', 'недописанный блок не берём')
  assert.equal(lastProgressBlock('a=1\nb=2'), 'a=1\nb=2', 'без progress= — строки как есть')
  assert.equal(lastProgressBlock(''), '')
}
