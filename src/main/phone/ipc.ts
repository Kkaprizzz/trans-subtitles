/** Вызовы окна для режима «Телефон», кроме экспорта: он делит отмену и вопрос при закрытии с обычным экспортом (index.ts). */
import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { newId } from '../../shared/phone'
import type { ProgressEvent } from '../../shared/types'
import { FFMPEG } from '../paths'
import { phoneDir } from './dirs'
import { loadNft } from './files'
import { cancelKit, installKit, kitReady } from './kit'
import { nftFiles, nftGifts, nftKit } from './nftKit'
import { createScenario, deleteScenario, duplicateScenario, listScenarios, readScenario, writeScenario } from './store'

/** Своя картинка: приводится к размеру экрана и ложится в папку режима, исходник можно удалять. */
async function importImage(path: string, kind: 'avatar' | 'wallpaper'): Promise<string> {
  const [w, h, ext] = kind === 'avatar' ? [400, 400, 'png'] : [1179, 2556, 'jpg']
  const name = `${newId()}.${ext}`
  await mkdir(phoneDir('images'), { recursive: true })
  try {
    await promisify(execFile)(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', path, '-frames:v', '1', '-vf', `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h}`, ...(ext === 'jpg' ? ['-q:v', '2'] : []), phoneDir('images', name)], { windowsHide: true })
  } catch {
    throw new Error('Картинка не читается')
  }
  return name
}

export function registerPhoneIpc(d: { win(): BrowserWindow | null; send(e: ProgressEvent): void }): void {
  ipcMain.handle('phone:kit', () => kitReady())
  ipcMain.handle('phone:kit-install', () => installKit(d.send))
  ipcMain.handle('phone:kit-cancel', () => cancelKit())
  ipcMain.handle('phone:list', () => listScenarios())
  ipcMain.handle('phone:create', () => createScenario())
  ipcMain.handle('phone:read', (_e, id: unknown) => readScenario(String(id)))
  ipcMain.handle('phone:write', (_e, sc: unknown) => writeScenario(sc))
  ipcMain.handle('phone:duplicate', (_e, id: unknown) => duplicateScenario(String(id)))
  ipcMain.handle('phone:delete', (_e, id: unknown) => deleteScenario(String(id)))
  ipcMain.handle('phone:nft-gifts', () => nftGifts())
  ipcMain.handle('phone:nft-kit', (_e, gift: unknown) => nftKit(String(gift)))
  ipcMain.handle('phone:nft-files', (_e, gift: unknown, model: unknown, symbol: unknown) => nftFiles(String(gift), String(model), String(symbol)))
  ipcMain.handle('phone:nft', (_e, link: unknown) => loadNft(String(link ?? '').slice(0, 300)))
  ipcMain.handle('phone:image', async (_e, kind: unknown) => {
    const k = kind === 'wallpaper' ? 'wallpaper' : 'avatar'
    // TS_PHONE_IMAGE — только для автотестов окна: картинка без диалога
    let path = process.env['TS_PHONE_IMAGE']
    if (!path) {
      const w = d.win()
      if (!w) return null
      const r = await dialog.showOpenDialog(w, { title: k === 'avatar' ? 'Выбери аватарку' : 'Выбери обои', properties: ['openFile'], filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'heic', 'bmp'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      path = r.filePaths[0]
    }
    return importImage(path, k)
  })
}
