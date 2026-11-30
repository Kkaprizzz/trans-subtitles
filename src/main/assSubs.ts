/**
 * Слой субтитров в ASS: раскладку меряет страница подписей (тем же кодом caption.ts, что предпросмотр), ASS собирает
 * shared/ass.ts. Шрифты субтитров — статические TTF в resources/fonts (libass берёт файл по семейству и насыщенности).
 */
import { app } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildAss, type AssFont, type FontMetrics, type PhraseLayout } from '../shared/ass'
import { fontById, nearestWeight } from '../shared/fonts'
import { buildPhrases, type SubtitleStyle } from '../shared/timeline'
import type { Word } from '../shared/types'
import { captionPageLayout } from './render'

/** Папка шрифтов субтитров (в сборке — рядом с приложением, в разработке — в проекте). */
export function subtitleFontsDir(): string {
  const packaged = join(process.resourcesPath ?? '', 'fonts')
  return existsSync(join(packaged, 'metrics.json')) ? packaged : join(app.getAppPath(), 'resources', 'fonts')
}

type MetricsFile = Record<string, { family: string; weights: Record<string, FontMetrics> }>
let metricsCache: MetricsFile | null = null

/** Семейство, насыщенность и метрики встроенного шрифта стиля. */
export function builtinAssFont(style: Pick<SubtitleStyle, 'font' | 'weight'>): AssFont {
  metricsCache ??= JSON.parse(readFileSync(join(subtitleFontsDir(), 'metrics.json'), 'utf8')) as MetricsFile
  const def = fontById(style.font)
  const entry = metricsCache[def.id] ?? metricsCache['montserrat']
  const weight = nearestWeight(def, style.weight)
  const metrics = entry.weights[String(weight)] ?? Object.values(entry.weights)[0]
  return { family: entry.family, weight, metrics }
}

export interface AssLayerRequest {
  words: Word[]
  style: SubtitleStyle
  W: number
  H: number
  fps: number
  duration: number
}

/** Собрать ASS слоя и записать в outPath. */
export async function writeAssLayer(req: AssLayerRequest, outPath: string, font: AssFont = builtinAssFont(req.style)): Promise<void> {
  const layouts: PhraseLayout[] = await captionPageLayout(req.words, req.style, req.W, req.H)
  const phrases = buildPhrases(req.words, req.style)
  await writeFile(outPath, buildAss({ words: req.words, phrases, layouts, style: req.style, W: req.W, H: req.H, fps: req.fps, duration: req.duration, font }), 'utf8')
}
