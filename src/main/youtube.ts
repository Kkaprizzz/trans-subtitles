/**
 * YouTube: ключи Google Cloud проекта и подключённые каналы (userData/youtube.json).
 * Секрет и токены доступа хранятся зашифрованными через safeStorage, в страницу они не отдаются никогда.
 * Вход — стандартный OAuth для настольных программ: браузер + локальный адрес 127.0.0.1 + PKCE.
 */
import { app, safeStorage, shell } from 'electron'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { googleError, type YtAccount, type YtKeysPatch, type YtSettings } from '../shared/youtube'
import { readJson, writeJson } from './jsonFile'

/** загрузка видео + просмотр аккаунта (имя и аватар канала) */
export const YT_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']

interface StoredAccount extends YtAccount {
  /** refresh-токен, base64 зашифрованных байт */
  refresh: string
}
interface Stored {
  clientId: string
  /** base64 зашифрованных байт */
  secret: string
  accounts: StoredAccount[]
}

const file = (): string => join(app.getPath('userData'), 'youtube.json')
let cache: Stored | null = null

async function load(): Promise<Stored> {
  if (cache) return cache
  const j = (await readJson(file())) as Partial<Stored> | null
  const accounts = Array.isArray(j?.accounts)
    ? j.accounts.filter((a): a is StoredAccount => !!a && typeof a.id === 'string' && typeof a.channelId === 'string' && typeof a.refresh === 'string').map((a) => ({ ...a, title: String(a.title ?? ''), avatar: typeof a.avatar === 'string' ? a.avatar : null, selected: a.selected === true }))
    : []
  cache = { clientId: typeof j?.clientId === 'string' ? j.clientId : '', secret: typeof j?.secret === 'string' ? j.secret : '', accounts }
  return cache
}

async function save(s: Stored): Promise<void> {
  cache = s
  await writeJson(file(), s, { indent: 1, mode: 0o600 })
}

function encrypt(plain: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Шифрование недоступно в этой системе — данные не сохранены')
  return safeStorage.encryptString(plain).toString('base64')
}

function decrypt(b64: string): string {
  if (!b64) return ''
  try {
    return safeStorage.decryptString(Buffer.from(b64, 'base64'))
  } catch {
    return ''
  }
}

function view(s: Stored): YtSettings {
  let weak = false
  try {
    weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
  } catch {
    /* старые версии API — считаем, что хранилище нормальное */
  }
  return {
    clientId: s.clientId,
    hasSecret: !!s.secret,
    accounts: s.accounts.map(({ id, channelId, title, avatar, selected }) => ({ id, channelId, title, avatar, selected })),
    weakKeyStorage: weak
  }
}

export async function getYtSettings(): Promise<YtSettings> {
  return view(await load())
}

export async function setYtKeys(patch: YtKeysPatch): Promise<YtSettings> {
  const cur = await load()
  const next: Stored = { ...cur, accounts: [...cur.accounts] }
  if (patch.clientId !== undefined) {
    const id = patch.clientId.trim()
    if (id && /\s/.test(id)) throw new Error('В Client ID не должно быть пробелов')
    if (id !== cur.clientId && cur.accounts.length > 0) throw new Error('Сначала убери подключённые каналы: их доступ привязан к прежним ключам')
    next.clientId = id
  }
  if (patch.secret !== undefined) {
    const sec = patch.secret.trim()
    if (sec && cur.accounts.length > 0 && cur.secret) throw new Error('Сначала убери подключённые каналы: их доступ привязан к прежним ключам')
    next.secret = sec ? encrypt(sec) : ''
  }
  await save(next)
  return view(next)
}

export async function selectYtAccount(id: string, selected: boolean): Promise<YtSettings> {
  const s = await load()
  const next: Stored = { ...s, accounts: s.accounts.map((a) => (a.id === id ? { ...a, selected } : a)) }
  await save(next)
  return view(next)
}

