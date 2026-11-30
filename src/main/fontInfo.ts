/**
 * Имя семейства и вертикальные метрики из файла шрифта TTF/OTF (свой шрифт пользователя для субтитров):
 * libass выбирает шрифт по имени семейства, а метрики нужны генератору ASS (shared/ass.ts, fontFit).
 */
import { readFile } from 'node:fs/promises'
import type { FontMetrics } from '../shared/ass'

export interface FontFileInfo {
  family: string
  weight: number
  metrics: FontMetrics
}

/** Разбор таблиц sfnt; null — не TTF/OTF или файл повреждён. */
export async function readFontInfo(path: string): Promise<FontFileInfo | null> {
  let b: Buffer
  try {
    b = await readFile(path)
  } catch {
    return null
  }
  if (b.length < 12) return null
  const tag = b.toString('latin1', 0, 4)
  if (!['\u0000\u0001\u0000\u0000', 'OTTO', 'true'].includes(tag)) return null
  const tables = new Map<string, { off: number; len: number }>()
  const n = b.readUInt16BE(4)
  for (let i = 0; i < n; i++) {
    const r = 12 + i * 16
    if (r + 16 > b.length) return null
    tables.set(b.toString('latin1', r, r + 4), { off: b.readUInt32BE(r + 8), len: b.readUInt32BE(r + 12) })
  }
  const head = tables.get('head')
  const hhea = tables.get('hhea')
  const os2 = tables.get('OS/2')
  const name = tables.get('name')
  if (!head || !hhea || !os2 || !name) return null
  try {
    const upm = b.readUInt16BE(head.off + 18)
    const fsSelection = b.readUInt16BE(os2.off + 62)
    const useTypo = (fsSelection & (1 << 7)) !== 0
    const metrics: FontMetrics = {
      upm,
      winAscent: b.readUInt16BE(os2.off + 74),
      winDescent: b.readUInt16BE(os2.off + 76),
      ascender: useTypo ? b.readInt16BE(os2.off + 68) : b.readInt16BE(hhea.off + 4),
      descender: useTypo ? b.readInt16BE(os2.off + 70) : b.readInt16BE(hhea.off + 6)
    }
    const weight = b.readUInt16BE(os2.off + 4)
    // имя: типографское семейство (16), иначе обычное (1); Windows Unicode (UTF-16BE), иначе Mac Roman
    const count = b.readUInt16BE(name.off + 2)
    const strings = name.off + b.readUInt16BE(name.off + 4)
    const found: Record<number, string> = {}
    for (let i = 0; i < count; i++) {
      const r = name.off + 6 + i * 12
      const platform = b.readUInt16BE(r)
      const id = b.readUInt16BE(r + 6)
      if (id !== 1 && id !== 16) continue
      const len = b.readUInt16BE(r + 8)
      const off = strings + b.readUInt16BE(r + 10)
      let s = ''
      if (platform === 3 || platform === 0) {
        for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(b.readUInt16BE(off + k))
      } else if (platform === 1) s = b.toString('latin1', off, off + len)
      if (s && (!found[id] || platform === 3)) found[id] = s
    }
    const family = found[16] ?? found[1]
    if (!family) return null
    return { family, weight, metrics }
  } catch {
    return null
  }
}
