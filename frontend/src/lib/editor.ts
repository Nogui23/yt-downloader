import { useCallback, useReducer } from 'react'

export interface Clip {
  id: string
  media_id: string
  /** Segundos del archivo original. */
  start: number
  end: number
  speed: number
  volume: number
  muted: boolean
  fade_in: number
  fade_out: number
}

export interface Crop {
  x: number
  y: number
  w: number
  h: number
}

export interface TextItem {
  id: string
  text: string
  /** Segundos del montaje. */
  start: number
  end: number
  x: number
  y: number
  size: number
  color: string
  background: boolean
}

export interface Project {
  clips: Clip[]
  texts: TextItem[]
  rotate: 0 | 90 | 180 | 270
  flip_h: boolean
  flip_v: boolean
  crop: Crop | null
}

export interface Media {
  id: string
  kind: 'video' | 'audio'
  title: string
  duration: number | null
  width: number | null
  height: number | null
  fps: number
  vcodec: string | null
  acodec: string | null
  source_url: string | null
  proxy: boolean
}

export const MIN_CLIP = 0.1
export const newId = () => Math.random().toString(36).slice(2, 12)
export const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
export const lengthOf = (clip: Clip) => (clip.end - clip.start) / clip.speed
export const total = (project: Project) => project.clips.reduce((sum, clip) => sum + lengthOf(clip), 0)

export const wholeClip = (media: Media): Clip => ({
  id: newId(),
  media_id: media.id,
  start: 0,
  end: media.duration ?? 1,
  speed: 1,
  volume: 1,
  muted: false,
  fade_in: 0,
  fade_out: 0,
})

export const newProject = (media: Media): Project => ({
  clips: [wholeClip(media)],
  texts: [],
  rotate: 0,
  flip_h: false,
  flip_v: false,
  crop: null,
})

export interface Place {
  index: number
  clip: Clip
  /** Dónde empieza el trozo en el montaje. */
  offset: number
}

/** Cada trozo con su sitio en el montaje. */
export function layout(clips: Clip[]): Place[] {
  let offset = 0
  return clips.map((clip, index) => {
    const place = { index, clip, offset }
    offset += lengthOf(clip)
    return place
  })
}

export function locate(project: Project, time: number): Place {
  const places = layout(project.clips)
  return places.find((p) => time < p.offset + lengthOf(p.clip) - 1e-4) ?? places[places.length - 1]
}

// --- Cambios ------------------------------------------------------------------------------------

export const changeClip = (project: Project, id: string, change: Partial<Clip>): Project => ({
  ...project,
  clips: project.clips.map((clip) => (clip.id === id ? { ...clip, ...change } : clip)),
})

export const changeText = (project: Project, id: string, change: Partial<TextItem>): Project => ({
  ...project,
  texts: project.texts.map((text) => (text.id === id ? { ...text, ...change } : text)),
})

/** Mueve el principio o el final de un trozo a un instante de su archivo. */
export function trim(project: Project, id: string, edge: 'start' | 'end', at: number, length: number): Project {
  const clip = project.clips.find((c) => c.id === id)
  if (!clip) return project
  const to = edge === 'start' ? clamp(at, 0, clip.end - MIN_CLIP) : clamp(at, clip.start + MIN_CLIP, length)
  return to === clip[edge] ? project : changeClip(project, id, { [edge]: to })
}

export function splitAt(project: Project, time: number): Project | null {
  const { clip, index, offset } = locate(project, time)
  const cut = clip.start + (time - offset) * clip.speed
  if (cut - clip.start < MIN_CLIP || clip.end - cut < MIN_CLIP) return null
  const clips = [...project.clips]
  // El fundido de entrada se queda en la primera mitad y el de salida en la segunda.
  clips.splice(index, 1, { ...clip, end: cut, fade_out: 0 }, { ...clip, id: newId(), start: cut, fade_in: 0 })
  return { ...project, clips }
}

export function moveClip(project: Project, id: string, to: number): Project {
  const clips = project.clips.filter((clip) => clip.id !== id)
  clips.splice(clamp(to, 0, clips.length), 0, project.clips.find((clip) => clip.id === id)!)
  return { ...project, clips }
}

/** Gira lo que se ve a la derecha, con su recorte y sus espejos. */
export function turnRight(project: Project): Project {
  const { crop } = project
  return {
    ...project,
    rotate: ((project.rotate + 90) % 360) as Project['rotate'],
    flip_h: project.flip_v,
    flip_v: project.flip_h,
    crop: crop && { x: Math.max(0, 1 - crop.y - crop.h), y: crop.x, w: crop.h, h: crop.w },
  }
}

