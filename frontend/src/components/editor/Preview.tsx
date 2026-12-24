import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { changeText, clamp, total, turnedSize, type Change, type Crop, type Media, type Project, type Size } from '../../lib/editor'
import { usePlayback, type Playback } from '../../lib/playback'
import { drawText, loadFont, type Box } from '../../lib/text'
import { Reels } from '../Cassette'

export function useSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    setSize({ width: element.clientWidth, height: element.clientHeight })
    return () => observer.disconnect()
  }, [ref])
  return size
}

function Source({ media, url, playback, onFail }: { media: Media; url: string; playback: Playback; onFail: () => void }) {
  const ref = useRef<HTMLVideoElement>(null)
  const shown = usePlayback(playback, (p) => p.current === media.id)
  useEffect(() => {
    const element = ref.current!
    element.src = url
    const detach = playback.attach(media.id, element)
    return () => {
      detach()
      // Sin esto el navegador sigue descargando el archivo y no se puede borrar.
      element.removeAttribute('src')
      element.load()
    }
  }, [media.id, url, playback])
  return (
    <video
      ref={ref}
      playsInline
      preload="auto"
      tabIndex={-1}
      onError={(event) => event.currentTarget.getAttribute('src') && onFail()}
      // Algunos navegadores abren el archivo pero solo entienden el sonido.
      onLoadedMetadata={(event) => media.kind === 'video' && !event.currentTarget.videoWidth && onFail()}
      className={`absolute inset-0 size-full object-contain ${shown ? '' : 'invisible'}`}
    />
  )
}

interface Props {
  project: Project
  media: Map<string, Media>
  urls: Record<string, string>
  playback: Playback
  change: Change
  settle: () => void
  cropping: boolean
  /** Proporción fija del recorte; sin ella es libre. */
  ratio: number | null
  selectedText: string | null
  onSelectText: (id: string) => void
  onFail: (id: string) => void
}

/** El montaje tal como saldrá. */
export function Preview({ project, media, urls, playback, change, settle, cropping, ratio, selectedText, onSelectText, onFail }: Props) {
  const stage = useRef<HTMLDivElement>(null)
  const room = useSize(stage)
  const used = [...new Set(project.clips.map((clip) => clip.media_id))]
  const audio = media.get(project.clips[0].media_id)?.kind === 'audio'
  const sources = used.map((id) => urls[id] && <Source key={`${id}${urls[id]}`} media={media.get(id)!} url={urls[id]} playback={playback} onFail={() => onFail(id)} />)

  const whole = turnedSize(project, media)
  const crop: Crop = (!cropping && project.crop) || { x: 0, y: 0, w: 1, h: 1 }
  const aspect = (whole.width * crop.w) / (whole.height * crop.h)
  const width = Math.floor(Math.min(room.width, room.height * aspect))
  const height = Math.floor(width / aspect)
  const [w, h] = [width / crop.w, height / crop.h]
  const sideways = project.rotate % 180 !== 0

  return (
    <div ref={stage} className="relative grid h-[34dvh] min-h-44 place-items-center overflow-hidden lg:h-auto lg:min-h-0 lg:flex-1">
      {audio ? (
        <>
          <Tape playback={playback} project={project} />
          {sources}
        </>
      ) : (
        <div className="absolute" style={{ width, height }}>
          <div className="absolute inset-0 overflow-hidden rounded-sm bg-black">
            <div className="absolute" style={{ width: w, height: h, left: -crop.x * w, top: -crop.y * h }}>
              <div
                className="absolute top-1/2 left-1/2"
                style={{
                  width: sideways ? h : w,
                  height: sideways ? w : h,
                  transform: `translate(-50%, -50%) scale(${project.flip_h ? -1 : 1}, ${project.flip_v ? -1 : 1}) rotate(${project.rotate}deg)`,
                }}
              >
                {sources}
              </div>
            </div>
            <Dim playback={playback} />
          </div>
          {cropping
            ? project.crop && <CropBox crop={project.crop} size={{ width, height }} ratio={ratio && (ratio * whole.height) / whole.width} change={change} settle={settle} />
            : width > 0 && <Texts project={project} size={{ width, height }} playback={playback} change={change} settle={settle} selected={selectedText} onSelect={onSelectText} />}
        </div>
      )}
    </div>
  )
}

function Tape({ playback, project }: { playback: Playback; project: Project }) {
  const progress = usePlayback(playback, (p) => Math.round((p.time / total(project)) * 200) / 200)
  const playing = usePlayback(playback, (p) => p.playing)
  return <Reels progress={progress} spinning={playing} className="w-[min(34rem,90%)]" />
}

function Dim({ playback }: { playback: Playback }) {
  const dim = usePlayback(playback, (p) => Math.round(p.dim * 50) / 50)
  return <div className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: dim }} />
}

