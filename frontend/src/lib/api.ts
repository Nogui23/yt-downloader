import { request } from './server'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function api<T = void>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const form = body instanceof FormData
  let response: Response
  try {
    response = await request(path, {
      method,
      signal,
      headers: { 'X-Requested-With': 'dyt', ...(body && !form ? { 'Content-Type': 'application/json' } : {}) },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError('No hay conexión con el servidor.', 0)
  }
  if (response.status === 204) return undefined as T
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new ApiError(data?.detail ?? 'El servidor ha devuelto un error inesperado.', response.status)
  }
  return data as T
}

export type Container = 'mp4' | 'mkv' | 'webm'
export type AudioFormat = 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav'

export interface Quality {
  quality: number
  width: number | null
  height: number | null
  fps: number | null
  codec: string
  size: number | null
}

export interface Video {
  type: 'video'
  playlist_url: string | null
  id: string
  url: string
  title: string
  channel: string | null
  duration: number | null
  thumbnail: string
  chapters: number
  subtitles: { code: string; name: string; auto: boolean }[]
  video: Record<Container, Quality[]>
  audio: Record<string, number | null>
}

export interface PlaylistVideo {
  id: string
  position: number
  title: string
  channel: string | null
  duration: number | null
  unavailable: string | null
}

export interface Playlist {
  type: 'playlist'
  id: string
  url: string
  title: string
  channel: string | null
  count: number
  videos: PlaylistVideo[]
  truncated: boolean
}

export interface Options {
  kind: 'video' | 'audio' | 'thumbnail'
  container: Container
  quality: number | 'max'
  audio_format: AudioFormat
  bitrate: 128 | 192 | 320
  subtitles: { langs: string[]; mode: 'embed' | 'srt' } | null
}

export interface Job {
  id: string
  kind: 'download' | 'export' | 'proxy'
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled'
  stage: 'preparing' | 'waiting' | 'downloading' | 'converting' | 'exporting' | 'processing' | 'saving' | 'canceling' | null
  url: string
  options: Options | ExportInfo
  title: string
  channel: string | null
  thumbnail: string | null
  duration: number | null
  progress: number | null
  speed: number | null
  eta: number | null
  downloaded: number | null
  total: number | null
  error: string | null
  warning: string | null
  media_id: string | null
  group: { id: string; title: string; channel: string | null } | null
  position: number | null
  file: { name: string; size: number; sidecars: string[]; /** Segundos que dura en el servidor. */ lasts: number | null; /** Hasta cuándo está reservado, en segundos. */ held: number | null } | null
  created_at: number
  updated_at: number
  finished_at: number | null
}

/** Lo que lleva en `options` una exportación del editor. */
export interface ExportInfo {
  kind: Options['kind']
  format: string
  mode: 'fast' | 'precise'
  height: number | null
  export: { kind: 'video' | 'audio' | 'gif' | 'frame' }
  /** Solo en las versiones ligeras. */
  media_id?: string
}

export interface Settings {
  use_gpu: boolean
  max_concurrent: number
  min_free_gb: number
}

export interface System {
  disk_total: number
  disk_free: number
  media_used: number
  media_dir: string
  keep_minutes: number
  /** El servidor tiene una gráfica a la que puede acceder. */
  gpu: boolean
}

export interface Ytdlp {
  version: string
  state: 'idle' | 'running' | 'done' | 'failed'
  message: string
  /** Última comprobación, en segundos. */
  at: number | null
}
