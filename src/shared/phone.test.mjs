import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { buildTimeline, clockAt, copyScenario, dropBlank, emojiCode, graphemes, isEmoji, keyOf, lockDate, makeNft, newStep, nextScenario, nftFile, nftKey, nftModelOnly, nftSlug, parseNftKit, parseNftLink, parseNftPage, premiumText, randomPick, readMark, sampleScenario, sanitizeScenario, starsPrice, starsText, targetsBefore } from './phone.ts'

// --- ссылки и страница NFT
assert.deepEqual(parseNftLink('https://t.me/nft/PlushPepe-1'), { slug: 'PlushPepe', number: 1 })
assert.deepEqual(parseNftLink(' t.me/nft/DurovsCap-100?x=1 '), { slug: 'DurovsCap', number: 100 })
assert.deepEqual(parseNftLink('tg://nft?slug=ChillFlame-322804'), { slug: 'ChillFlame', number: 322804 })
for (const bad of ['', 'https://t.me/durov', 'PlushPepe', 'https://t.me/nft/-1', '../../x-1a']) assert.equal(parseNftLink(bad), null, bad)
assert.equal(nftKey({ slug: 'PlushPepe', number: 1 }), 'plushpepe-1')
const page = `<meta property="og:title" content="Durov&#39;s Cap #100"><radialGradient id="giftGradient" r="1"><stop stop-color="#64695c" offset="0%"></stop><stop stop-color="#4b5241" offset="100%"></stop></radialGradient>
<feFlood id="giftGradienPatternColor" flood-color="#0f120b"></feFlood><image id="giftPattern" width="1" xlink:href="data:image/webp;base64,AA=="></image>
<tr><th>Model</th><td>Tiki &amp; Torch <mark>3%</mark></td></tr><tr><th>Backdrop</th><td>Rifle Green <mark>1.2%</mark></td></tr><tr><th>Symbol</th><td>Pear <mark>0.4%</mark></td></tr>`
const parsed = parseNftPage(page, { slug: 'DurovsCap', number: 100 })
assert.deepEqual(parsed, { nft: { slug: 'DurovsCap', number: 100, title: "Durov's Cap", model: 'Tiki & Torch', backdrop: 'Rifle Green', symbol: 'Pear', inner: '#64695c', outer: '#4b5241', pattern: '#0f120b' }, pattern: 'data:image/webp;base64,AA==', anim: null })
const withAnim = (src) => parseNftPage(`${page}<picture><source type="application/x-tgsticker" srcset="${src}"></picture>`, { slug: 'DurovsCap', number: 100 }).anim
assert.equal(withAnim('https://cdn4.telesco.pe/file/sticker.tgs?token=a&amp;b=1'), 'https://cdn4.telesco.pe/file/sticker.tgs?token=a&b=1')
assert.equal(withAnim('file:///etc/passwd'), null)
assert.equal(parseNftPage('<html></html>', { slug: 'A', number: 1 }), null)
const only = nftModelOnly({ fr: 60, layers: [{ nm: 'Background' }, { nm: 'Gift', ks: { p: 1, s: { a: 0, k: [63, 63, 100] } } }] })
assert.deepEqual(only, { fr: 60, layers: [{ nm: 'Gift', ks: { p: 1, s: { a: 0, k: [100, 100, 100] } } }] })

// --- слова
assert.equal(starsText(1), '1 звезда')
assert.equal(starsText(21, true), '21 звезду')
assert.equal(starsText(12), '12 звёзд')
assert.equal(starsText(1002), '1002 звезды')
assert.equal(starsPrice(100), '1,99 $')
assert.equal(starsPrice(500), '9,99 $')
assert.equal(starsPrice(1), '0,99 $')
assert.equal(premiumText(3), '3 месяца')
assert.equal(premiumText(6), '6 месяцев')
assert.equal(premiumText(12), '1 год')
assert.equal(lockDate('2026-12-24'), 'Четверг, 24 декабря')
assert.equal(clockAt('23:59', 60), '00:00')
assert.equal(clockAt('00:01', -120), '23:59')

