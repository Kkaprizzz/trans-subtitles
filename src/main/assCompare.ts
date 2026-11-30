/**
 * Стенд сравнения: те же подписи старым способом (снимок страницы подписей) и новым (ASS в libass) — рядом и с картой разницы.
 * Только для разработки: TS_ASS_COMPARE=<папка> — пишет по картинке на пресет и выходит.
 */
import { app, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PRESETS } from '../shared/stylePresets'
import { buildPhrases, DEFAULT_STYLE, normalizeStyle, type SubtitleStyle } from '../shared/timeline'
import type { Word } from '../shared/types'
import { subtitleFontsDir, writeAssLayer } from './assSubs'
import { FFMPEG } from './paths'
import { openCaptionFrames } from './render'

const W = 1080
const H = 1920
const FPS = 30
const BG = '#3A4A5A'
const TEXT = 'Знаешь, когда я впервые приехал в этот город, всё казалось огромным и чужим. Потом привык, и стало хорошо.'

const run = (args: string[]): Promise<void> =>
  new Promise((resolve, reject) => execFile(FFMPEG, args, { maxBuffer: 1 << 24 }, (e, _o, err) => (e ? reject(new Error(String(err).slice(-600))) : resolve())))

/** Путь для фильтра ffmpeg: в кавычках, двоеточия и кавычки экранируются. */
const fpath = (p: string): string => `'${p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`

export async function runAssCompare(outDir: string): Promise<void> {
  await mkdir(outDir, { recursive: true })
  const words: Word[] = TEXT.split(' ').map((text, id) => ({ id, text, start: 0.3 + id * 0.42, end: 0.3 + id * 0.42 + 0.36 }))
  const duration = words.at(-1)!.end + 1
  const cases: Array<{ id: string; style: SubtitleStyle }> = [
    ...PRESETS.map((p) => ({ id: p.id, style: normalizeStyle({ ...DEFAULT_STYLE, ...p.style }) })),
    { id: 'typewriter', style: normalizeStyle({ ...DEFAULT_STYLE, mode: 'typewriter', maxWords: 4 }) }
  ]
  const fonts = subtitleFontsDir()
  for (const c of cases) {
    const phrases = buildPhrases(words, c.style)
    const p1 = phrases[1] ?? phrases[0]
    const second = words[p1.first + 1] ?? words[p1.first]
    const times = [
      { id: 'enter', t: p1.start + c.style.enterDur * 0.4 },
      { id: 'pop', t: second.start + c.style.enterDur * 0.5 },
      { id: 'still', t: second.start + 0.3 }
    ]
    const ass = join(outDir, `${c.id}.ass`)
    await writeAssLayer({ words, style: c.style, W, H, fps: FPS, duration }, ass)
    const frames = await openCaptionFrames(words, c.style, W, H, BG)
    const rows: string[] = []
    for (const tm of times) {
      const n = Math.round(tm.t * FPS)
      const t = n / FPS
      const oldPng = join(outDir, `${c.id}-${tm.id}-old.png`)
      const newPng = join(outDir, `${c.id}-${tm.id}-new.png`)
      const buf = await frames.frame(t)
      await writeFile(oldPng, nativeImage.createFromBitmap(buf, { width: W, height: H }).toPNG())
      await run([
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', `color=c=0x${BG.slice(1)}:s=${W}x${H}:r=${FPS}:d=${duration.toFixed(2)},format=rgb24`,
        '-vf', `ass=filename=${fpath(ass)}:fontsdir=${fpath(fonts)},select=eq(n\\,${n})`,
        '-frames:v', '1', newPng
      ])
      // полоса с подписью: старое | новое | разница ×4
      const y = Math.max(0, Math.round((c.style.posY / 100) * H - 420))
      const row = join(outDir, `${c.id}-${tm.id}-row.png`)
      await run([
        '-hide_banner', '-loglevel', 'error', '-y', '-i', oldPng, '-i', newPng,
        '-filter_complex',
        `[0:v]format=rgb24,crop=${W}:840:0:${y},split[a][a2];[1:v]format=rgb24,crop=${W}:840:0:${y},split[b][b2];[a2][b2]blend=all_mode=difference,lutrgb=r=val*4:g=val*4:b=val*4[d];[a][b][d]hstack=3,scale=iw/2:-1`,
        row
      ])
      rows.push(row)
    }
    await run(['-hide_banner', '-loglevel', 'error', '-y', ...rows.flatMap((r) => ['-i', r]), '-filter_complex', `${rows.map((_, i) => `[${i}:v]`).join('')}vstack=${rows.length}`, join(outDir, `${c.id}.png`)])
    console.log(`ASS-сравнение: ${c.id} готово`)
  }
}

export function startAssCompare(outDir: string): void {
  void runAssCompare(outDir)
    .catch((e) => console.error('ASS-сравнение упало:', e))
    .finally(() => app.quit())
}
