import { useState } from 'react'
import { changeClip, changeText, clamp, cropFor, layout, lengthOf, mirror, moveClip, newId, timecode, total, trim, turnedSize, turnRight, type Clip, type Media, type Project, type TextItem } from '../../lib/editor'
import type { Playback } from '../../lib/playback'
import { Icon } from '../icons'
import { Button, IconButton, Note, Segmented } from '../ui'
import { Slider, TimeField } from './controls'

type Edit = (to: (project: Project) => Project | null, key?: string, time?: number) => void

interface PanelProps {
  project: Project
  media: Map<string, Media>
  change: Edit
  settle: () => void
}

const decimal = (value: number, digits = 1) => value.toLocaleString('es-ES', { maximumFractionDigits: digits })

export function ClipPanel({ project, media, change, settle, clip }: PanelProps & { clip: Clip }) {
  const file = media.get(clip.media_id)
  const end = file?.duration ?? clip.end
  const places = layout(project.clips)
  const { index, offset } = places.find((p) => p.clip.id === clip.id)!
  const set = (next: Partial<Clip>, key?: string) => change((p) => changeClip(p, clip.id, next), key && `${key}-${clip.id}`)
  const move = (to: number) => {
    const next = moveClip(project, clip.id, to)
    change(() => next, undefined, layout(next.clips)[to].offset)
  }
  const silent = file?.kind === 'video' && !file.acodec
  const longest = Math.min(10, Math.max(1, Math.floor(lengthOf(clip))))
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0">
          <span className="heading block text-lg">
            Trozo {index + 1} de {places.length}
          </span>
          <span className="narrow block truncate text-muted">{places.length > 1 && file ? file.title : `Dura ${timecode(lengthOf(clip))}`}</span>
        </p>
        {places.length > 1 && (
          <div className="flex">
            <IconButton icon="left" label="Mover antes" disabled={index === 0} onClick={() => move(index - 1)} />
            <IconButton icon="right" label="Mover después" disabled={index === places.length - 1} onClick={() => move(index + 1)} />
          </div>
        )}
      </div>
      <div className="flex gap-3">
        <TimeField label="Empieza en" value={clip.start} min={0} max={clip.end} onChange={(at) => change((p) => trim(p, clip.id, 'start', at, end), undefined, offset)} />
        <TimeField label="Acaba en" value={clip.end} min={clip.start} max={end} onChange={(at) => change((p) => trim(p, clip.id, 'end', at, end))} />
      </div>
      <Slider label="Velocidad" value={clip.speed} min={0.25} max={4} step={0.05} show={(v) => `${decimal(v, 2)}×`} onChange={(speed) => set({ speed }, 'speed')} onDone={settle} />
      {silent ? (
        <Note>Este vídeo no tiene sonido.</Note>
      ) : (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Slider label="Volumen" value={clip.muted ? 0 : clip.volume} min={0} max={2} step={0.05} show={(v) => (clip.muted ? 'Silenciado' : `${Math.round(v * 100)} %`)} onChange={(volume) => set({ volume, muted: false }, 'volume')} onDone={settle} />
          </div>
          <IconButton icon={clip.muted ? 'mute' : 'volume'} label={clip.muted ? 'Quitar el silencio' : 'Silenciar'} aria-pressed={clip.muted} onClick={() => set({ muted: !clip.muted })} />
        </div>
      )}
      <Slider label="Fundido al empezar" value={clip.fade_in} min={0} max={longest} step={0.1} show={(v) => (v ? `${decimal(v)} s` : 'No')} onChange={(fade_in) => set({ fade_in }, 'in')} onDone={settle} />
      <Slider label="Fundido al acabar" value={clip.fade_out} min={0} max={longest} step={0.1} show={(v) => (v ? `${decimal(v)} s` : 'No')} onChange={(fade_out) => set({ fade_out }, 'out')} onDone={settle} />
      <Button
        className="w-full"
        onClick={() =>
          change((p) => {
            const clips = [...p.clips]
            clips.splice(index + 1, 0, { ...clip, id: newId() })
            return { ...p, clips }
          })
        }
      >
        <Icon name="copy" />
        Duplicar trozo
      </Button>
    </div>
  )
}