export async function removeYtAccount(id: string): Promise<YtSettings> {
  const s = await load()
  const acc = s.accounts.find((a) => a.id === id)
  if (acc) {
    // отзываем доступ у Google, чтобы он не висел в настройках аккаунта; не вышло — не страшно
    const token = decrypt(acc.refresh)
    if (token) void fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10_000) }).catch(() => {})
    tokens.delete(id)
  }
  const next: Stored = { ...s, accounts: s.accounts.filter((a) => a.id !== id) }
  await save(next)
  return view(next)
}

// --- запросы к Google

const tokens = new Map<string, { token: string; exp: number }>()

/** Свежий access-токен канала (живёт около часа, обновляем заранее). */
export async function accessToken(accountId: string, signal?: AbortSignal): Promise<string> {
  const hit = tokens.get(accountId)
  if (hit && hit.exp > Date.now() + 60_000) return hit.token
  const s = await load()
  const acc = s.accounts.find((a) => a.id === accountId)
  if (!acc) throw new Error('Канал не найден: возможно, его убрали')
  const secret = decrypt(s.secret)
  const refresh = decrypt(acc.refresh)
  if (!s.clientId || !secret || !refresh) throw new Error('Нет ключей или доступа канала: проверьте Настройки → YouTube')
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: s.clientId, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000)
  }).catch((e: unknown) => {
    if (signal?.aborted) throw new Error('Отменено')
    throw new Error(`Нет связи с Google: ${e instanceof Error ? e.message : String(e)}`)
  })
  const body = await res.text()
  if (!res.ok) throw new Error(googleError(res.status, body))
  const j = JSON.parse(body) as { access_token?: string; expires_in?: number }
  if (!j.access_token) throw new Error('Google не вернул доступ')
  tokens.set(accountId, { token: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 })
  return j.access_token
}

// --- вход в аккаунт

const b64url = (b: Buffer): string => b.toString('base64url')
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const resultPage = (ok: boolean, text: string): string =>
  `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Бобина</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0e0e10;color:#ededf0;font:16px system-ui,sans-serif"><div style="max-width:420px;padding:24px"><h1 style="margin:0 0 12px;font-size:20px;color:${ok ? '#1fc8d6' : '#f06a5f'}">${ok ? 'Готово' : 'Не получилось'}</h1><p style="margin:0;color:#a3a3ab;line-height:1.5">${esc(text)}</p></div></body></html>`

let pending: { server: Server; cancel: () => void } | null = null

export function cancelYtConnect(): void {
  pending?.cancel()
}

/** Ждём, пока браузер вернётся на локальный адрес с кодом. */
function waitForCode(server: Server, state: string): { done: Promise<string>; cancel: () => void } {
  let cancel: () => void = () => {}
  const done = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Вход не завершён за 5 минут: попробуйте ещё раз')), 5 * 60_000)
    const finish = (err: Error | null, code?: string): void => {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      if (err) reject(err)
      else resolve(code ?? '')
    }
    cancel = () => finish(new Error('Отменено'))
    server.on('request', (req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== '/') {
        res.writeHead(404).end()
        return
      }
      const send = (ok: boolean, text: string): void => {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' }).end(resultPage(ok, text))
      }
      if (u.searchParams.get('state') !== state) {
        send(false, 'Это не тот ответ: вернитесь в Бобину и начните вход заново.')
        return
      }
      const err = u.searchParams.get('error')
      if (err) {
        send(false, err === 'access_denied' ? 'Вы отказали в доступе. Бобина ничего не загрузит без него.' : `Google вернул ошибку: ${err}`)
        finish(new Error(err === 'access_denied' ? 'Вход отменён: доступ не дан' : `Google вернул ошибку: ${err}`))
        return
      }
      const code = u.searchParams.get('code')
      if (!code) {
        send(false, 'Google не вернул код.')
        return
      }
      send(true, 'Канал подключён. Это окно можно закрыть и вернуться в Бобину.')
      finish(null, code)
    })
  })
  return { done, cancel: () => cancel() }
}