// --- знаки и клавиши
assert.deepEqual(graphemes('я👨‍💻🇷🇺❤️'), ['я', '👨‍💻', '🇷🇺', '❤️'])
assert.equal(emojiCode('❤️'), '2764-fe0f')
assert.ok(isEmoji('🎁') && isEmoji('🇷🇺') && isEmoji('1️⃣') && !isEmoji('1') && !isEmoji('я') && !isEmoji('©'))
assert.deepEqual(keyOf('Ё'), { page: 'ru', key: 'е' })
assert.deepEqual(keyOf('W'), { page: 'en', key: 'w' })
assert.deepEqual(keyOf('5'), { page: 'num', key: '5' })
assert.equal(keyOf('🎁'), null)

// --- раскладка
const sc = sampleScenario()
const tl = buildTimeline(sc)
assert.deepEqual(tl.items.map((i) => i.type), ['date', 'in', 'in', 'in', 'out', 'in', 'gift'])
assert.ok(tl.duration > 12 && tl.duration < 20, String(tl.duration))
const out = tl.items.find((i) => i.type === 'out')
assert.deepEqual([out.reacts.length, out.reacts[0].emoji], [1, '❤️'])
assert.equal(tl.items.at(-2).reply, out.key)
assert.deepEqual(tl.keyboard.map((k) => k[1]), [true, false])
assert.equal(tl.presses.length, 'Хочу мишку'.length)
assert.deepEqual(tl.drafts.at(-1), [out.at, ''])
for (const list of [tl.presses.map((p) => p.at), tl.drafts.map((d) => d[0]), tl.keyboard.map((k) => k[0]), tl.sounds.map((s) => s[1])]) assert.deepEqual(list, [...list].sort((a, b) => a - b), 'события по порядку')
assert.deepEqual(buildTimeline(sc), tl, 'раскладка не зависит от случая')
for (const s of sc.steps) assert.ok(tl.spans[s.id][1] > tl.spans[s.id][0])

// закреплённая клавиатура: открыта до начала, шаги клавиатуры не тратят время
const pin = buildTimeline({ ...sc, pinKeyboard: true })
assert.deepEqual(pin.keyboard, [[-10, true]])
assert.ok(pin.duration < tl.duration)

// смена раскладки и возврат к буквам после пробела
const mix = buildTimeline({ ...sc, steps: [{ id: 'a', kind: 'out', pause: 0, text: 'дай 15 ok', reply: null }] })
assert.deepEqual(mix.pages.map((p) => p[1]), ['ru', 'num', 'ru', 'en'])
assert.deepEqual(mix.presses.map((p) => p.key), ['д', 'а', 'й', ' ', '123', '1', '5', ' ', 'globe', 'o', 'k'])

// экран блокировки: первый входящий шаг уже лежит в чате, подарок начинает играть после открытия
const lock = buildTimeline({ ...sc, start: 'lock' })
assert.equal(lock.lock.body, 'Какой подарок хочешь? 🎁')
assert.ok(lock.items[3].at < 0)
const lockGift = buildTimeline({ ...sc, start: 'lock', steps: [newStep('gift', [])] })
assert.ok(lockGift.items.at(-1).at < 0 && lockGift.items.at(-1).play > lockGift.lock.open)
assert.equal(lockGift.lock.body, 'отправил(а) Вам подарок стоимостью ⭐️15')
assert.equal(buildTimeline({ ...sc, start: 'lock', steps: [] }).lock.body, 'Задание дня выполнено 🎉')
// сценарии 0.10.0: про обои iOS 27 и AirPods там ни слова, своя картинка остаётся
const old = sanitizeScenario({ ...sc, start: 'lock', lock: { date: '2026-12-24', wallpaper: 'abc123.jpg' } })
assert.deepEqual(old.lock, { date: '2026-12-24', wallpaper: 'abc123.jpg', paper: 'dark', airpods: false, charge: 78 })
assert.deepEqual(sanitizeScenario({ ...sc, lock: { ...sc.lock, paper: 'copper', airpods: true, charge: 14 } }).lock, { ...sc.lock, paper: 'copper', airpods: true, charge: 14 })
assert.deepEqual(sanitizeScenario({ ...sc, lock: { ...sc.lock, paper: '../x', airpods: 1, charge: 900 } }).lock, { ...sc.lock, charge: 100 })