const RATIOS = [
  { value: '16:9', ratio: 16 / 9 },
  { value: '9:16', ratio: 9 / 16 },
  { value: '1:1', ratio: 1 },
] as const
export type Shape = 'full' | 'free' | (typeof RATIOS)[number]['value']
export const ratioOf = (shape: Shape) => RATIOS.find((r) => r.value === shape)?.ratio ?? null

/** Qué proporción tiene el recorte, para enseñarla al volver a abrir el montaje. */
export function shapeOf(project: Project, media: Map<string, Media>): Shape {
  if (!project.crop) return 'full'
  const whole = turnedSize(project, media)
  const now = (project.crop.w * whole.width) / (project.crop.h * whole.height)
  return RATIOS.find((r) => Math.abs(r.ratio / now - 1) < 0.01)?.value ?? 'free'
}

export function ImagePanel({ project, media, change, shape, onShape }: PanelProps & { shape: Shape; onShape: (shape: Shape) => void }) {
  const choose = (next: Shape) => {
    onShape(next)
    const ratio = ratioOf(next)
    change((p) => ({ ...p, crop: next === 'full' ? null : ratio ? cropFor(ratio, turnedSize(p, media)) : (p.crop ?? { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }) }))
  }
  const turn = (times: number) => {
    change((p) => Array.from({ length: times }).reduce<Project>(turnRight, p))
    if (shape === '16:9') onShape('9:16')
    if (shape === '9:16') onShape('16:9')
  }
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="heading text-lg">Recortar la imagen</p>
        <Segmented
          legend="Proporción"
          value={shape}
          onChange={choose}
          options={[{ value: 'full' as Shape, label: 'Entera' }, ...RATIOS.map(({ value }) => ({ value: value as Shape, label: value }))]}
        />
        <Segmented legend="Recorte libre" value={shape} onChange={choose} options={[{ value: 'free' as Shape, label: 'Libre, a mi medida' }]} />
        {project.crop && <Note>Arrastra el marco sobre la imagen, o sus esquinas para cambiar el tamaño.</Note>}
      </div>
      <div className="space-y-2">
        <p className="heading text-lg">Girar y voltear</p>
        <div className="grid grid-cols-2 gap-1">
          <Button className="px-2" onClick={() => turn(3)}>
            <Icon name="rotate" /> Izquierda
          </Button>
          <Button className="px-2" onClick={() => turn(1)}>
            <Icon name="turn" /> Derecha
          </Button>
          <Button className="px-2" aria-pressed={project.flip_h} onClick={() => change((p) => mirror(p, 'h'))}>
            <Icon name="mirror" /> Espejo
          </Button>
          <Button className="px-2" aria-pressed={project.flip_v} onClick={() => change((p) => mirror(p, 'v'))}>
            <Icon name="tumble" /> Boca abajo
          </Button>
        </div>
      </div>
      <Note>Los cambios de imagen valen para todos los trozos.</Note>
    </div>
  )
}

const COLORS = [
  ['#ffffff', 'Blanco'],
  ['#101512', 'Negro'],
  ['#ffd400', 'Amarillo'],
  ['#d2330f', 'Rojo'],
  ['#2546d2', 'Azul'],
] as const

