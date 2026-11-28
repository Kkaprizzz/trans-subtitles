import type { MediaRef } from '../../../shared/project'
import type { MediaInfo } from '../../../shared/types'

/** Свойства открытого файла для проекта. */
export const toRef = (m: MediaInfo): Omit<MediaRef, 'id'> => ({
  path: m.path,
  name: m.name,
  duration: m.duration,
  hasVideo: m.hasVideo,
  hasAudio: m.hasAudio,
  width: m.width,
  height: m.height,
  fps: m.fps,
  videoCodec: m.videoCodec,
  needsPreview: m.needsPreview,
  hasAlpha: m.hasAlpha
})