// пустые шаги и ссылки в никуда в ролик не попадают и времени не занимают
const empty = buildTimeline({ ...sc, past: [], steps: [newStep('nft', []), newStep('in', []), newStep('out', []), { id: 'r', kind: 'react', pause: 1, to: 'нет', emoji: '❤️', from: 'peer' }], hold: 1 })
assert.deepEqual([empty.items.length, empty.duration], [1, 1])
// ответ на сообщение, которое ниже по списку, просто без цитаты
const late = buildTimeline({ ...sc, steps: [{ id: 'a', kind: 'in', pause: 0, text: 'раз', reply: 'b', typing: 0 }, { id: 'b', kind: 'in', pause: 0, text: 'два', reply: 'a', typing: 0 }] })
assert.deepEqual(late.items.slice(-2).map((i) => i.reply), [null, 'a'])
// минута на часах идёт
const long = buildTimeline({ ...sc, steps: [{ id: 'a', kind: 'in', pause: 59, text: 'раз', reply: null, typing: 2 }] })
assert.equal(long.items.at(-1).time, '20:15')

// --- метка кадра в крайнем столбце
const px = new Uint8Array(3 * 128 * 4)
for (let i = 0; i < 16; i++) if ((1234 >> i) & 1) for (let y = i * 8; y < i * 8 + 8; y++) px.fill(255, (y * 3 + 2) * 4, (y * 3 + 2) * 4 + 4)
assert.equal(readMark(px, 3), 1234)

// --- цели, копия, новый
assert.deepEqual(targetsBefore(sc, 2).map((x) => x.side), ['peer', 'peer', 'peer', 'me'])
const copy = copyScenario(sc, 'Копия')
assert.ok(copy.id !== sc.id && copy.steps[1].id !== sc.steps[1].id)
assert.equal(copy.steps[3].to, copy.steps[1].id)
assert.equal(copy.steps[4].reply, copy.steps[1].id)
assert.equal(nextScenario({ ...sc, theme: 'dark' }, 'Новый').theme, 'dark')
assert.equal(newStep('in', [newStep('gift', [])]).pause, 3)
assert.equal(newStep('react', [newStep('in', [])]).from, 'me')

// --- готовые NFT
{
  assert.deepEqual(["Durov's Cap", 'Jack-in-the-Box', 'B-Day Candle'].map(nftSlug), ['durovs-cap', 'jack-in-the-box', 'b-day-candle'])
  const kit = parseNftKit(
    [{ name: 'Rave-1', telegramName: 'Rave' }, { name: 'Alloy', crafted: true }, { name: '???' }, null],
    [{ name: 'Black', hex: { centerColor: '#111111', edgeColor: '#222222', patternColor: '#333333' } }, { name: 'Битый', hex: {} }, { name: 'Bad', hex: { centerColor: 'red' } }],
    [{ name: 'Lion Head' }]
  )
  assert.deepEqual([kit.models.map((m) => m.id), kit.backdrops.map((b) => b.name), kit.symbols.length], [['Alloy', 'Rave-1'], ['Black'], 1])
  assert.equal(parseNftKit([], [], []), null)
  assert.equal(parseNftKit({ error: 'x' }, null, 5), null)
  for (const r of [0, 0.5, 0.999999, 1]) {
    const pick = randomPick(kit, () => r)
    assert.equal(pick.model, 'Rave-1')
    assert.ok(pick.number >= 1 && Number.isInteger(pick.number))
  }
  const nft = makeNft("Durov's Cap", kit, { model: 'Rave-1', backdrop: 'Black', symbol: 'Lion Head', number: 7 }, { model: 'durovs-cap--rave-1', symbol: 'durovs-cap--lion-head' })
  assert.deepEqual([nft.slug, nft.title, nft.model, nft.inner], ['DurovsCap', 'Durov’s Cap', 'Rave', '#111111'])
  assert.deepEqual([nftFile(nft, 'json'), nftFile(nft, 'img')], ['nft/durovs-cap--rave-1.json', 'nft/durovs-cap--lion-head.img'])
  assert.equal(nftFile({ slug: 'PlushPepe', number: 1 }, 'img'), 'nft/plushpepe-1.img')
  const back = (n) => sanitizeScenario(JSON.parse(JSON.stringify({ ...sc, steps: [{ id: 'n', kind: 'nft', pause: 1, link: '', nft: n }] }))).steps[0].nft
  assert.deepEqual(back(nft), nft)
  assert.equal(back({ ...nft, art: { model: '../../x', symbol: 'a' } }).art, undefined)
}

