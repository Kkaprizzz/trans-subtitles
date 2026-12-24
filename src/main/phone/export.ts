/**
 * Ролик режима «Телефон»: скрытое окно рисует экран айфона кадр за кадром, ffmpeg кодирует и подкладывает звук. Звуки
 * сведены заранее: каждый щелчок стоит на своём отсчёте, поэтому с картинкой не расходится.
 */
import { spawn } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARK, PHONE, readMark, SOUND_GAIN, soundLevel, type PhoneScenario, type SoundName } from '../../shared/phone'
import type { ProgressEvent } from '../../shared/types'
import { writeExportLog } from '../exportLog'
import { FFMPEG } from '../paths'
import { withRenderPage, type CancelToken } from '../render'
import { writeOutput } from '../safeOutput'
import { phoneDir } from './dirs'
import { kitReady } from './kit'

const RATE = 48000

/** Отсчёты из wav (float, моно): ищем кусок data, заголовок у ffmpeg бывает разной длины. */
function samples(wav: Buffer): Float32Array {
  let at = 12
  while (at + 8 <= wav.length) {
    const size = wav.readUInt32LE(at + 4)
    if (wav.toString('latin1', at, at + 4) === 'data') {
      const part = wav.subarray(at + 8, Math.min(wav.length, at + 8 + size))
      const out = new Float32Array(Math.floor(part.length / 4))
      for (let i = 0; i < out.length; i++) out[i] = part.readFloatLE(i * 4)
      return out
    }
    at += 8 + size + (size % 2)
  }
  return new Float32Array(0)
}

async function mixSounds(sounds: Array<[SoundName, number]>, duration: number): Promise<Buffer> {
  const bank = {} as Record<SoundName, Float32Array>
  for (const n of Object.keys(SOUND_GAIN) as SoundName[]) bank[n] = samples(await readFile(phoneDir('kit', 'sound', `${n}.wav`)))
  const mix = new Float32Array(Math.ceil(duration * RATE))
  sounds.forEach(([name, at], i) => {
    const d = bank[name]
    const g = soundLevel(name, i)
    const from = Math.round(at * RATE)
    for (let k = 0; k < d.length && from + k < mix.length; k++) mix[from + k] += d[k] * g
  })
  for (let k = 0; k < mix.length; k++) mix[k] = Math.max(-0.95, Math.min(0.95, mix[k]))
  return Buffer.from(mix.buffer)
}

export async function exportPhone(sc: PhoneScenario, out: string, emit: (e: ProgressEvent) => void, token: CancelToken): Promise<{ path: string; seconds: number }> {
  if (!(await kitReady())) throw new Error('Не стоит шрифт Apple: открой режим «Телефон» и дождись загрузки')
  const started = Date.now()
  const stop = (): void => {
    if (token.cancelled) throw new Error('Отменено')
  }
  emit({ stage: 'render', value: 0, label: 'Собираю экран' })
  const audio = join(tmpdir(), `bobina-phone-${process.pid}-${started}.f32`)
  const { w, h, scale, outW, outH, fps } = PHONE
  const W = w * scale
  const H = h * scale
  try {
    const r = await writeOutput(out, (tmp) =>
      withRenderPage('phone.html', { w: W, h: H }, async (wc) => {
        const info = (await wc.executeJavaScript(`window.__phoneInit(${JSON.stringify(sc)})`)) as { frames: number; duration: number; sounds: Array<[SoundName, number]>; missing: string[] }
        if (info.missing.length) throw new Error(`Не скачалось: ${info.missing.slice(0, 4).join(', ')}. Проверь интернет и попробуй ещё раз`)
        if (info.frames >= 1 << MARK.bits) throw new Error('Ролик длиннее 18 минут: раздели сценарий')
        stop()
        if (sc.sound) await writeFile(audio, await mixSounds(info.sounds, info.frames / fps))
        const args = [
          '-hide_banner', '-loglevel', 'error', '-y',
          '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${W}x${H}`, '-r', String(fps), '-i', 'pipe:0',
          ...(sc.sound ? ['-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', audio] : []),
          '-vf', `crop=${outW}:${outH}:0:0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
          ...(sc.sound ? ['-c:a', 'aac', '-b:a', '192k'] : []),
          '-movflags', '+faststart', tmp
        ]
        const ff = spawn(FFMPEG, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
        let err = ''
        let dead = false
        ff.stderr.on('data', (d) => (err += d))
        ff.stdin.on('error', () => undefined)
        const done = new Promise<void>((resolve, reject) => {
          ff.on('error', reject)
          ff.on('close', (code) => {
            dead = true
            if (code === 0) resolve()
            else reject(new Error(err.trim().split('\n').pop() || `ffmpeg завершился с кодом ${code}`))
          })
        })
        done.catch(() => undefined)
        let frame: Buffer | null = null
        try {
          for (let n = 0; n < info.frames; n++) {
            stop()
            if (dead) break
            frame = (await grab(wc, n, W, H, !frame)) ?? frame
            if (!frame) throw new Error('Chromium не отдал первый кадр')
            if (!ff.stdin.write(frame)) await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), done])
            if (n % 6 === 0) {
              const left = n > 30 ? Math.round(((Date.now() - started) / 1000 / n) * (info.frames - n)) : 0
              emit({ stage: 'render', value: n / info.frames, label: left ? `Рисую ролик, ещё ${left} с` : 'Рисую ролик' })
            }
          }
          ff.stdin.end()
          await done
        } catch (e) {
          if (!token.cancelled) await writeExportLog({ title: 'Экспорт телефона', error: e instanceof Error ? e.message : String(e), args, stderr: err, inputs: [], settings: `${W}×${H}, ${fps} к/с, кадров ${info.frames}` })
          // на обычный сигнал ffmpeg сперва дочитывает вход, а он открыт: ждать пришлось бы вечно. Дождаться выхода нужно: файл занят (Windows)
          if (!dead) {
            ff.stdin.destroy()
            ff.kill('SIGKILL')
          }
          await done.catch(() => undefined)
          throw e
        }
      })
    )
    emit({ stage: 'render', value: 1, label: 'Готово' })
    return { path: r.path, seconds: (Date.now() - started) / 1000 }
  } finally {
    await rm(audio, { force: true })
  }
}

/** Кадр n пикселями BGRA; null — не отличается от прошлого. Снимок чужого кадра (окно не успело) и пустой снимок не берём, ждём свой. */
async function grab(wc: Electron.WebContents, n: number, W: number, H: number, first: boolean): Promise<Buffer | null> {
  if (!(await wc.executeJavaScript(`window.__phoneFrame(${n}, ${first})`))) return null
  let size = ''
  for (let attempt = 0; attempt < 60; attempt++) {
    const img = await wc.capturePage().catch(() => null)
    if (img && !img.isEmpty()) {
      const data = img.toBitmap()
      size = `${img.getSize().width}×${img.getSize().height}`
      if (data.length === W * H * 4 && readMark(data, W) === n + 1) return data
    }
    await new Promise((r) => setTimeout(r, Math.min(80, 4 * (attempt + 1))))
    // окно замерло на старом кадре: просим нарисовать этот же ещё раз
    if (attempt % 10 === 9) await wc.executeJavaScript(`window.__phoneFrame(${n}, true)`)
  }
  throw new Error(`Chromium не отдал кадр ${n}${size && size !== `${W}×${H}` ? `: снимок ${size} вместо ${W}×${H}` : ''}`)
}
