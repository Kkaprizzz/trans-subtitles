/** Публикация в YouTube Shorts: типы и чистая логика (проверки, описание с хэштегами, расписание, подсказка ИИ). */

export const YT_TITLE_MAX = 100
export const YT_DESC_MAX = 5000
/** суммарная длина скрытых тегов у YouTube — 500 символов */
export const YT_TAGS_MAX = 500
/** Shorts: вертикальное или квадратное видео до 3 минут */
export const SHORT_MAX_SEC = 180
/** хэштегов больше этого числа YouTube игнорирует целиком — держим запас */
export const MAX_HASHTAGS = 15
/** публикация по расписанию — минимум через столько от «сейчас» */
export const MIN_SCHEDULE_MS = 5 * 60_000

/** Подключённый канал. Токены в страницу не попадают. */
export interface YtAccount {
  id: string
  channelId: string
  title: string
  /** картинка data: (CSP страницы не пускает чужие адреса); null — нет */
  avatar: string | null
  /** отмечен в шапке: после экспорта окно публикации открывается само, если отмечен хотя бы один */
  selected: boolean
}

export interface YtSettings {
  clientId: string
  hasSecret: boolean
  accounts: YtAccount[]
  /** токены хранятся без системного хранилища ключей — предупредить */
  weakKeyStorage: boolean
}

export interface YtKeysPatch {
  clientId?: string
  /** новый секрет; пустая строка — удалить */
  secret?: string
}

/** Файл, который можно публиковать: готовый экспорт этой сессии или добавленный вручную. */
export interface PublishFile {
  path: string
  name: string
  width: number
  height: number
  duration: number
  /** null — подходит для Shorts, иначе причина */
  problem: string | null
}

export interface PublishJob {
  path: string
  title: string
  description: string
  /** без «#» */
  hashtags: string[]
  accountIds: string[]
  /** момент выхода, мс от эпохи; null — сразу */
  publishAt: number | null
}

export interface PublishEvent {
  path: string
  accountId: string
  state: 'wait' | 'upload' | 'done' | 'error'
  /** доля загруженного, 0..1 */
  value: number
  videoId?: string
  message?: string
}

export interface MetaSuggestion {
  title: string
  description: string
  hashtags: string[]
}

/** Подходит ли ролик для Shorts: причина отказа или null. */
export function shortProblem(width: number, height: number, duration: number): string | null {
  if (!(width > 0 && height > 0)) return 'нет видео'
  if (height < width) return 'не вертикальное: Shorts — вертикальные или квадратные ролики'
  if (!(duration > 0)) return 'нет длины'
  if (duration > SHORT_MAX_SEC + 0.5) return `длиннее 3 минут (${Math.round(duration)} с)`
  return null
}

/** YouTube не принимает «<» и «>» в названии и описании; управляющие символы тоже убираем. */
export function cleanText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[<>]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}

/** Хэштег без «#»: буквы, цифры и «_», без пробелов. Пустая строка — не хэштег. */
export function normalizeHashtag(s: string): string {
  return s
    .replace(/^#+/, '')
    .replace(/[^\p{L}\p{N}_]/gu, '')
    .slice(0, 50)
}

/** «#один, два #три» → ['один','два','три']: без повторов (регистр не важен), не больше MAX_HASHTAGS. */
export function parseHashtags(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of text.split(/[\s,;]+/)) {
    const t = normalizeHashtag(part)
    if (!t || seen.has(t.toLowerCase())) continue
    seen.add(t.toLowerCase())
    out.push(t)
    if (out.length >= MAX_HASHTAGS) break
  }
  return out
}

export const hashtagLine = (tags: string[]): string => tags.map((t) => `#${t}`).join(' ')

/** Описание для YouTube: текст, пустая строка и хэштеги (первые три YouTube показывает над названием). */
export function composeDescription(description: string, tags: string[]): string {
  const text = cleanText(description).trim()
  const line = hashtagLine(tags)
  const full = text && line ? `${text}\n\n${line}` : text || line
  return full.slice(0, YT_DESC_MAX)
}

/** Скрытые теги для поиска: те же слова, пока влезают в 500 символов (теги с пробелом YouTube считает с кавычками — у нас пробелов нет). */
export function hiddenTags(tags: string[]): string[] {
  const out: string[] = []
  let len = 0
  for (const t of tags) {
    len += t.length + (out.length ? 1 : 0)
    if (len > YT_TAGS_MAX) break
    out.push(t)
  }
  return out
}

/** Времена выхода для пачки: start, start+step, … (мс). */
export function schedulePlan(startMs: number, stepMs: number, count: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, i) => startMs + i * stepMs)
}

