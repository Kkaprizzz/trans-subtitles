import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFontInfo } from './fontInfo.ts'

// свой шрифт пользователя: имя семейства и метрики из файла — те же, что насчитал fontTools при сборке шрифтов
const metrics = JSON.parse(readFileSync(new URL('../../resources/fonts/metrics.json', import.meta.url), 'utf8'))
for (const [file, id, w] of [['Montserrat-800.ttf', 'montserrat', 800], ['Spectral-600.ttf', 'spectral', 600], ['IBMPlexSans-400.ttf', 'plex', 400]]) {
  const info = await readFontInfo(fileURLToPath(new URL(`../../resources/fonts/${file}`, import.meta.url)))
  assert.ok(info, file)
  assert.equal(info.family, metrics[id].family, `${file}: семейство`)
  assert.equal(info.weight, w, `${file}: насыщенность`)
  assert.deepEqual(info.metrics, metrics[id].weights[String(w)], `${file}: метрики`)
}
// не шрифт и WOFF2 — null (экспорт тогда скажет понятную ошибку)
const dir = mkdtempSync(join(tmpdir(), 'fi-'))
writeFileSync(join(dir, 'x.woff2'), Buffer.from('wOF2' + 'x'.repeat(40)))
assert.equal(await readFontInfo(join(dir, 'x.woff2')), null)
assert.equal(await readFontInfo(join(dir, 'нет.ttf')), null)
console.log('fontInfo: ok')