export function mirror(project: Project, axis: 'h' | 'v'): Project {
  const { crop } = project
  return axis === 'h'
    ? { ...project, flip_h: !project.flip_h, crop: crop && { ...crop, x: Math.max(0, 1 - crop.x - crop.w) } }
    : { ...project, flip_v: !project.flip_v, crop: crop && { ...crop, y: Math.max(0, 1 - crop.y - crop.h) } }
}

// --- Medidas ------------------------------------------------------------------------------------

export interface Size {
  width: number
  height: number
}

/** La imagen entera ya girada, antes de recortar. La marca el primer trozo. */
export function turnedSize(project: Project, media: Map<string, Media>): Size {
  const first = media.get(project.clips[0].media_id)
  const [width, height] = [first?.width || 1920, first?.height || 1080]
  return project.rotate % 180 ? { width: height, height: width } : { width, height }
}

export function outputSize(project: Project, media: Map<string, Media>, short?: number | null): Size {
  const whole = turnedSize(project, media)
  const width = whole.width * (project.crop?.w ?? 1)
  const height = whole.height * (project.crop?.h ?? 1)
  const scale = short ? Math.min(1, short / Math.min(width, height)) : 1
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2)
  return { width: even(width * scale), height: even(height * scale) }
}

/** El recorte más grande con esa proporción, centrado. */
export function cropFor(ratio: number, whole: Size): Crop {
  const natural = whole.width / whole.height
  const w = natural > ratio ? ratio / natural : 1
  const h = natural > ratio ? 1 : natural / ratio
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
}

export function fastProblem(project: Project, media: Map<string, Media>): string | null {
  if (project.texts.length || project.rotate || project.flip_h || project.flip_v || project.crop) return 'No sirve con texto, recorte de imagen o giro.'
  if (project.clips.some((c) => c.speed !== 1 || c.volume !== 1 || c.muted || c.fade_in || c.fade_out)) return 'No sirve con cambios de velocidad, volumen o fundidos.'
  const shape = (id: string) => {
    const m = media.get(id)
    return [m?.vcodec, m?.acodec, m?.width, m?.height].join()
  }
  if (new Set(project.clips.map((c) => shape(c.media_id))).size > 1) return 'Los vídeos unidos tienen formatos distintos.'
  return null
}

// --- Historial ----------------------------------------------------------------------------------

interface History {
  past: Project[]
  present: Project
  future: Project[]
  /** Los cambios seguidos con la misma clave (arrastrar, mover un control) son un solo paso. */
  key: string | null
}

type Action = { type: 'change'; to: (project: Project) => Project | null; key?: string } | { type: 'undo' | 'redo' | 'settle' }

function reduce(state: History, action: Action): History {
  const { past, present, future } = state
  if (action.type === 'settle') return state.key ? { ...state, key: null } : state
  if (action.type === 'undo') return past.length ? { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future], key: null } : state
  if (action.type !== 'change') return future.length ? { past: [...past, present], present: future[0], future: future.slice(1), key: null } : state
  const next = action.to(present)
  if (!next || next === present) return state
  const same = action.key !== undefined && action.key === state.key
  return { past: same ? past : [...past.slice(-199), present], present: next, future: [], key: action.key ?? null }
}

export function useHistory(initial: Project) {
  const [state, dispatch] = useReducer(reduce, { past: [], present: initial, future: [], key: null })
  return {
    project: state.present,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    change: useCallback((to: (project: Project) => Project | null, key?: string) => dispatch({ type: 'change', to, key }), []),
    undo: useCallback(() => dispatch({ type: 'undo' }), []),
    redo: useCallback(() => dispatch({ type: 'redo' }), []),
    /** Termina el gesto en curso: lo siguiente será otro paso. */
    settle: useCallback(() => dispatch({ type: 'settle' }), []),
  }
}

export type Change = ReturnType<typeof useHistory>['change']

// --- Tiempos escritos ---------------------------------------------------------------------------

export function timecode(seconds: number): string {
  const hundredths = Math.round(Math.max(seconds, 0) * 100)
  const s = Math.floor(hundredths / 100)
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)]
  const tail = `${String(s % 60).padStart(2, '0')},${String(hundredths % 100).padStart(2, '0')}`
  return h ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`
}

/** Admite «75», «1:15», «1:15,5» y «0:01:15.50». */
export function parseTime(text: string): number | null {
  const parts = text.trim().replace(',', '.').split(':')
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null
  return parts.reduce((sum, part) => sum * 60 + Number(part), 0)
}
