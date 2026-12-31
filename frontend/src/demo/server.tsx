import type { ExportInfo, Job, Options, Settings, Ytdlp } from '../lib/api'
import { newProject, type Media, type Project } from '../lib/editor'
import type { Events } from '../lib/server'
import { CHANNEL, parse, playlist, PLAYLIST_URL, sceneOf, SECONDS, sizeFor, VIDEO_URL } from './catalog'

/** Sustituye al servidor en la demo: mismas respuestas, todo en memoria y sin salir del navegador. */

const assets = import.meta.glob<string>('./media/*', { query: '?url', import: 'default', eager: true })
const asset = (name: string) => assets[`./media/${name}`] ?? ''

const KEEP = 900
const now = () => Date.now() / 1000
let counter = 0
const newId = () => `d${Date.now().toString(36)}${counter++}`

// --- Estado -------------------------------------------------------------------------------------

/** Qué hay detrás de cada archivo «descargado». Se conserva aunque caduque, por si se está viendo. */
const files = new Map<string, { scene: string; title: string; kind: Options['kind'] }>()
const projects = new Map<string, Project>()
let settings: Settings = { use_gpu: false, max_concurrent: 2, min_free_gb: 2 }
let ytdlp: Ytdlp = { version: '2026.12.08', state: 'idle', message: '', at: null }
let jobs: Job[] = []

const sceneIn = (job: Job) => new URL(job.url).searchParams.get('v')!

function sidecars(job: Job): string[] {
  const options = job.options as Options
  if (job.kind === 'export' || options.kind === 'thumbnail') return []
  const subtitles = options.subtitles && (options.kind === 'audio' || options.subtitles.mode === 'srt') ? options.subtitles.langs.map((lang) => `${job.title}.${lang}.srt`) : []
  return options.kind === 'video' && options.container === 'webm' ? [...subtitles, `${job.title}.jpg`] : subtitles
}

function extension(options: Job['options']) {
  if ('export' in options) return options.format
  return options.kind === 'thumbnail' ? 'jpg' : options.kind === 'audio' ? options.audio_format : options.container
}

function newJob(scene: string, options: Job['options'], extra: Partial<Job> = {}): Job {
  const at = now()
  return {
    id: newId(),
    kind: 'download',
    status: 'queued',
    stage: null,
    url: `https://www.youtube.com/watch?v=${scene}`,
    options,
    title: sceneOf(scene)!.title,
    channel: CHANNEL,
    thumbnail: null,
    duration: SECONDS,
    progress: null,
    speed: null,
    eta: null,
    downloaded: null,
    total: null,
    error: null,
    warning: null,
    media_id: null,
    group: null,
    position: null,
    file: null,
    created_at: at,
    updated_at: at,
    finished_at: null,
    ...extra,
  }
}

function finish(job: Job, media = newId()): Job {
  const scene = sceneIn(job)
  files.set(media, { scene, title: job.title, kind: job.options.kind })
  const size = 'export' in job.options ? 1_400_000 : sizeFor(scene, job.options)
  return { ...job, status: 'done', stage: null, progress: 1, eta: null, speed: null, media_id: media, finished_at: now(), file: { name: `${job.title}.${extension(job.options)}`, size, sidecars: sidecars(job), lasts: KEEP, held: null } }
}

const DEFAULT: Options = { kind: 'video', container: 'mp4', quality: 1080, audio_format: 'mp3', bitrate: 192, subtitles: null }
// Con identificadores fijos, el editor de estas sigue abierto al recargar.
jobs = [finish(newJob('marea', DEFAULT), 'marea'), finish(newJob('orbita', { ...DEFAULT, kind: 'audio' }, { created_at: now() - 60 }), 'orbita')]

// --- Cola ---------------------------------------------------------------------------------------

const listeners = new Set<(changed: Job[], removed: string[]) => void>()
const emit = (changed: Job[], removed: string[] = []) => listeners.forEach((l) => l(changed, removed))