/** Подключить канал: открывает браузер, ждёт согласия, сохраняет доступ. */
export async function connectYtAccount(): Promise<YtSettings> {
  const s = await load()
  const secret = decrypt(s.secret)
  if (!s.clientId || !secret) throw new Error('Сначала вставьте Client ID и Secret: Настройки → YouTube')
  if (pending) throw new Error('Вход уже идёт: закончите его в браузере')

  const verifier = b64url(randomBytes(48))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as { port: number }).port
  const redirect = `http://127.0.0.1:${port}`
  const { done, cancel } = waitForCode(server, state)
  done.catch(() => {}) // чтобы отказ до await не стал необработанным
  pending = { server, cancel }
  try {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: s.clientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: YT_SCOPES.join(' '),
      access_type: 'offline',
      // consent — чтобы Google всегда выдал refresh-токен; select_account — чтобы можно было выбрать другой аккаунт
      prompt: 'consent select_account',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state
    }).toString()
    await shell.openExternal(url.toString())
    const code = await done

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: s.clientId, client_secret: secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }),
      signal: AbortSignal.timeout(30_000)
    }).catch((e: unknown) => {
      throw new Error(`Нет связи с Google: ${e instanceof Error ? e.message : String(e)}`)
    })
    const body = await res.text()
    if (!res.ok) throw new Error(googleError(res.status, body))
    const t = JSON.parse(body) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }
    if (!t.access_token || !t.refresh_token) throw new Error('Google не выдал постоянный доступ: уберите приложение в myaccount.google.com/permissions и подключите заново')
    // при выдаче прав можно снять галочки: без обеих Бобина работать не сможет
    const granted = (t.scope ?? '').split(/\s+/)
    if (!YT_SCOPES.every((x) => granted.includes(x))) throw new Error('Вы отметили не все права доступа. Подключите заново и оставьте обе галочки')

    const ch = await fetchChannel(t.access_token)
    const cur = await load()
    const old = cur.accounts.find((a) => a.channelId === ch.channelId)
    const acc: StoredAccount = { id: old?.id ?? randomUUID(), channelId: ch.channelId, title: ch.title, avatar: ch.avatar, selected: old?.selected ?? true, refresh: encrypt(t.refresh_token) }
    tokens.set(acc.id, { token: t.access_token, exp: Date.now() + (t.expires_in ?? 3600) * 1000 })
    const next: Stored = { ...cur, accounts: old ? cur.accounts.map((a) => (a.id === old.id ? acc : a)) : [...cur.accounts, acc] }
    await save(next)
    return view(next)
  } finally {
    pending = null
    cancel() // гасит таймер ожидания и закрывает адрес, если вход не дошёл до конца
  }
}

async function fetchChannel(token: string): Promise<{ channelId: string; title: string; avatar: string | null }> {
  const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) }).catch((e: unknown) => {
    throw new Error(`Нет связи с YouTube: ${e instanceof Error ? e.message : String(e)}`)
  })
  const body = await res.text()
  if (!res.ok) throw new Error(googleError(res.status, body))
  const j = JSON.parse(body) as { items?: Array<{ id?: string; snippet?: { title?: string; thumbnails?: Record<string, { url?: string }> } }> }
  const it = j.items?.[0]
  if (!it?.id) throw new Error('У этого аккаунта нет канала YouTube: создайте канал и подключите заново')
  const thumbs = it.snippet?.thumbnails ?? {}
  const url = thumbs.default?.url ?? thumbs.medium?.url ?? null
  let avatar: string | null = null
  if (url && /^https:\/\//.test(url)) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      const buf = Buffer.from(await r.arrayBuffer())
      const type = r.headers.get('content-type') ?? 'image/jpeg'
      if (r.ok && /^image\//.test(type) && buf.length < 200_000) avatar = `data:${type};base64,${buf.toString('base64')}`
    } catch {
      /* без аватара обойдёмся */
    }
  }
  return { channelId: it.id, title: it.snippet?.title ?? 'Канал', avatar }
}
