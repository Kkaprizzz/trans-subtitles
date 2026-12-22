// Подпись не висит за краем куска субтитров («Задержка в конце» 0,35 с показывала слово над пустым местом), а на стыке впритык не мигает.
import assert from 'node:assert/strict'
import test from 'node:test'
import { addMedia, addSubtitles, applyRecognized, insertMedia, moveItem, newProject, splitAt, subtitleLayers } from './project.ts'
import { buildPhrases, captionAt, normalizeStyle } from './timeline.ts'
import { buildAss } from './ass.ts'

const word = (text, start, end) => ({ id: 0, text, start, end })
// случай от кента: «письмо в» кончается у самого края куска, дальше на дорожке пусто
const base = () => {
  let p = addMedia(newProject('T'), { path: '/a.mp4', name: 'a', duration: 20, hasVideo: true, hasAudio: true, width: 1280, height: 720, fps: 25, needsPreview: false }).p
  const m = p.media[0].id
  p = insertMedia(p, m, 0).p
  p = applyRecognized(p, m, 0, 20, [word('приходит', 4, 4.4), word('письмо', 4.4, 4.7), word('в', 4.72, 4.8), word('банк', 5, 5.4), word('утром', 5.4, 5.9)])
  p = splitAt(p, 4.9)
  return addSubtitles(p, p.items.filter((i) => i.kind === 'media').map((i) => i.id))
}
const shown = (p, style, t) => {
  const { words } = subtitleLayers(p)[0]
  const phrases = buildPhrases(words, style)
  const st = captionAt(words, phrases, style, t)
  return st ? words.slice(phrases[st.phrase].first, phrases[st.phrase].last + 1).map((w) => w.text).join(' ') : null
}
const word1 = normalizeStyle({ mode: 'word' })
const group = normalizeStyle({ mode: 'highlight', maxWords: 5, pauseBreak: 0.5 })

test('впритык: задержка работает через стык', () => {
  const p = base()
  assert.equal(shown(p, word1, 4.95), 'в')
  assert.equal(shown(p, group, 4.95), 'приходит письмо в банк утром')
  assert.equal(shown(p, word1, 6.2), 'утром', 'внутри куска задержка прежняя')
  assert.equal(shown(p, word1, 6.3), null)
})

test('за краем куска пусто: подписи нет ни в одном режиме', () => {
  let p = base()
  const right = p.items.find((i) => i.kind === 'media' && i.start > 4)
  p = moveItem(p, right.id, right.trackId, 5.2)
  assert.equal(shown(p, word1, 4.85), 'в', 'до края куска держится')
  assert.equal(shown(p, word1, 4.9), null)
  assert.equal(shown(p, word1, 5.1), null)
  // дырка 0,3 с короче паузы, рвущей фразу: раньше фраза склеивалась через дырку и висела над ней
  assert.equal(shown(p, group, 4.85), 'приходит письмо в')
  assert.equal(shown(p, group, 5.1), null)
  assert.equal(shown(p, group, 5.35), 'банк утром')
})

test('экспорт: события ASS кончаются на краю куска', () => {
  let p = base()
  const right = p.items.find((i) => i.kind === 'media' && i.start > 4)
  p = moveItem(p, right.id, right.trackId, 8)
  const layer = subtitleLayers(p)[0]
  const phrases = buildPhrases(layer.words, word1)
  const layouts = phrases.map((ph) => ({ fontPx: 96, cx: 540, cy: 960, plate: null, words: [{ idx: ph.first, text: layer.words[ph.first].text, x: 540, y: 960, w: 100, h: 90 }] }))
  const font = { family: 'T', weight: 800, metrics: { upm: 1000, ascender: 900, descender: -250, winAscent: 900, winDescent: 250 } }
  const ass = buildAss({ words: layer.words, phrases, layouts, style: word1, W: 1080, H: 1920, fps: 25, duration: layer.end, font })
  const ends = ass.split('\n').filter((l) => l.startsWith('Dialogue') && l.endsWith('}в')).map((l) => Number(l.split(',')[2].split(':')[2]))
  assert.ok(ends.length > 0)
  assert.ok(Math.max(...ends) <= 4.9 + 0.02, `последнее «в» до ${Math.max(...ends)}`)
})