// --- незаполненный этап убирается, заполненный остаётся
{
  const base = nextScenario(sc, 'Пусто')
  assert.deepEqual([base.past, base.steps], [[], []])
  const add = (s) => ({ ...base, past: [{ id: 'p', side: 'peer', text: 'Привет' }], steps: [s] })
  const gone = (s) => dropBlank(add(s), s.id).steps.length === 0
  assert.deepEqual([{ ...newStep('in', []) }, { ...newStep('out', []), text: ' ' }, newStep('nft', []), newStep('react', [])].map(gone), [true, true, true, true])
  assert.deepEqual([{ ...newStep('in', []), text: 'а' }, { ...newStep('nft', []), link: 't.me/nft/A-1' }, { ...newStep('react', []), to: 'p' }, newStep('gift', []), newStep('stars', []), newStep('premium', []), newStep('keyboard', [])].map(gone), Array(7).fill(false))
  const kept = add(newStep('gift', []))
  assert.equal(dropBlank(kept, 'p'), kept)
  assert.equal(dropBlank(kept, 'нет такого'), kept)
  assert.equal(dropBlank({ ...kept, past: [{ id: 'p', side: 'me', text: '' }] }, 'p').past.length, 0)
}

// --- проверка файла
assert.deepEqual(sanitizeScenario(JSON.parse(JSON.stringify(sc))), sc)
assert.equal(sanitizeScenario(null), null)
assert.equal(sanitizeScenario({ v: 2, id: 'a', steps: [] }), null)
const dirty = sanitizeScenario({ v: 1, id: 'a', steps: [{ id: 'x', kind: 'in', text: 5, pause: 1e9 }, { kind: 'in' }, { id: 'y', kind: 'взлом' }], peer: { avatar: '../../etc/passwd' }, status: { time: '99:99' }, lock: { date: 'x' }, speed: NaN })
assert.deepEqual([dirty.steps.length, dirty.steps[0].text, dirty.steps[0].pause, dirty.peer.avatar, dirty.status.time, dirty.speed], [1, '', 60, null, '20:14', 6.2])

// настоящие страницы, если лежат рядом (в репозиторий не входят)
const dir = process.env['TS_NFT_PAGES']
if (dir && existsSync(dir)) for (const [slug, n] of [['ChillFlame', 322804], ['DurovsCap', 100], ['EternalRose', 55], ['PlushPepe', 1], ['SwissWatch', 500]]) {
  const r = parseNftPage(readFileSync(`${dir}/nft-${slug}-${n}.html`, 'utf8'), { slug, number: n })
  assert.ok(r, slug)
  assert.ok(r.anim, `${slug}: нет анимации`)
  console.log(JSON.stringify(r.nft), r.pattern.slice(0, 60))
}