export function TextPanel({ project, change, settle, playback, selected, onSelect }: PanelProps & { playback: Playback; selected: string | null; onSelect: (id: string | null) => void }) {
  const length = total(project)
  const text = project.texts.find((t) => t.id === selected)
  const [added, setAdded] = useState<string | null>(null)
  const set = (next: Partial<TextItem>, key?: string) => change((p) => changeText(p, text!.id, next), key && `${key}-${text!.id}`)
  const add = () => {
    const start = Math.min(playback.time, Math.max(length - 1, 0))
    const item: TextItem = { id: newId(), text: 'Escribe aquí', start, end: Math.min(start + 4, Math.max(length, start + 0.1)), x: 0.5, y: 0.84, size: 0.09, color: '#ffffff', background: false }
    change((p) => ({ ...p, texts: [...p.texts, item] }))
    setAdded(item.id)
    onSelect(item.id)
  }
  return (
    <div className="space-y-4">
      {project.texts.length < 20 && (
        <Button variant={text ? 'secondary' : 'primary'} className="w-full" onClick={add}>
          <Icon name="plus" /> Añadir texto
        </Button>
      )}
      {!text && <p className="text-muted">{project.texts.length ? 'Toca un texto en la línea de tiempo para cambiarlo.' : 'Aparecerá a partir del punto en el que estás.'}</p>}
      {text && (
        <>
          <label className="block">
            <span className="font-bold">Texto</span>
            <textarea
              key={text.id}
              autoFocus={added === text.id}
              onFocus={(event) => added === text.id && event.target.select()}
              rows={2}
              maxLength={500}
              value={text.text}
              onChange={(event) => set({ text: event.target.value }, 'text')}
              onBlur={settle}
              className="field mt-1 w-full py-2.5"
            />
          </label>
          <div className="flex gap-3">
            <TimeField label="Aparece" value={text.start} min={0} max={text.end - 0.1} onChange={(start) => set({ start })} />
            <TimeField label="Desaparece" value={text.end} min={text.start + 0.1} max={Math.max(length, text.start + 0.1)} onChange={(end) => set({ end })} />
          </div>
          <div className="flex gap-1 *:flex-1 *:px-2">
            <Button onClick={() => set({ start: clamp(playback.time, 0, text.end - 0.1) })}>Desde aquí</Button>
            <Button onClick={() => set({ end: Math.max(playback.time, text.start + 0.1) })}>Hasta aquí</Button>
          </div>
          <Slider label="Tamaño" value={text.size} min={0.03} max={0.3} step={0.005} show={(v) => `${Math.round(v * 100)} %`} onChange={(size) => set({ size }, 'size')} onDone={settle} />
          <fieldset>
            <legend className="font-bold">Color</legend>
            <div className="mt-1 flex flex-wrap gap-1">
              {COLORS.map(([color, name]) => (
                <label key={color} title={name} className="relative grid size-11 place-items-center rounded-md has-checked:bg-picked has-focus-visible:outline-3 has-focus-visible:outline-ink">
                  <input type="radio" name="color" aria-label={name} checked={text.color === color} onChange={() => set({ color })} className="absolute inset-0 cursor-pointer appearance-none outline-none" />
                  <span className="size-7 rounded-sm border-2 border-control" style={{ background: color }} />
                </label>
              ))}
              <input type="color" aria-label="Otro color" title="Otro color" value={text.color} onChange={(event) => set({ color: event.target.value }, 'color')} onBlur={settle} className="h-11 w-14 cursor-pointer rounded-md bg-fill p-1.5" />
            </div>
          </fieldset>
          <label className="flex min-h-11 items-center gap-3 font-bold">
            <input type="checkbox" checked={text.background} onChange={(event) => set({ background: event.target.checked })} className="size-6 accent-rec" />
            Con fondo
          </label>
          <Slider label="Posición horizontal" value={text.x} min={0} max={1} step={0.01} show={(v) => `${Math.round(v * 100)} %`} onChange={(x) => set({ x }, 'x')} onDone={settle} />
          <Slider label="Posición vertical" value={text.y} min={0} max={1} step={0.01} show={(v) => `${Math.round(v * 100)} %`} onChange={(y) => set({ y }, 'y')} onDone={settle} />
          <Button
            variant="danger"
            className="w-full"
            onClick={() => {
              change((p) => ({ ...p, texts: p.texts.filter((t) => t.id !== text.id) }))
              onSelect(null)
            }}
          >
            <Icon name="trash" /> Quitar texto
          </Button>
        </>
      )}
    </div>
  )
}