function Texts({ project, size, playback, change, settle, selected, onSelect }: Pick<Props, 'project' | 'playback' | 'change' | 'settle'> & { size: Size; selected: string | null; onSelect: (id: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const boxes = useRef(new Map<string, Box>())
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => void loadFont().then(() => setReady(true)), [])
  const visible = usePlayback(playback, (p) => project.texts.filter((t) => t.text.trim() && p.time >= t.start && p.time < t.end).map((t) => t.id).join())

  useEffect(() => {
    const element = canvas.current!
    const scale = devicePixelRatio
    element.width = size.width * scale
    element.height = size.height * scale
    const context = element.getContext('2d')!
    context.scale(scale, scale)
    boxes.current.clear()
    for (const text of project.texts) {
      if (!visible.split(',').includes(text.id)) continue
      const box = drawText(context, text, size)
      boxes.current.set(text.id, box)
      if (text.id === selected) {
        context.strokeStyle = '#fff'
        context.lineWidth = 2
        context.setLineDash([6, 4])
        context.strokeRect(box.x, box.y, box.width, box.height)
        context.setLineDash([])
      }
    }
  }, [project.texts, size.width, size.height, visible, selected, ready])

  const point = (event: PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }
  const hit = ({ x, y }: { x: number; y: number }) => [...boxes.current].reverse().find(([, b]) => x >= b.x - 6 && x <= b.x + b.width + 6 && y >= b.y - 6 && y <= b.y + b.height + 6)
  const end = () => {
    if (drag.current) settle()
    drag.current = null
  }
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className="absolute inset-0 size-full"
      style={{ touchAction: visible ? 'none' : undefined, cursor: visible ? 'move' : 'pointer' }}
      onPointerDown={(event) => {
        const at = point(event)
        const found = hit(at)
        if (!found) return
        const [id, box] = found
        onSelect(id)
        drag.current = { id, dx: box.x + box.width / 2 - at.x, dy: box.y + box.height / 2 - at.y }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!drag.current) return
        const { id, dx, dy } = drag.current
        const at = point(event)
        change((p) => changeText(p, id, { x: clamp((at.x + dx) / size.width, 0, 1), y: clamp((at.y + dy) / size.height, 0, 1) }), `move-${id}`)
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect()
        if (!hit({ x: event.clientX - rect.left, y: event.clientY - rect.top })) playback.toggle()
      }}
    />
  )
}

const MIN = 0.08
type Corner = 'nw' | 'ne' | 'sw' | 'se'

/** Cambia el tamaño sin mover la esquina contraria ni salirse de la imagen. `ratio` es ancho entre alto, en fracciones. */
function resize(crop: Crop, corner: Corner, w: number, h: number, ratio: number | null): Crop {
  const west = corner.endsWith('w')
  const north = corner.startsWith('n')
  const maxW = west ? crop.x + crop.w : 1 - crop.x
  const maxH = north ? crop.y + crop.h : 1 - crop.y
  if (ratio) {
    w = clamp(Math.max(w, h * ratio), Math.max(MIN, MIN * ratio), Math.min(maxW, maxH * ratio))
    h = w / ratio
  } else {
    w = clamp(w, MIN, maxW)
    h = clamp(h, MIN, maxH)
  }
  return { x: west ? crop.x + crop.w - w : crop.x, y: north ? crop.y + crop.h - h : crop.y, w, h }
}

function CropBox({ crop, size, ratio, change, settle }: { crop: Crop; size: Size; ratio: number | null; change: Change; settle: () => void }) {
  const drag = useRef<{ x: number; y: number; from: Crop; corner: Corner | null } | null>(null)
  const set = (next: Crop) => change((p) => ({ ...p, crop: next }), 'crop')
  const start = (corner: Corner | null) => (event: PointerEvent) => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { x: event.clientX, y: event.clientY, from: crop, corner }
  }
  const move = (event: PointerEvent) => {
    if (!drag.current) return
    const { from, corner } = drag.current
    const dx = (event.clientX - drag.current.x) / size.width
    const dy = (event.clientY - drag.current.y) / size.height
    if (!corner) set({ ...from, x: clamp(from.x + dx, 0, 1 - from.w), y: clamp(from.y + dy, 0, 1 - from.h) })
    else set(resize(from, corner, from.w + (corner.endsWith('w') ? -dx : dx), from.h + (corner.startsWith('n') ? -dy : dy), ratio))
  }
  const end = () => {
    drag.current = null
    settle()
  }
  const key = (event: KeyboardEvent) => {
    const step = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[event.key]
    if (!step) return
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) {
      const w = crop.w + step[0] + (ratio ? step[1] * ratio : 0)
      set(resize(crop, 'se', w, ratio ? w / ratio : crop.h + step[1], ratio))
    } else set({ ...crop, x: clamp(crop.x + step[0], 0, 1 - crop.w), y: clamp(crop.y + step[1], 0, 1 - crop.h) })
  }
  const events = { onPointerMove: move, onPointerUp: end, onPointerCancel: end }
  return (
    <div className="absolute inset-0 overflow-hidden">
      <div
        role="group"
        tabIndex={0}
        aria-label="Zona que se conserva. Muévela con las flechas y cambia su tamaño con Mayúsculas y las flechas."
        onKeyDown={key}
        onPointerDown={start(null)}
        {...events}
        className="absolute cursor-move touch-none outline-2 outline-white"
        style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%`, boxShadow: '0 0 0 200vmax rgb(0 0 0 / 0.62)' }}
      >
        {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
          <span
            key={corner}
            onPointerDown={start(corner)}
            {...events}
            className={`absolute grid size-11 touch-none place-items-center ${corner.startsWith('n') ? 'top-0' : 'bottom-0'} ${corner.endsWith('w') ? 'left-0' : 'right-0'} ${corner === 'nw' || corner === 'se' ? 'cursor-nwse-resize' : 'cursor-nesw-resize'}`}
          >
            <span className={`absolute size-5 border-white ${corner.startsWith('n') ? 'top-0 border-t-[5px]' : 'bottom-0 border-b-[5px]'} ${corner.endsWith('w') ? 'left-0 border-l-[5px]' : 'right-0 border-r-[5px]'}`} />
          </span>
        ))}
      </div>
    </div>
  )
}
