/**
 * Воркер распаковки шрифтов Apple (Electron utilityProcess): dmg → pkg → Payload → cpio → файлы шрифтов. Работает 7-Zip,
 * собранный в WebAssembly, поэтому одинаково на Linux и Windows и без установленных программ. Вызовы 7-Zip держат поток
 * несколько секунд, в главном процессе окно бы замерло. Вход: { dir, dmg, files }. Выход: done или error.
 */
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

interface SevenZip {
  FS: { mkdir(p: string): void; mount(type: unknown, opts: { root: string }, at: string): void; chdir(p: string): void }
  NODEFS: unknown
  callMain(args: string[]): number
}
interface ParentPort {
  on(event: 'message', cb: (e: { data: unknown }) => void): void
  postMessage(msg: unknown): void
}
const port = (process as unknown as { parentPort: ParentPort }).parentPort

async function unpack(dir: string, dmg: string, files: string[]): Promise<void> {
  const factory = require('7z-wasm') as (o: { print(s: string): void; printErr(s: string): void }) => Promise<SevenZip>
  const log: string[] = []
  const z = await factory({ print: (s) => log.push(s), printErr: (s) => log.push(s) })
  z.FS.mkdir('/w')
  z.FS.mount(z.NODEFS, { root: dir }, '/w')
  z.FS.chdir('/w')
  const run = (args: string[], want: string): void => {
    const code = z.callMain([...args, '-y'])
    // 1 — предупреждения: у пакета Apple есть хвост после архива
    if (code > 1 || !readdirSync(dir).includes(want)) throw new Error(`7-Zip: код ${code}, нет ${want}. ${log.slice(-6).join(' ')}`)
  }
  const drop = (name: string): void => rmSync(join(dir, name), { force: true })
  // каждый слой сразу удаляется: иначе на диске разом лежал бы почти гигабайт
  run(['e', dmg, 'SFProFonts.pkg', '-r'], 'SFProFonts.pkg')
  drop(dmg)
  run(['e', 'SFProFonts.pkg', '*Payload', '-r'], 'Payload')
  drop('SFProFonts.pkg')
  run(['e', 'Payload'], 'Payload~')
  drop('Payload')
  run(['e', 'Payload~', '-r', '-oout', ...files], 'out')
  drop('Payload~')
}

port.on('message', (e) => {
  const m = e.data as { dir: string; dmg: string; files: string[] }
  unpack(m.dir, m.dmg, m.files).then(
    () => port.postMessage({ type: 'done' }),
    (err: unknown) => port.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  )
})
