import { useSyncExternalStore } from 'react'
import { clamp, layout, lengthOf, locate, total, type Clip, type Project } from './editor'

/** Reproduce el montaje saltando de trozo en trozo sobre los archivos originales. */
export class Playback {
  time = 0
  playing = false
  /** Archivo que se ve ahora. */
  current = ''
  /** Oscuridad del fundido: 0 se ve todo, 1 negro. */
  dim = 0
  private clip: string
  private project: Project
  private elements = new Map<string, HTMLMediaElement>()
  private gains = new Map<HTMLMediaElement, GainNode>()
  private audio: AudioContext | null = null
  private wanted: number | null = null
  private raf = 0
  private listeners = new Set<() => void>()

  constructor(project: Project) {
    this.project = project
    this.clip = project.clips[0].id
    this.current = project.clips[0].media_id
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit() {
    this.listeners.forEach((l) => l())
  }

  attach(id: string, element: HTMLMediaElement) {
    this.elements.set(id, element)
    const ready = () => {
      if (this.current === id && !this.playing) this.show()
    }
    const seeked = () => {
      if (this.current === id && this.wanted !== null) this.jump(element, this.wanted)
    }
    // Con la pestaña oculta el navegador deja de dibujar, pero el sonido sigue: los cortes deben cumplirse igual.
    const moved = () => {
      if (this.playing && this.current === id) this.step()
    }
    element.addEventListener('loadedmetadata', ready)
    element.addEventListener('seeked', seeked)
    element.addEventListener('timeupdate', moved)
    element.addEventListener('ended', moved)
    if (element.readyState) ready()
    return () => {
      element.removeEventListener('loadedmetadata', ready)
      element.removeEventListener('seeked', seeked)
      element.removeEventListener('timeupdate', moved)
      element.removeEventListener('ended', moved)
      this.elements.delete(id)
      this.gains.delete(element)
    }
  }

  /** Al cambiar el montaje se queda en el mismo instante, salvo que se pida otro. */
  update(project: Project, at?: number) {
    if (project === this.project) return
    const before = this.project
    this.project = project
    const place = layout(project.clips).find((p) => p.clip.id === this.clip)
    const old = before.clips.find((c) => c.id === this.clip)
    const moved = !place || !old || place.clip.start !== old.start || place.clip.end !== old.end || place.clip.speed !== old.speed
    if (at !== undefined) this.seek(at)
    else if (this.playing && !moved) this.time = this.now(place.clip, place.offset)
    else this.seek(this.time)
    this.dress()
    this.emit()
  }

  private now(clip: Clip, offset: number) {
    const element = this.elements.get(clip.media_id)
    return offset + ((element?.currentTime ?? clip.start) - clip.start) / clip.speed
  }

  private jump(element: HTMLMediaElement, to: number) {
    // Mientras busca un punto no se le pide otro: al arrastrar se quedaría sin enseñar ninguno.
    if (element.seeking) {
      this.wanted = to
      return
    }
    this.wanted = null
    if (Math.abs(element.currentTime - to) > 0.001) element.currentTime = to
  }

  private show() {
    const { clip, offset } = locate(this.project, this.time)
    this.clip = clip.id
    if (this.current !== clip.media_id) {
      this.elements.get(this.current)?.pause()
      this.wanted = null
      this.current = clip.media_id
    }
    const element = this.elements.get(clip.media_id)
    // Justo en el final de un trozo el navegador ya enseñaría el fotograma siguiente.
    if (element?.readyState) this.jump(element, clamp(clip.start + (this.time - offset) * clip.speed, clip.start, clip.end - 0.02))
    this.dress()
    if (this.playing) this.start()
  }

  seek(time: number) {
    this.time = clamp(time, 0, total(this.project))
    this.show()
    this.emit()
  }

  /** Velocidad, volumen y fundidos del instante actual. */
  private dress() {
    const { clip, offset } = locate(this.project, this.time)
    const element = this.elements.get(clip.media_id)
    const length = lengthOf(clip)
    const share = Math.min(1, length / (clip.fade_in + clip.fade_out || 1))
    const inside = this.time - offset
    let level = 1
    if (clip.fade_in) level = Math.min(level, inside / (clip.fade_in * share))
    if (clip.fade_out) level = Math.min(level, (length - inside) / (clip.fade_out * share))
    level = clamp(level, 0, 1)
    this.dim = 1 - level
    if (!element) return
    if (element.playbackRate !== clip.speed) element.playbackRate = clip.speed
    const volume = clip.muted ? 0 : clip.volume * level
    const gain = this.gains.get(element)
    if (gain) gain.gain.value = volume
    else element.volume = Math.min(volume, 1)
  }

  /** Por encima del 100 % hace falta la API de audio; si no se usa, mejor no tocarla. */
  private boost() {
    if (!this.project.clips.some((c) => c.volume > 1)) return
    this.audio ??= new AudioContext()
    void this.audio.resume()
    for (const element of this.elements.values()) {
      if (this.gains.has(element)) continue
      const gain = this.audio.createGain()
      this.audio.createMediaElementSource(element).connect(gain).connect(this.audio.destination)
      element.volume = 1
      this.gains.set(element, gain)
    }
  }

  private start() {
    const element = this.elements.get(this.current)
    element?.play().catch((error: DOMException) => {
      if (error.name === 'NotAllowedError') this.pause()
    })
  }

  play() {
    if (this.playing) return
    if (this.time >= total(this.project) - 0.03) this.time = 0
    this.playing = true
    this.boost()
    this.show()
    cancelAnimationFrame(this.raf)
    this.raf = requestAnimationFrame(this.tick)
    this.emit()
  }

  pause = () => {
    if (!this.playing) return
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.elements.forEach((e) => e.pause())
    this.emit()
  }

  toggle = () => (this.playing ? this.pause() : this.play())

  private tick = () => {
    if (!this.playing) return
    this.raf = requestAnimationFrame(this.tick)
    this.step()
  }

  private step() {
    const places = layout(this.project.clips)
    const place = places.find((p) => p.clip.id === this.clip)
    const element = this.elements.get(this.current)
    if (!place || !element || element.seeking || this.wanted !== null || element.readyState < 2) return
    const { clip, offset, index } = place
    const next = places[index + 1]
    if (element.currentTime >= clip.end - 0.012 || element.ended) {
      if (!next) {
        this.time = total(this.project)
        this.pause()
        return
      }
      this.time = next.offset
      // Si el siguiente trozo sigue justo donde acaba este, no hay que buscar nada: no se nota el corte.
      if (next.clip.media_id === clip.media_id && Math.abs(next.clip.start - clip.end) < 0.03 && !element.ended) {
        this.clip = next.clip.id
        this.dress()
      } else this.show()
    } else {
      this.time = clamp(this.now(clip, offset), offset, offset + lengthOf(clip))
      if (element.paused) this.start()
      // El archivo siguiente se coloca antes de que haga falta.
      const ahead = next && next.clip.media_id !== clip.media_id ? this.elements.get(next.clip.media_id) : null
      if (ahead?.readyState && !ahead.seeking && next!.offset - this.time < 2 && Math.abs(ahead.currentTime - next!.clip.start) > 0.05) ahead.currentTime = next!.clip.start
      this.dress()
    }
    this.emit()
  }

  close() {
    this.pause()
    void this.audio?.close()
  }
}

/** Lee algo de la reproducción y solo redibuja cuando cambia. */
export function usePlayback<T extends string | number | boolean>(playback: Playback, read: (playback: Playback) => T): T {
  return useSyncExternalStore(playback.subscribe, () => read(playback))
}
