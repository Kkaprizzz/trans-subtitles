/**
 * Запись готового ролика: ffmpeg пишет во временный файл рядом, и только целый файл встаёт на место старого. Сбой или
 * отмена экспорта прежний файл с тем же именем не трогают. Здесь же проверка, что экспорт не ляжет поверх исходника.
 */
import { existsSync } from 'node:fs'
import { realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'

/** Один и тот же файл на диске: ссылки, «..» и регистр букв (Windows, macOS) не обманут. */
async function sameFile(a: string, b: string): Promise<boolean> {
  if (resolve(a) === resolve(b)) return true
  try {
    const [sa, sb] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })])
    if (sa.ino !== 0n && sa.ino === sb.ino && sa.dev === sb.dev) return true
    return (await realpath(a)) === (await realpath(b))
  } catch {
    // одного из файлов нет — значит, и затирать нечего
    return false
  }
}

/** Бросает, если out — файл, который используется в проекте: экспорт уничтожил бы исходник. */
export async function assertNotSource(out: string, media: Array<{ path: string; name: string }>): Promise<void> {
  for (const m of media) {
    if (await sameFile(out, m.path)) throw new Error(`«${m.name}» используется в проекте: экспорт стёр бы исходник. Выбери другое имя или папку`)
  }
}

/** Свободное имя рядом: «ролик (2).mp4», «ролик (3).mp4»… */
function freeName(path: string): string {
  const ext = extname(path)
  const base = join(dirname(path), basename(path, ext))
  for (let i = 2; ; i++) if (!existsSync(`${base} (${i})${ext}`)) return `${base} (${i})${ext}`
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Даёт write временный путь (то же расширение: по нему ffmpeg выбирает формат) и после успеха ставит файл на место out.
 * Старый файл занят другой программой (Windows) — готовый ролик не пропадает, а ложится рядом под свободным именем.
 * Возвращает путь, где ролик оказался.
 */
export async function writeOutput<T>(out: string, write: (tmp: string) => Promise<T>): Promise<{ path: string; result: T }> {
  const ext = extname(out)
  const tmp = join(dirname(out), `.${basename(out, ext).slice(0, 80)}.${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}.part${ext}`)
  try {
    const result = await write(tmp)
    for (let k = 0; k < 4; k++) {
      try {
        await rename(tmp, out)
        return { path: out, result }
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw e
        await wait(250)
      }
    }
    const spare = freeName(out)
    await rename(tmp, spare)
    return { path: spare, result }
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}
