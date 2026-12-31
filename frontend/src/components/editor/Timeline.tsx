import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clamp, layout, lengthOf, moveClip, timecode, total, trim, type Media, type Project } from '../../lib/editor'
import { usePlayback, type Playback } from '../../lib/playback'
import { fileUrl } from '../../lib/server'
import { IconButton } from '../ui'
import { useSize } from './Preview'

const PAD = 32
const RULER = 32
const FRAMES = 60
const WAVE = 40
const TRACK = FRAMES + WAVE
const TEXTS = 34
const MAX_ZOOM = 240
const PEAKS = 50
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]

/** Fotogramas del servidor: pide primero lo que está a la vista y olvida lo que ya no. */
class Frames {
  private images = new Map<string, HTMLImageElement | null>()
  private queue: string[] = []
  private loading = 0
  constructor(private redraw: () => void) {}

  get = (key: string) => this.images.get(key)

  want(keys: string[]) {
    this.queue = keys.filter((key) => !this.images.has(key))
    this.pump()
  }

  private pump() {
    while (this.loading < 4 && this.queue.length) {
      const key = this.queue.shift()!
      const [id, time] = key.split('/')
      const image = new Image()
      this.images.set(key, null)
      this.loading++
      const done = () => {
        this.loading--
        if (image.naturalWidth) this.images.set(key, image)
        if (this.images.size > 800) this.images.delete(this.images.keys().next().value!)
        this.redraw()
        this.pump()
      }
      image.onload = image.onerror = done
      image.src = fileUrl(`/media/${id}/frame?t=${time}`)
    }
  }
}

function useWaves(ids: string): Map<string, Uint8Array> {
  const [waves, setWaves] = useState(() => new Map<string, Uint8Array>())
  const asked = useRef(new Set<string>())
  useEffect(() => {
    for (const id of ids.split(',')) {
      if (asked.current.has(id)) continue
      asked.current.add(id)
      fetch(fileUrl(`/media/${id}/waveform`))
        .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(response)))
        .then(
          (data) => setWaves((all) => new Map(all).set(id, new Uint8Array(data))),
          () => asked.current.delete(id),
        )
    }
  }, [ids])
  return waves
}

interface Props {
  project: Project
  media: Map<string, Media>
  playback: Playback
  selected: string
  selectedText: string | null
  change: (to: (project: Project) => Project | null, key?: string, time?: number) => void
  settle: () => void
  onSeek: (time: number) => void
  onSelect: (id: string) => void
  onSelectText: (id: string) => void
}

