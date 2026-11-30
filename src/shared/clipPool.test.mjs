import assert from 'node:assert/strict'
import { canStartClip, clipsLabel, CLIP_JOB_MB } from './clipPool.ts'

assert.ok(canStartClip(0, 1, 100), 'первый клип — всегда, даже при нехватке памяти')
assert.ok(!canStartClip(1, 1, 99999), 'по умолчанию по одному')
assert.ok(canStartClip(1, 3, CLIP_JOB_MB))
assert.ok(!canStartClip(1, 3, CLIP_JOB_MB - 1), 'не хватает памяти — ждём')
assert.ok(!canStartClip(3, 3, 99999), 'предел')
assert.equal(clipsLabel(5, 12, 3, 0), 'Клипы: готово 5 из 12 · 3 в работе')
assert.equal(clipsLabel(12, 12, 0, 1), 'Клипы: готово 12 из 12 · не вышло 1')
console.log('clipPool: ok')
