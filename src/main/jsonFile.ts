/** Чтение и запись JSON-файлов: через временный файл и rename, чтобы обрыв не оставил половину; записи в один файл идут по очереди. */
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Содержимое файла или null, если файла нет или он не читается как JSON. */
export async function readJson(file: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** Последняя поставленная в очередь запись каждого файла: следующая ждёт её и ложится поверх. */
const queues = new Map<string, Promise<void>>()
let counter = 0

/** Выполняет job после всех уже начатых работ с этим файлом (удачных или нет). */
export function inFileQueue<T>(file: string, job: () => Promise<T>): Promise<T> {
  const before = queues.get(file) ?? Promise.resolve()
  const run = before.then(job)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  queues.set(file, tail)
  void tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file)
  })
  return run
}

/** Кладёт текст в файл целиком или никак. fsync — чтобы после отключения питания не остался пустой файл. */
export async function writeText(file: string, text: string, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}-${++counter}.tmp`
  try {
    const f = await open(tmp, 'w', mode)
    try {
      await f.writeFile(text, 'utf8')
      await f.sync()
    } finally {
      await f.close()
    }
    await rename(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

export function writeJson(file: string, value: unknown, opts: { indent?: number; mode?: number } = {}): Promise<void> {
  // содержимое снимается сразу: пока запись ждёт очереди, объект могли бы поменять
  const text = JSON.stringify(value, null, opts.indent)
  return inFileQueue(file, () => writeText(file, text, opts.mode))
}