function put(changed: Job[]) {
  if (!changed.length) return
  const byId = new Map(changed.map((job) => [job.id, { ...job, updated_at: now() }]))
  jobs = jobs.map((job) => byId.get(job.id) ?? job)
  emit([...byId.values()])
}

function add(fresh: Job[]) {
  jobs = [...fresh, ...jobs]
  emit(fresh)
}

function remove(gone: Job[]) {
  const ids = new Set(gone.map((job) => job.id))
  jobs = jobs.filter((job) => !ids.has(job.id))
  emit([], [...ids])
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'
const cancel = (list: Job[]) => put(list.filter(isActive).map((job) => ({ ...job, status: 'canceled', stage: null, eta: null, finished_at: now() })))
const retry = (list: Job[]) => put(list.filter((job) => !isActive(job) && !job.file).map((job) => ({ ...job, status: 'queued', progress: null, error: null, media_id: null, finished_at: null })))

/** Segundos que pasa cada descarga en cada fase. */
const PHASES = { preparing: 1, downloading: 6, processing: 1.4, saving: 0.5 }
const started = new Map<string, number>()

function advance(job: Job): Job {
  const elapsed = now() - (started.get(job.id) ?? now())
  const working = job.kind === 'export' ? 'exporting' : 'downloading'
  const main = elapsed - PHASES.preparing
  if (main < 0) return { ...job, stage: 'preparing' }
  if (main < PHASES.downloading) {
    // Un poco irregular, como una descarga de verdad.
    const even = main / PHASES.downloading
    const progress = Math.min(1, Math.max(0, even + Math.sin(even * 9) * 0.03))
    const eta = Math.max(1, PHASES.downloading - main)
    if (job.kind === 'export') return { ...job, stage: working, progress, eta }
    const total = sizeFor(sceneIn(job), job.options as Options)
    return { ...job, stage: working, progress, eta, total, downloaded: Math.round(total * progress), speed: (total / PHASES.downloading) * (1 + Math.sin(elapsed * 3) * 0.15) }
  }
  const after = main - PHASES.downloading
  if (job.kind === 'download' && job.options.kind !== 'thumbnail' && after < PHASES.processing) return { ...job, stage: job.options.kind === 'audio' ? 'converting' : 'processing', progress: after / PHASES.processing, eta: null, speed: null }
  if (after < PHASES.processing + PHASES.saving) return { ...job, stage: 'saving', progress: 1, eta: null, speed: null }
  started.delete(job.id)
  return finish(job)
}

function tick() {
  const running = jobs.filter((job) => job.status === 'running')
  const free = settings.max_concurrent - running.length
  const next = free > 0 ? jobs.filter((job) => job.status === 'queued').sort((a, b) => a.created_at - b.created_at || (a.position ?? 0) - (b.position ?? 0)).slice(0, free) : []
  next.forEach((job) => started.set(job.id, now()))
  const expired = jobs.filter((job) => job.file && now() > Math.max((job.finished_at ?? 0) + KEEP, job.file.held ?? 0))
  put([...running.map(advance), ...next.map((job): Job => ({ ...job, status: 'running', stage: 'preparing', progress: null })), ...expired.map((job) => ({ ...job, file: null }))])
}

function hold(media: string) {
  put(jobs.filter((job) => job.media_id === media && job.file).map((job) => ({ ...job, file: { ...job.file!, held: now() + KEEP } })))
}

export function openEvents(): Events {
  const handlers: Partial<Record<'snapshot' | 'update', (event: { data: string }) => void>> = {}
  const send = (type: 'snapshot' | 'update', data: unknown) => handlers[type]?.({ data: JSON.stringify(data) })
  const listener = (changed: Job[], removed: string[]) => send('update', { changed, removed })
  const first = setTimeout(() => {
    send('snapshot', { now: now(), keep: KEEP, outdated: false, jobs: [...jobs].sort((a, b) => b.created_at - a.created_at) })
    listeners.add(listener)
  })
  const timer = setInterval(tick, 250)
  return {
    readyState: 1,
    onerror: null,
    addEventListener: (type, handler) => void (handlers[type] = handler),
    close() {
      clearTimeout(first)
      clearInterval(timer)
      listeners.delete(listener)
    },
  }
}

// --- Archivos -----------------------------------------------------------------------------------

const SUBTITLES = '1\n00:00:01,000 --> 00:00:06,000\nSubtítulos de ejemplo de la demo.\n'

export function fileUrl(path: string): string {
  const url = new URL(path, 'https://demo.invalid')
  const [, scope, id, what, index] = url.pathname.split('/')
  if (scope === 'groups') return asset('playlist.zip')
  const file = files.get(id)
  if (!file) return ''
  const { scene, kind } = file
  if (what === 'frame') return asset(`${scene}-${String(Math.min(SECONDS - 1, Math.floor(Number(url.searchParams.get('t'))))).padStart(2, '0')}.jpg`)
  if (what === 'waveform') return asset(`${scene}.wave`)
  if (what === 'sidecars') {
    const name = jobs.find((job) => job.media_id === id)?.file?.sidecars[Number(index)]
    return name?.endsWith('.jpg') ? asset(`${scene}.jpg`) : `data:text/plain;charset=utf-8,${encodeURIComponent(SUBTITLES)}`
  }
  if (what === 'thumbnail' || kind === 'thumbnail') return asset(`${scene}.jpg`)
  return asset(`${scene}.${kind === 'audio' ? 'mp3' : 'mp4'}`)
}

export const thumbnails = (id: string): string[] => (sceneOf(id) ? [asset(`${id}.jpg`)] : [])

function describe(id: string): Media {
  const file = files.get(id)
  if (!file || file.kind === 'thumbnail') throw new Problem('Este archivo ya se ha borrado. Vuelve a descargarlo desde la demo.', 404)
  const video = file.kind === 'video'
  return { id, kind: file.kind, title: file.title, duration: SECONDS, width: video ? 960 : null, height: video ? 540 : null, fps: 24, vcodec: video ? 'h264' : null, acodec: video ? 'aac' : 'mp3', source_url: null, proxy: false }
}

// --- Peticiones ---------------------------------------------------------------------------------

class Problem extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

interface DownloadBody {
  urls: string[]
  playlists: { url: string; videos: { id: string; position: number }[] }[]
  options: Options
}
interface ExportBody {
  project: Project
  options: { kind: 'video' | 'audio' | 'gif' | 'frame'; mode: 'fast' | 'precise'; height: number | null; audio_format: string }
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function answer(method: string, path: string, body: unknown): Promise<unknown> {
  const [scope, id, action] = path.slice(1).split('/')
  const route = `${method} ${path}`

  if (route === 'POST /inspect') {
    await wait(700)
    const found = parse((body as { url: string }).url)
    if (!found) throw new Problem('La demo no se conecta a YouTube. Borra el enlace y prueba con uno de los ejemplos.')
    return found
  }
  if (route === 'POST /downloads') {
    const { urls, playlists, options } = body as DownloadBody
    const single = urls.flatMap((url) => parse(url) ?? []).map((found) => newJob(found.id, options))
    const grouped = playlists.flatMap(({ videos }) => {
      const group = { id: newId(), title: playlist.title, channel: playlist.channel }
      return videos.filter((v) => sceneOf(v.id)).map((v) => newJob(v.id, options, { group, position: v.position }))
    })
    add([...single, ...grouped])
    return {}
  }

  if (route === 'DELETE /jobs/finished') return remove(jobs.filter((job) => !isActive(job)))
  if (scope === 'jobs' || scope === 'groups') {
    const chosen = jobs.filter((job) => (scope === 'jobs' ? job.id : job.group?.id) === id)
    if (method === 'DELETE') return remove(chosen)
    return action === 'cancel' ? cancel(chosen) : retry(chosen)
  }

  if (scope === 'edit') {
    if (method === 'PUT') return void projects.set(id, body as Project)
    const media = describe(id)
    hold(id)
    if (action === 'hold') return
    const project = projects.get(id) ?? newProject(media)
    return { media: [...new Set([id, ...project.clips.map((clip) => clip.media_id)])].map(describe), project, lost: false }
  }
  if (scope === 'media') {
    if (action === 'hold') return hold(id)
    if (action === 'describe') return describe(id)
    throw new Problem('Este navegador no puede reproducir el vídeo de ejemplo.')
  }

  // El corte rápido empieza en el fotograma clave anterior: en los vídeos de ejemplo hay uno cada dos segundos.
  if (route === 'POST /exports/starts') return (body as Project).clips.map((clip) => Math.floor(clip.start / 2) * 2)
  if (route === 'POST /exports') {
    const { project, options } = body as ExportBody
    const source = files.get(project.clips[0].media_id)
    if (!source) throw new Problem('El archivo original ya se ha borrado.', 404)
    const kind = options.kind === 'audio' ? 'audio' : options.kind === 'frame' ? 'thumbnail' : 'video'
    const format = { video: 'mp4', audio: options.audio_format, gif: 'gif', frame: 'png' }[options.kind]
    const info: ExportInfo = { kind, format, mode: options.mode, height: options.height, export: { kind: options.kind } }
    const length = project.clips.reduce((sum, clip) => sum + (clip.end - clip.start) / clip.speed, 0)
    const job = newJob(source.scene, info, { kind: 'export', title: `${source.title} (editado)`, duration: length, warning: 'En la demo no se genera el montaje: el archivo es el vídeo de ejemplo sin editar.' })
    add([job])
    return { id: job.id }
  }

  if (route === 'GET /settings') return settings
  if (route === 'PUT /settings') return (settings = body as Settings)
  if (route === 'GET /settings/cookies') return { present: false }
  if (scope === 'settings') throw new Problem('La demo no guarda cookies. Tu archivo no ha salido de este navegador.')
  if (route === 'GET /system') return { disk_total: 42e9, disk_free: 31.4e9, media_used: jobs.reduce((sum, job) => sum + (job.file?.size ?? 0), 0), media_dir: '/srv/descargas', keep_minutes: KEEP / 60, gpu: false }
  if (route === 'GET /system/ytdlp') return ytdlp
  if (route === 'POST /system/ytdlp/update') {
    setTimeout(() => (ytdlp = { ...ytdlp, state: 'done', message: 'Ya estaba al día.', at: now() }), 2500)
    return (ytdlp = { ...ytdlp, state: 'running' })
  }
  throw new Problem('Esto no está disponible en la demo.', 404)
}

export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  await wait(60)
  init.signal?.throwIfAborted()
  try {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    const data = await answer(init.method ?? 'GET', path, body)
    return data === undefined ? new Response(null, { status: 204 }) : Response.json(data)
  } catch (error) {
    if (error instanceof Problem) return Response.json({ detail: error.message }, { status: error.status })
    throw error
  }
}

// --- Avisos -------------------------------------------------------------------------------------

export function DemoNotice() {
  return (
    <p className="mt-4 w-fit rounded-lg bg-sheet px-4 py-3 text-[15px]">
      <strong>Demo con vídeos de ejemplo.</strong> No se conecta a YouTube ni descarga nada de allí. Es un proyecto de{' '}
      <a href="https://asiernogues.com" className="font-bold underline decoration-2 underline-offset-4">
        Asier Nogues
      </a>
      .
    </p>
  )
}

export function DemoExamples({ onPick }: { onPick: (url: string) => void }) {
  const style = 'min-h-11 rounded-md bg-fill px-4 font-bold transition-colors duration-150 hover:bg-line'
  return (
    <div className="mt-5 flex flex-wrap items-center gap-2">
      <span className="mr-1 font-bold">Prueba con:</span>
      <button type="button" className={style} onClick={() => onPick(VIDEO_URL)}>
        Un vídeo
      </button>
      <button type="button" className={style} onClick={() => onPick(PLAYLIST_URL)}>
        Una playlist
      </button>
    </div>
  )
}