export function Timeline({ project, media, playback, selected, selectedText, change, settle, onSeek, onSelect, onSelectText }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const { width: view } = useSize(scroller)
  const length = total(project)
  const [zoom, setZoom] = useState<number | null>(null)
  const [frozen, setFrozen] = useState<number | null>(null)
  const [trimming, setTrimming] = useState<{ id: string; edge: 'start' | 'end'; from: number; x: number } | null>(null)
  const [moving, setMoving] = useState<{ id: string; dx: number; to: number } | null>(null)
  const dragged = useRef(false)
  const grabbed = useRef<number | null>(null)
  const nextScroll = useRef<number | null>(null)

  const fit = Math.max(view - PAD * 2, 50) / length
  const most = Math.max(MAX_ZOOM, fit)
  const scale = frozen ?? (zoom === null ? fit : clamp(zoom, fit, most))
  const places = useMemo(() => layout(project.clips), [project.clips])
  const waves = useWaves([...new Set(project.clips.map((clip) => clip.media_id))].join())
  const height = RULER + TRACK + (project.texts.length ? TEXTS : 0) + 10
  const active = trimming && project.clips.find((clip) => clip.id === trimming.id)
  // Al mover el principio, el borde sigue al puntero y lo de la derecha no se mueve.
  const shift = trimming?.edge === 'start' && active ? ((active.start - trimming.from) / active.speed) * scale : 0
  const left = (time: number) => PAD + time * scale + shift

  // --- Dibujo ---
  const pending = useRef(0)
  const draw = useRef(() => {})
  const redraw = useCallback(() => {
    cancelAnimationFrame(pending.current)
    pending.current = requestAnimationFrame(() => draw.current())
  }, [])
  const frames = useState(() => new Frames(redraw))[0]
  draw.current = () => {
    const element = canvas.current
    const scroll = scroller.current?.scrollLeft ?? 0
    if (!element || !view) return
    const ratio = devicePixelRatio
    if (element.width !== Math.round(view * ratio) || element.height !== Math.round(height * ratio)) {
      element.width = Math.round(view * ratio)
      element.height = Math.round(height * ratio)
    }
    const context = element.getContext('2d')!
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, view, height)

    // Regla
    const step = STEPS.find((s) => s * scale >= 72) ?? 7200
    context.font = '600 12px "Archivo Variable", system-ui, sans-serif'
    context.fillStyle = '#c2cdc7'
    context.strokeStyle = 'rgb(255 255 255 / 0.35)'
    context.lineWidth = 1
    context.beginPath()
    for (let i = Math.max(0, Math.floor((scroll - PAD) / scale / step)); i * step <= length + 0.001; i++) {
      const x = Math.round(PAD + i * step * scale - scroll) + 0.5
      if (x > view) break
      const label = step < 1 ? timecode(i * step).slice(0, -1) : timecode(i * step).slice(0, -3)
      context.fillText(label, x + 5, 17)
      context.moveTo(x, 6)
      context.lineTo(x, RULER - 6)
    }
    context.stroke()

    const wanted: string[] = []
    for (const { clip, offset } of places) {
      const x = left(offset) - scroll
      const width = lengthOf(clip) * scale
      if (x > view || x + width < 0) continue
      const file = media.get(clip.media_id)
      const [from, to] = [Math.max(x, 0), Math.min(x + width, view)]
      context.save()
      context.beginPath()
      context.roundRect(x + 1, RULER, Math.max(width - 2, 1), TRACK, 5)
      context.clip()
      context.fillStyle = '#26302b'
      context.fillRect(from, RULER, to - from, TRACK)
      const video = file?.kind === 'video'
      if (video) {
        const tile = Math.round(FRAMES * clamp((file.width || 16) / (file.height || 9), 0.45, 2.4))
        // Los instantes se redondean para aprovechar los mismos fotogramas con distinto zoom.
        const every = Math.max(0.5, 2 ** Math.floor(Math.log2((tile / scale) * clip.speed)))
        for (let i = Math.max(0, Math.floor(-x / tile)); x + i * tile < to; i++) {
          const time = Math.floor((clip.start + ((i * tile) / scale) * clip.speed) / every) * every
          const key = `${clip.media_id}/${time}`
          wanted.push(key)
          const image = frames.get(key)
          if (!image) continue
          const cover = Math.max(tile / image.naturalWidth, FRAMES / image.naturalHeight)
          const [w, h] = [tile / cover, FRAMES / cover]
          context.drawImage(image, (image.naturalWidth - w) / 2, (image.naturalHeight - h) / 2, w, h, x + i * tile, RULER, tile, FRAMES)
        }
      }
      const wave = waves.get(clip.media_id)
      const room = video ? WAVE : TRACK
      const middle = RULER + TRACK - room / 2
      const loud = clip.muted ? 0 : clip.volume
      context.fillStyle = '#9fdcbd'
      if (wave?.length)
        for (let px = Math.floor(from / 2) * 2; px < to; px += 2) {
          const begin = Math.floor((clip.start + ((px - x) / scale) * clip.speed) * PEAKS)
          const finish = Math.max(begin + 1, Math.floor((clip.start + ((px + 2 - x) / scale) * clip.speed) * PEAKS))
          let peak = 0
          for (let i = Math.max(begin, 0); i < finish && i < wave.length; i++) if (wave[i] > peak) peak = wave[i]
          const tall = Math.max(1, Math.min(1, (peak / 255) * loud) * (room - 6))
          context.fillRect(px, middle - tall / 2, 1.4, tall)
        }
      // Fundidos: lo oscuro es lo que no se ve ni se oye.
      const share = Math.min(1, lengthOf(clip) / (clip.fade_in + clip.fade_out || 1))
      context.fillStyle = 'rgb(0 0 0 / 0.72)'
      for (const [amount, edge, direction] of [[clip.fade_in, x, 1], [clip.fade_out, x + width, -1]] as const) {
        if (!amount) continue
        context.beginPath()
        context.moveTo(edge, RULER)
        context.lineTo(edge + direction * amount * share * scale, RULER)
        context.lineTo(edge, RULER + TRACK)
        context.fill()
      }
      context.restore()
    }
    frames.want([...new Set(wanted)])
  }
  useLayoutEffect(() => {
    if (nextScroll.current !== null && scroller.current) scroller.current.scrollLeft = nextScroll.current
    nextScroll.current = null
    redraw()
  })
  useEffect(() => () => cancelAnimationFrame(pending.current), [])

  // --- Cabezal ---
  const place = useRef((_follow: boolean) => {})
  place.current = (follow) => {
    const x = PAD + playback.time * scale + (trimming?.edge === 'start' ? shift : 0)
    if (head.current) head.current.style.transform = `translateX(${x}px)`
    const box = scroller.current
    if (!follow || !box || trimming || moving) return
    if (x < box.scrollLeft + 8 || x > box.scrollLeft + box.clientWidth - 8) box.scrollLeft = x - box.clientWidth * (playback.playing ? 0.1 : 0.5)
  }
  useLayoutEffect(() => place.current(false))
  useEffect(() => {
    let before = playback.time
    const stop = playback.subscribe(() => {
      place.current(playback.time !== before)
      before = playback.time
    })
    return () => void stop()
  }, [playback])

  // --- Zoom ---
  const zoomTo = (next: number, anchor?: number) => {
    const box = scroller.current
    if (!box) return
    const wanted = clamp(next, fit, most)
    const at = PAD + playback.time * scale - box.scrollLeft
    const x = anchor ?? (at >= 0 && at <= view ? at : view / 2)
    const time = (box.scrollLeft + x - PAD) / scale
    nextScroll.current = PAD + time * wanted - x
    setZoom(wanted <= fit * 1.001 ? null : wanted)
  }
  const wheel = useRef((_event: WheelEvent) => {})
  wheel.current = (event) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    zoomTo(scale * Math.exp(-event.deltaY / 300), event.clientX - scroller.current!.getBoundingClientRect().left)
  }
  useEffect(() => {
    const box = scroller.current!
    const listener = (event: WheelEvent) => wheel.current(event)
    box.addEventListener('wheel', listener, { passive: false })
    return () => box.removeEventListener('wheel', listener)
  }, [])

  // --- Gestos ---
  const timeAt = (clientX: number) => {
    const box = scroller.current!
    return clamp((clientX - box.getBoundingClientRect().left + box.scrollLeft - PAD) / scale, 0, length)
  }
  const step = (event: KeyboardEvent, frame: number) => {
    const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
    if (!way) return 0
    event.preventDefault()
    event.stopPropagation()
    return way * (event.shiftKey ? 1 : frame)
  }
  const cut = (id: string, edge: 'start' | 'end', at: number) => {
    const place = places.find((p) => p.clip.id === id)!
    const next = trim(project, id, edge, at, media.get(place.clip.media_id)?.duration ?? Infinity)
    const clip = next.clips[place.index]
    change(() => next, `trim-${id}-${edge}`, edge === 'start' ? place.offset : place.offset + Math.max(lengthOf(clip) - 0.03, 0))
  }
  const release = () => {
    setTrimming(null)
    setFrozen(null)
    settle()
  }
  const drop = () => {
    if (moving) onSelect(moving.id)
    if (moving) change((p) => moveClip(p, moving.id, moving.to), undefined, layout(moveClip(project, moving.id, moving.to).clips).find((p) => p.clip.id === moving.id)!.offset)
    setMoving(null)
  }

  const chosen = places.find((p) => p.clip.id === selected)
  const others = moving ? places.filter((p) => p.clip.id !== moving.id) : []
  // Hueco donde caerá el trozo que se arrastra.
  const gap = moving && (moving.to < others.length ? others[moving.to].offset : length)

  return (
    <div>
      <div ref={scroller} onScroll={redraw} className="relative overflow-x-auto overflow-y-hidden [scrollbar-color:#86a596_transparent]">
        <div className="relative select-none" style={{ width: Math.floor(PAD * 2 + length * scale), minWidth: '100%', height }}>
          <canvas ref={canvas} aria-hidden="true" className="pointer-events-none sticky left-0 block" style={{ width: view, height }} />
          <Head
            playback={playback}
            length={length}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              onSeek(timeAt(event.clientX))
            }}
            onPointerMove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && onSeek(timeAt(event.clientX))}
          />
          {places.map(({ clip, offset, index }) => (
            <button
              key={clip.id}
              type="button"
              aria-pressed={clip.id === selected}
              aria-label={`Trozo ${index + 1} de ${places.length}, dura ${timecode(lengthOf(clip))}`}
              className={`absolute rounded-[5px] focus-visible:outline-white ${clip.id === selected ? 'z-10 ring-3 ring-white ring-inset' : 'hover:ring-2 hover:ring-white/50 hover:ring-inset'} ${moving?.id === clip.id ? 'z-20 bg-white/30' : ''}`}
              style={{ left: left(offset) + 1, width: Math.max(lengthOf(clip) * scale - 2, 2), top: RULER, height: TRACK, transform: moving?.id === clip.id ? `translateX(${moving.dx}px)` : undefined }}
              onPointerDown={(event) => {
                dragged.current = false
                if (event.pointerType !== 'mouse' || event.button || places.length < 2) return
                event.currentTarget.setPointerCapture(event.pointerId)
                grabbed.current = event.clientX
              }}
              onPointerMove={(event) => {
                const from = grabbed.current
                if (from === null || (!moving && Math.abs(event.clientX - from) < 6)) return
                dragged.current = true
                const time = timeAt(event.clientX)
                const to = places.filter((p) => p.clip.id !== clip.id && p.offset + lengthOf(p.clip) / 2 < time).length
                setMoving({ id: clip.id, dx: event.clientX - from, to })
              }}
              onPointerUp={() => {
                grabbed.current = null
                drop()
              }}
              onPointerCancel={() => {
                grabbed.current = null
                setMoving(null)
              }}
              onClick={(event) => {
                if (dragged.current) return
                onSeek(event.detail ? clamp(timeAt(event.clientX), offset, offset + lengthOf(clip) - 0.001) : offset)
              }}
            />
          ))}
          {chosen &&
            !moving &&
            (['start', 'end'] as const).map((edge) => {
              const { clip, offset } = chosen
              const frame = 1 / (media.get(clip.media_id)?.fps || 25)
              const at = left(edge === 'start' ? offset : offset + lengthOf(clip))
              return (
                <div
                  key={edge}
                  role="slider"
                  tabIndex={0}
                  aria-label={edge === 'start' ? 'Principio del trozo' : 'Final del trozo'}
                  aria-valuemin={0}
                  aria-valuemax={media.get(clip.media_id)?.duration ?? clip.end}
                  aria-valuenow={clip[edge]}
                  aria-valuetext={timecode(clip[edge])}
                  className="group absolute z-20 w-8 cursor-ew-resize touch-none focus-visible:outline-white pointer-coarse:w-11"
                  // La zona sensible queda sobre todo fuera del trozo, para poder tocar los que son cortos.
                  style={{ left: at, top: RULER, height: TRACK, transform: `translateX(${edge === 'start' ? '-70%' : '-30%'})` }}
                  onKeyDown={(event) => {
                    const by = step(event, frame)
                    if (by) cut(clip.id, edge, clip[edge] + by)
                  }}
                  onBlur={settle}
                  onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId)
                    playback.pause()
                    setFrozen(scale)
                    setTrimming({ id: clip.id, edge, from: clip[edge], x: event.clientX })
                  }}
                  onPointerMove={(event) => {
                    if (trimming) cut(clip.id, edge, trimming.from + ((event.clientX - trimming.x) / scale) * clip.speed)
                  }}
                  onPointerUp={release}
                  onPointerCancel={release}
                >
                  <span className={`absolute inset-y-0 grid w-3.5 place-items-center bg-rec ${edge === 'start' ? 'left-[70%] -translate-x-full rounded-l-md' : 'left-[30%] rounded-r-md'}`}>
                    <span className="h-7 w-0.5 rounded bg-white" />
                  </span>
                </div>
              )
            })}
          {gap !== null && <div className="absolute z-30 w-1 -translate-x-1/2 rounded bg-rec" style={{ left: PAD + gap * scale, top: RULER - 4, height: TRACK + 8 }} />}
          {project.texts.map((text) => (
            <button
              key={text.id}
              type="button"
              aria-pressed={text.id === selectedText}
              onClick={() => onSelectText(text.id)}
              className="narrow absolute h-7 truncate rounded-[4px] bg-[#f2a516] px-2 text-left text-sm font-bold text-shell focus-visible:outline-white aria-pressed:ring-3 aria-pressed:ring-white"
              style={{ left: left(Math.min(text.start, length)), width: Math.max((Math.min(text.end, length) - Math.min(text.start, length)) * scale, 24), top: RULER + TRACK + 5 }}
            >
              <span className="sr-only">Texto: </span>
              {text.text || 'Sin texto'}
            </button>
          ))}
          <div ref={head} aria-hidden="true" className="pointer-events-none absolute top-0 left-0 z-30 w-0" style={{ height: RULER + TRACK + 4 }}>
            <span className="absolute top-0 -left-2 h-5 w-4 rounded-t-[3px] bg-rec [clip-path:polygon(0_0,100%_0,100%_60%,50%_100%,0_60%)]" />
            <span className="absolute inset-y-0 -left-px w-0.5 bg-rec shadow-[0_0_0_1px_rgb(0_0_0/0.5)]" />
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-1">
        <IconButton icon="minus" label="Alejar" disabled={scale <= fit * 1.001} onClick={() => zoomTo(scale / 1.6)} />
        <input
          type="range"
          aria-label="Zoom de la línea de tiempo"
          min={0}
          max={1}
          step={0.01}
          value={most > fit ? Math.log(scale / fit) / Math.log(most / fit) : 0}
          disabled={most <= fit}
          onChange={(event) => zoomTo(fit * (most / fit) ** Number(event.target.value))}
          className="h-11 w-32 accent-white sm:w-44"
        />
        <IconButton icon="plus" label="Acercar" disabled={scale >= most * 0.999} onClick={() => zoomTo(scale * 1.6)} />
      </div>
    </div>
  )
}

function Head({ playback, length, ...events }: { playback: Playback; length: number; onPointerDown: (event: PointerEvent) => void; onPointerMove: (event: PointerEvent) => void }) {
  const time = usePlayback(playback, (p) => Math.round(p.time * 10) / 10)
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Posición en el montaje"
      aria-valuemin={0}
      aria-valuemax={length}
      aria-valuenow={time}
      aria-valuetext={timecode(time)}
      className="absolute inset-x-0 top-0 cursor-col-resize touch-none focus-visible:-outline-offset-3 focus-visible:outline-white"
      style={{ height: RULER }}
      {...events}
    />
  )
}
