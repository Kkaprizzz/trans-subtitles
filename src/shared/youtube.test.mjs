import assert from 'node:assert/strict'
import { googleError, composeDescription, hiddenTags, jobProblems, normalizeHashtag, parseHashtags, parseSuggestion, schedulePlan, shortProblem, cleanText, MIN_SCHEDULE_MS, YT_DESC_MAX } from './youtube.ts'

// --- Shorts: вертикальное или квадратное, до 3 минут
assert.equal(shortProblem(1080, 1920, 45), null)
assert.equal(shortProblem(1080, 1080, 60), null, 'квадрат подходит')
assert.equal(shortProblem(1080, 1920, 180.4), null, 'допуск на округление длины')
assert.match(shortProblem(1920, 1080, 30), /вертикальн/)
assert.match(shortProblem(1080, 1920, 200), /3 минут/)
assert.ok(shortProblem(0, 0, 10))
assert.ok(shortProblem(1080, 1920, 0))

// --- хэштеги
assert.equal(normalizeHashtag('#Подкаст!'), 'Подкаст')
assert.equal(normalizeHashtag(' мой тег '), 'мойтег')
assert.equal(normalizeHashtag('###'), '')
assert.deepEqual(parseHashtags('#один, два #Три;один'), ['один', 'два', 'Три'], 'без повторов')
assert.deepEqual(parseHashtags('   '), [])
assert.equal(parseHashtags(Array.from({ length: 40 }, (_, i) => `т${i}`).join(' ')).length, 15, 'не больше 15')

// --- описание
assert.equal(composeDescription('Привет', ['а', 'б']), 'Привет\n\n#а #б')
assert.equal(composeDescription('', ['а']), '#а')
assert.equal(composeDescription('  текст ', []), 'текст')
assert.equal(composeDescription('a<b>c', []), 'abc', '«<» и «>» YouTube не принимает')
assert.equal(composeDescription('x'.repeat(6000), ['а']).length, YT_DESC_MAX)
assert.equal(cleanText('а\u0000б'), 'аб')

// --- скрытые теги влезают в 500 символов
const many = Array.from({ length: 15 }, (_, i) => 'я'.repeat(49) + i)
const hid = hiddenTags(many)
assert.ok(hid.join(',').length <= 500 && hid.length < many.length)
assert.deepEqual(hiddenTags(['а', 'б']), ['а', 'б'])

// --- расписание пачки
assert.deepEqual(schedulePlan(1000, 500, 3), [1000, 1500, 2000])
assert.deepEqual(schedulePlan(1000, 500, 0), [])

// --- проверка задания
const now = 1_000_000
const job = { path: '/a.mp4', title: 'Заголовок', description: '', hashtags: [], accountIds: ['x'], publishAt: null }
assert.deepEqual(jobProblems(job, now), [])
assert.ok(jobProblems({ ...job, title: '  ' }, now).includes('нет названия'))
assert.ok(jobProblems({ ...job, title: 'я'.repeat(101) }, now).some((x) => /100/.test(x)))
assert.ok(jobProblems({ ...job, accountIds: [] }, now).includes('не выбран канал'))
assert.ok(jobProblems({ ...job, publishAt: now + 60_000 }, now).length === 1, 'слишком скоро')
assert.deepEqual(jobProblems({ ...job, publishAt: now + MIN_SCHEDULE_MS }, now), [])
assert.ok(jobProblems({ ...job, description: 'я'.repeat(5000), hashtags: ['а'] }, now).some((x) => /5000/.test(x)))

// --- ответ ИИ
const ok = parseSuggestion('{"title":" Как <мы> это сделали ","description":"Коротко.","hashtags":["#Подкаст","интервью","подкаст"]}')
assert.equal(ok.title, 'Как мы это сделали')
assert.deepEqual(ok.hashtags, ['Подкаст', 'интервью'], 'повтор убран')
assert.equal(parseSuggestion('```json\n{"title":"Т","description":"","hashtags":[]}\n```').title, 'Т')
assert.throws(() => parseSuggestion('не json'), /не JSON/)
assert.throws(() => parseSuggestion('{"title":"  "}'), /название/)

// --- ошибки Google понятным текстом
assert.match(googleError(403, '{"error":{"message":"q","errors":[{"reason":"quotaExceeded"}]}}'), /лимит/)
assert.match(googleError(400, '{"error":"invalid_grant","error_description":"Token expired"}'), /7 дней/)
assert.match(googleError(401, ''), /подключите заново/)
assert.match(googleError(500, 'плохой ответ'), /500/)

console.log('youtube: ok')
