import type { Options, Playlist, Video } from '../lib/api'

/** Vídeos de ejemplo: animaciones propias de 20 segundos, sin nada de YouTube. */
export const CHANNEL = 'Postales en movimiento'
export const SECONDS = 20

const SCENES = [
  { id: 'faro', title: 'Una noche en el faro' },
  { id: 'tren', title: 'El tren de las siete' },
  { id: 'marea', title: 'Marea de otoño' },
  { id: 'ciudad', title: 'La ciudad se enciende' },
  { id: 'nieve', title: 'Primera nevada' },
  { id: 'orbita', title: 'Una vuelta en órbita' },
]

const watch = (id: string) => `https://www.youtube.com/watch?v=${id}`
export const PLAYLIST_URL = 'https://www.youtube.com/playlist?list=postales'
export const VIDEO_URL = watch('faro')
export const sceneOf = (id: string) => SCENES.find((scene) => scene.id === id)

/** Bits por segundo, para calcular tamaños creíbles. */
const VIDEO = { 1080: 4_300_000, 720: 2_200_000, 480: 1_050_000, 360: 600_000 }
const AUDIO: Record<string, number> = { 'mp3-128': 128_000, 'mp3-192': 192_000, 'mp3-320': 320_000, m4a: 129_000, opus: 118_000, flac: 760_000, wav: 1_411_000 }
const size = (rate: number) => Math.round((rate * SECONDS) / 8)

function rows(codec: string, factor: number) {
  return Object.entries(VIDEO)
    .map(([quality, rate]) => ({ quality: Number(quality), width: Math.round((Number(quality) * 16) / 9), height: Number(quality), fps: 24, codec, size: size(rate * factor + AUDIO.m4a) }))
    .sort((a, b) => b.quality - a.quality)
}

export function video(id: string): Video {
  const scene = sceneOf(id)!
  return {
    type: 'video',
    playlist_url: PLAYLIST_URL,
    id,
    url: watch(id),
    title: scene.title,
    channel: CHANNEL,
    duration: SECONDS,
    thumbnail: '',
    chapters: 0,
    subtitles: [
      { code: 'es', name: 'Español', auto: false },
      { code: 'en', name: 'Inglés', auto: false },
      { code: 'fr', name: 'Francés', auto: true },
    ],
    video: { mp4: rows('h264', 1), mkv: rows('vp9', 0.8), webm: rows('vp9', 0.8) },
    audio: Object.fromEntries(Object.entries(AUDIO).map(([format, rate]) => [format, size(rate)])),
  }
}

export const playlist: Playlist = {
  type: 'playlist',
  id: 'postales',
  url: PLAYLIST_URL,
  title: 'Postales animadas',
  channel: CHANNEL,
  count: SCENES.length + 1,
  videos: [
    ...SCENES.map((scene, index) => ({ id: scene.id, position: index + 1, title: scene.title, channel: CHANNEL, duration: SECONDS, unavailable: null })),
    { id: '', position: SCENES.length + 1, title: 'Vídeo privado', channel: null, duration: null, unavailable: 'Es privado' },
  ],
  truncated: false,
}

export function sizeFor(id: string, options: Options): number {
  const found = video(id)
  if (options.kind === 'thumbnail') return 47_000
  if (options.kind === 'audio') return found.audio[options.audio_format === 'mp3' ? `mp3-${options.bitrate}` : options.audio_format]!
  const all = found.video[options.container]
  return (all.find((row) => options.quality === 'max' || row.quality <= options.quality) ?? all.at(-1)!).size!
}

/** «vídeo», «playlist» o nada, según el enlace. Solo valen los de ejemplo. */
export function parse(text: string): Video | Playlist | null {
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || !/(^|\.)youtube\.com$/.test(url.hostname)) return null
  if (url.searchParams.get('list') === playlist.id) return playlist
  const id = url.searchParams.get('v')
  return id && sceneOf(id) ? video(id) : null
}