/** Ошибки заполнения одного задания; пусто — можно отправлять. */
export function jobProblems(j: PublishJob, now: number): string[] {
  const out: string[] = []
  const title = cleanText(j.title).trim()
  if (!title) out.push('нет названия')
  if (title.length > YT_TITLE_MAX) out.push(`название длиннее ${YT_TITLE_MAX} символов`)
  const line = hashtagLine(j.hashtags)
  if (cleanText(j.description).trim().length + (line ? line.length + 2 : 0) > YT_DESC_MAX) out.push(`описание длиннее ${YT_DESC_MAX} символов`)
  if (j.accountIds.length === 0) out.push('не выбран канал')
  if (j.publishAt !== null && !(j.publishAt >= now + MIN_SCHEDULE_MS)) out.push('время выхода должно быть минимум через 5 минут')
  return out
}

// --- ошибки Google

/** Понятный текст по ответу Google с ошибкой. */
export function googleError(status: number, body: string): string {
  let reason = ''
  let message = ''
  try {
    const j = JSON.parse(body) as { error?: { message?: string; errors?: Array<{ reason?: string }> } | string; error_description?: string }
    if (typeof j.error === 'string') {
      reason = j.error
      message = j.error_description ?? ''
    } else {
      reason = j.error?.errors?.[0]?.reason ?? ''
      message = j.error?.message ?? ''
    }
  } catch {
    message = body.replace(/\s+/g, ' ').slice(0, 160)
  }
  switch (reason) {
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
    case 'rateLimitExceeded':
      return 'Дневной лимит YouTube API на ваш проект исчерпан (около 100 загрузок в сутки на всех). Попробуйте завтра'
    case 'uploadLimitExceeded':
      return 'У канала исчерпан дневной лимит загрузок YouTube'
    case 'accessNotConfigured':
    case 'SERVICE_DISABLED':
      return 'В проекте Google Cloud не включён YouTube Data API v3: включите его в «API и сервисы → Библиотека»'
    case 'youtubeSignupRequired':
    case 'channelNotFound':
      return 'У этого аккаунта нет канала YouTube'
    case 'forbidden':
    case 'insufficientPermissions':
    case 'ACCESS_TOKEN_SCOPE_INSUFFICIENT':
      return 'Не хватает прав: уберите канал и подключите заново, оставив все галочки доступа'
    case 'invalid_grant':
      return 'Доступ канала истёк или отозван: уберите канал и подключите заново. Если проект Google Cloud в статусе «Testing», доступ живёт всего 7 дней — переведите его в «In production»'
    case 'invalid_client':
    case 'unauthorized_client':
      return 'Google не принял Client ID или Secret: проверьте их в Настройках → YouTube'
    case 'invalidTitle':
      return 'YouTube не принял название'
    case 'invalidDescription':
      return 'YouTube не принял описание'
    case 'invalidTags':
      return 'YouTube не принял теги'
    case 'invalidPublishAt':
      return 'YouTube не принял время выхода: оно должно быть в будущем'
  }
  if (status === 401) return 'Google не принял доступ канала: уберите канал и подключите заново'
  return `YouTube ответил ${status}${message ? `: ${message.slice(0, 200)}` : ''}`
}

// --- подсказка ИИ

/** сколько знаков расшифровки отдаём ИИ: клип — это минута-две речи, длиннее не нужно */
export const SUGGEST_TEXT_MAX = 6000

export function suggestSystem(): string {
  return `Ты редактор коротких вертикальных видео (YouTube Shorts). По расшифровке ролика придумай подпись под видео.

Расшифровка машинная: без знаков препинания, с ошибками распознавания. Пиши на том же языке, что и расшифровка.

Ответ — только JSON, без пояснений вокруг:
{"title":"...","description":"...","hashtags":["...","..."]}

- title: до 70 символов, цепляющий заголовок без обмана и без кликбейта, нормальным языком, без хэштегов и без эмодзи;
- description: 1–2 предложения для подписи под видео, без хэштегов;
- hashtags: 3–6 хэштегов по теме ролика, без символа #.
Используй только то, что есть в тексте, ничего не выдумывай.`
}

export function suggestUser(text: string): string {
  return `Расшифровка ролика:\n\n${text.trim().slice(0, SUGGEST_TEXT_MAX)}`
}

/** Разбор ответа ИИ; кидает ошибку с понятным текстом, если ответ не годится. */
export function parseSuggestion(raw: string): MetaSuggestion {
  let v: unknown
  try {
    v = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''))
  } catch {
    throw new Error('ИИ ответил не JSON-ом, попробуй ещё раз')
  }
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const title = typeof o.title === 'string' ? cleanText(o.title).replace(/\s+/g, ' ').trim().slice(0, YT_TITLE_MAX) : ''
  if (!title) throw new Error('ИИ не предложил название, попробуй ещё раз')
  const description = typeof o.description === 'string' ? cleanText(o.description).trim().slice(0, 1000) : ''
  const tags = Array.isArray(o.hashtags) ? o.hashtags.filter((x): x is string => typeof x === 'string') : []
  return { title, description, hashtags: parseHashtags(tags.join(' ')) }
}
