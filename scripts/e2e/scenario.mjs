// Сценарий в живом окне: файлы бросаются на стартовый экран, правка, разрезание, экспорт с размером и fps, пропавший файл.
// Запуск после `npx electron-vite build`:  node scripts/e2e/scenario.mjs
// Тестовые файлы генерируются здесь же (ffmpeg из node_modules), профиль приложения временный.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ffmpeg = join(root, 'node_modules/ffmpeg-static/ffmpeg')
const ffprobe = join(root, 'node_modules/ffprobe-static/bin', process.platform === 'win32' ? 'win32/x64/ffprobe.exe' : 'linux/x64/ffprobe')
const work = mkdtempSync(join(tmpdir(), 'bobina-e2e-'))
const media = join(work, 'media')
const out = join(work, 'out')
const profile = join(work, 'profile')
for (const d of [media, out, profile]) mkdirSync(d)
const env = { ...process.env, E2E_DIR: join(work, 'state'), TS_RENDER_OUT: out }

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', env, ...opts }).trim()
const cdp = (...args) => sh('node', [join(root, 'scripts/e2e/cdp.mjs'), ...args])
const evalJs = (js) => JSON.parse(cdp('eval', js))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed++
}
const clickText = (text) => evalJs(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()===${JSON.stringify(text)}); if(!b) return false; b.click(); return true})()`)
const bodyText = () => evalJs('document.body.innerText')

// --- тестовые файлы ---
sh(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=20', '-f', 'lavfi', '-i', 'sine=f=440:d=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(media, 'video.mp4')])
sh(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=6', join(media, 'music.wav')])
writeFileSync(join(media, 'bad.mp4'), 'not a video')

try {
  spawnSync('bash', [join(root, 'scripts/e2e/app-start.sh'), profile], { env, stdio: 'ignore' })
  await sleep(1500)

  // 1. файлы на стартовом экране открывают новый проект
  cdp('dropfiles', '900', '500', join(media, 'video.mp4'), join(media, 'music.wav'), join(media, 'bad.mp4'))
  await sleep(3500)
  let t = await bodyText()
  check(t.includes('video.mp4') && t.includes('music.wav'), 'проект создан из брошенных файлов')
  check(t.includes('Не открылся «bad.mp4»') || t.includes('Не открылись'), 'битый файл назван в ошибке')
  const items = () => evalJs("document.querySelectorAll('.tr-item').length")
  check((await items()) === 2, 'видео и звук лежат на таймлайне (звук первым файлом тоже)')

  // 2. разрезание и удаление со сдвигом: звук и видео режутся вместе под курсором
  // линейка: курсор в начале видео. Место берём у самой линейки: над ней панель инструментов, и клик по зашитым
  // координатам после смены раскладки попадал в кнопку «Стоп-кадр»
  const ruler = evalJs("(()=>{const r=document.querySelector('.tr-ruler').getBoundingClientRect(); return [Math.round(r.left+144), Math.round(r.top+r.height/2)]})()")
  cdp('click', String(ruler[0]), String(ruler[1]))
  cdp('key', 'Home')
  cdp('key', 'ArrowRight', 'shift') // +1 с
  cdp('key', 'KeyS')
  await sleep(300)
  check((await items()) === 4, 'S режет оба куска под курсором')

  // 2b. выделили всё и потянули один кусок: едут все на одну величину; отмена возвращает
  cdp('key', 'KeyA', 'ctrl')
  await sleep(200)
  const lefts = () => evalJs("[...document.querySelectorAll('.tr-item')].map((e)=>Math.round(e.getBoundingClientRect().left))")
  const before = await lefts()
  const pt = evalJs("(()=>{const e=document.querySelector('.tr-item.video'); const r=e.getBoundingClientRect(); return [Math.round(r.left+r.width/2), Math.round(r.top+8)]})()")
  cdp('drag', String(pt[0]), String(pt[1]), String(pt[0] + 120), String(pt[1]))
  await sleep(300)
  const after = await lefts()
  const deltas = after.map((x, i) => x - before[i])
  check(deltas[0] > 60 && deltas.every((d) => Math.abs(d - deltas[0]) <= 1), `группа поехала целиком на одну величину: ${deltas.join(',')}`)
  cdp('key', 'KeyZ', 'ctrl')
  await sleep(300)
  check((await lefts()).join() === before.join(), 'Ctrl+Z вернул группу одним шагом')

  // 3. экспорт 480p / 24 fps
  cdp('click', '1715', '22')
  await sleep(700)
  evalJs(`(()=>{const sel=[...document.querySelectorAll('.modal select')]; const set=(s,v)=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,v); s.dispatchEvent(new Event('change',{bubbles:true}))}; const idx=(n)=>sel.findIndex(s=>s.closest('label').innerText.startsWith(n)); set(sel[idx('Размер')],'480'); set(sel[idx('Кадры')],'24'); return true})()`)
  clickText('Экспортировать')
  // недописанный файл лежит рядом под именем с точки (.имя.part.mp4): он ещё не результат
  const ready = () => readdirSync(out).find((f) => !f.startsWith('.'))
  for (let i = 0; i < 40 && !ready(); i++) await sleep(500)
  await sleep(1500)
  const file = ready()
  check(!!file, 'файл экспорта появился')
  if (file) {
    const info = sh(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'csv=p=0', join(out, file)])
    check(info === '854,480,24/1', `размер и fps экспорта: ${info}`)
  }
  cdp('eval', "document.querySelector('.modal button[aria-label=Закрыть]')?.click()")

  // 3b. переход на стыке после разрезания: значок, карточка «Наплыв», экспорт не виснет
  clickText('Переходы')
  await sleep(300)
  check(evalJs("(()=>{const j=document.querySelector('.tr-join'); if(!j) return false; j.click(); return true})()"), 'на стыке есть значок перехода')
  await sleep(300)
  evalJs("(()=>{[...document.querySelectorAll('.fx-card')].find(c=>c.innerText.includes('Наплыв')).click(); return true})()")
  await sleep(400)
  check((await bodyText()).includes('Длина, с'), 'у стыка появились тип и длительность')
  for (const f of readdirSync(out)) rmSync(join(out, f))
  cdp('click', '1715', '22')
  await sleep(700)
  clickText('Экспортировать')
  for (let i = 0; i < 60 && !(await bodyText()).includes('Готово за'); i++) await sleep(500)
  check((await bodyText()).includes('Готово за'), 'экспорт с наплывом завершился')
  cdp('eval', "document.querySelector('.modal button[aria-label=Закрыть]')?.click()")

  // 3c. только звук: MP3 без картинки, длина как у таймлайна
  for (const f of readdirSync(out)) rmSync(join(out, f))
  cdp('click', '1715', '22')
  await sleep(700)
  evalJs(`(()=>{const sel=[...document.querySelectorAll('.modal select')]; const s=sel.find(x=>x.closest('label').innerText.startsWith('Формат')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'mp3'); s.dispatchEvent(new Event('change',{bubbles:true})); return true})()`)
  await sleep(300)
  t = await bodyText()
  check(t.includes('MP3 · 192 кбит/с') && !t.includes('Вшить субтитры') && !t.includes('Кадры в секунду'), 'у MP3 нет размера, кадров и галочки субтитров')
  clickText('Экспортировать')
  for (let i = 0; i < 40 && !readdirSync(out).some((f) => f.endsWith('.mp3')); i++) await sleep(500)
  await sleep(1500)
  const mp3 = readdirSync(out).find((f) => f.endsWith('.mp3'))
  check(!!mp3, 'файл .mp3 появился')
  if (mp3) {
    const info = sh(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'csv=p=0', join(out, mp3)]).split('\n').join(' ')
    check(/audio/.test(info) && !/video/.test(info) && Math.abs(Number(/([\d.]+)$/.exec(info)?.[1]) - 20) < 0.3, `MP3 без видео, 20 с: ${info}`)
  }
  cdp('eval', "document.querySelector('.modal button[aria-label=Закрыть]')?.click()")

  // 4. пропавший файл: проект открывается, экспорт говорит правду, «Найти файл…» на месте
  cdp('key', 'KeyW', 'ctrl')
  await sleep(500)
  const pid = readdirSync(join(profile, 'projects-v3'))[0]
  check(!!pid, 'проект сохранён автоматически')
  renameSync(join(media, 'video.mp4'), join(media, 'moved.mp4'))
  evalJs("(()=>{const el=[...document.querySelectorAll('.start-name')][0]; el?.click(); return true})()")
  await sleep(2500)
  t = await bodyText()
  check(t.includes('Найти файл…'), 'у пропавшего файла есть «Найти файл…»')
  cdp('click', '1715', '22')
  await sleep(600)
  clickText('Экспортировать')
  await sleep(2500)
  t = await bodyText()
  check(t.includes('Файл не найден: video.mp4'), 'экспорт без файла пишет «Файл не найден»')
} finally {
  spawnSync('bash', [join(root, 'scripts/e2e/app-stop.sh')], { env, stdio: 'ignore' })
  rmSync(work, { recursive: true, force: true })
}
console.log(failed ? `Провалено: ${failed}` : 'Все проверки прошли')
process.exit(failed ? 1 : 0)
