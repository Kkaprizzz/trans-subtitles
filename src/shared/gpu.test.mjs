import assert from 'node:assert/strict'
import { apiOrder, encoderSummary, externalEncodeArgs, gpuProbeArgs, gpuVideoArgs, vendorName } from './gpu.ts'
import { buildExport } from './exportGraph.ts'
import { addMedia, insertMedia, newProject } from './project.ts'

// --- порядок проверки
assert.deepEqual(apiOrder('win32'), ['nvenc', 'amf', 'qsv'])
assert.deepEqual(apiOrder('linux'), ['nvenc', 'vaapi', 'qsv'])
assert.deepEqual(apiOrder('darwin'), [])
assert.equal(vendorName(0x10de), 'NVIDIA')
assert.equal(vendorName(0x1002), 'AMD')
assert.equal(vendorName(0x8086), 'Intel')

// --- качество NVENC откалибровано по SSIM против x264 crf 16/20/25
const cq = (q) => gpuVideoArgs({ api: 'nvenc' }, q).video[gpuVideoArgs({ api: 'nvenc' }, q).video.indexOf('-cq') + 1]
assert.deepEqual(['high', 'medium', 'small'].map(cq), ['19', '24', '28'])
assert.ok(gpuVideoArgs({ api: 'nvenc' }, 'medium').video.includes('h264_nvenc'))
// VAAPI: устройство до входов, загрузка кадров в карту перед кодеком
const va = gpuVideoArgs({ api: 'vaapi', device: '/dev/dri/renderD129' }, 'high')
assert.deepEqual(va.pre, ['-vaapi_device', '/dev/dri/renderD129'])
assert.deepEqual(va.video.slice(0, 2), ['-vf', 'format=nv12,hwupload'])
for (const api of ['nvenc', 'amf', 'qsv', 'vaapi']) assert.equal(gpuVideoArgs({ api }, 'small').video.filter((x) => x === '-c:v').length, 1, `${api}: один кодек`)

// --- пробное кодирование: в null, без файла
const probe = gpuProbeArgs({ api: 'nvenc' })
assert.deepEqual(probe.slice(-3), ['-f', 'null', '-'])
assert.ok(probe.includes('lavfi'))

// --- системный ffmpeg на Linux: читает nut из stdin, пишет MP4 с прогрессом
const ext = externalEncodeArgs({ api: 'nvenc' }, 'medium', '/o.mp4')
assert.deepEqual(ext.slice(ext.indexOf('-f'), ext.indexOf('-f') + 4), ['-f', 'nut', '-i', 'pipe:0'])
assert.ok(ext.includes('-progress') && ext.at(-1) === '/o.mp4' && ext.includes('aac') && ext.includes('+faststart'))

// --- строка «на чём пойдёт»
const base = { mode: 'auto', checking: false, encoder: null, failed: false, cards: [], av1Gpu: null, note: null }
assert.equal(encoderSummary(null), 'проверяю…')
assert.match(encoderSummary({ ...base, mode: 'off' }), /выключена/)
assert.match(encoderSummary({ ...base, checking: true }), /проверяю/)
assert.equal(encoderSummary({ ...base, encoder: { api: 'nvenc', card: 'NVIDIA GeForce RTX 2050' } }), 'NVIDIA GeForce RTX 2050 · NVENC')
assert.match(encoderSummary({ ...base, encoder: { api: 'nvenc', card: 'X' }, failed: true }), /сбой/)
assert.match(encoderSummary({ ...base, note: 'видеокарта не найдена' }), /^процессор \(видеокарта не найдена\)$/)

// --- граф экспорта
let p = newProject('T')
const m = addMedia(p, { path: '/a.mp4', name: 'a', duration: 10, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false, videoCodec: 'av1' })
p = insertMedia(m.p, m.id, 0).p
const opts = { W: 1280, H: 720, fps: 25, format: 'h264', quality: 'medium', subLayers: [] }
const cpu = buildExport(p, opts, '/o.mp4').args
assert.ok(cpu.includes('libx264') && cpu.includes('-progress') && cpu.at(-1) === '/o.mp4', 'по умолчанию — процессор, как раньше')
// видеокарта тем же ffmpeg (Windows): кодек вместо libx264, звук и faststart на месте
const g = buildExport(p, { ...opts, gpu: gpuVideoArgs({ api: 'nvenc' }, 'medium') }, '/o.mp4').args
assert.ok(g.includes('h264_nvenc') && !g.includes('libx264') && g.includes('aac') && g.includes('+faststart'))
// выдача кадров по каналу (Linux): без сжатия, без прогресса (он у кодировщика), без имени файла
const raw = buildExport(p, { ...opts, pipeRaw: true }, '/o.mp4').args
assert.deepEqual(raw.slice(-3), ['-f', 'nut', 'pipe:1'])
assert.ok(raw.includes('rawvideo') && raw.includes('pcm_s16le') && !raw.includes('-progress') && !raw.includes('/o.mp4') && !raw.includes('libx264'))
// AV1: видеокартой (d3d11va) важнее запасного декодера
const hw = buildExport(p, { ...opts, av1Args: ['-hwaccel', 'd3d11va'], av1Decoder: 'libaom-av1' }, '/o.mp4').args
assert.deepEqual(hw.slice(hw.indexOf('/a.mp4') - 3, hw.indexOf('/a.mp4')), ['-hwaccel', 'd3d11va', '-i'])
const lib = buildExport(p, { ...opts, av1Decoder: 'libaom-av1' }, '/o.mp4').args
assert.deepEqual(lib.slice(lib.indexOf('/a.mp4') - 3, lib.indexOf('/a.mp4')), ['-c:v', 'libaom-av1', '-i'], 'старый путь не сломан')
// ProRes видеокарта не трогает
const pr = buildExport(p, { ...opts, format: 'prores422', gpu: gpuVideoArgs({ api: 'nvenc' }, 'medium'), pipeRaw: true }, '/o.mov').args
assert.ok(pr.includes('prores_ks') && !pr.includes('h264_nvenc') && pr.at(-1) === '/o.mov')

console.log('gpu: ok')
