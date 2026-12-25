import { addMedia, placeNewMedia } from '../../../shared/project'
import type { MediaInfo } from '../../../shared/types'
import { toRef } from './mediaRef'

/** Новый проект, в котором файлы уже лежат на таймлайне. Возвращает его номер. */
export async function projectFrom(name: string, infos: MediaInfo[]): Promise<string> {
  let pr = await window.api.createProject(name || 'Без названия')
  const ids: string[] = []
  for (const info of infos) {
    const added = addMedia(pr, toRef(info))
    pr = added.p
    ids.push(added.id)
  }
  await window.api.writeProject(placeNewMedia(pr, ids))
  return pr.id
}
