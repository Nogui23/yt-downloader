import { useEffect, useRef, useState } from 'react'
import type { Playlist } from '../lib/api'
import { duration, remaining } from '../lib/format'
import { Artwork } from './Artwork'
import { Icon } from './icons'
import { Button, IconButton, Note } from './ui'

export const selectable = (playlist: Playlist) => playlist.videos.filter((v) => !v.unavailable)

/** Lista de una playlist para elegir qué vídeos descargar. */
export function PlaylistPicker({
  playlist,
  chosen,
  onChange,
  onRemove,
}: {
  playlist: Playlist
  chosen: Set<number>
  onChange: (next: Set<number>) => void
  onRemove?: () => void
}) {
  const available = selectable(playlist)
  const first = playlist.videos[0].position
  const last = playlist.videos.at(-1)!.position
  const seconds = available.reduce((sum, v) => sum + (chosen.has(v.position) ? (v.duration ?? 0) : 0), 0)
  const hidden = playlist.videos.length - available.length

  const toggle = (position: number) => {
    const next = new Set(chosen)
    if (!next.delete(position)) next.add(position)
    onChange(next)
  }

  return (
    <section aria-label={`Playlist ${playlist.title}`} className="shell insert min-w-0 rounded-xl p-3 sm:p-4">
      <div className="flex items-start gap-2 px-1 pb-3">
        <div className="min-w-0 flex-1">
          <h2 className="heading line-clamp-2 text-2xl wrap-anywhere">{playlist.title}</h2>
          <p className="mt-1 text-[15px] text-muted">
            {playlist.channel && `${playlist.channel}, `}
            {playlist.count} {playlist.count === 1 ? 'vídeo' : 'vídeos'}
          </p>
        </div>
        {onRemove && <IconButton icon="close" label={`Quitar «${playlist.title}»`} onClick={onRemove} />}
      </div>

      <div className="paper overflow-hidden rounded-md">
        <div className="space-y-3 border-b-2 border-ink p-3">
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <SelectAll total={available.length} selected={chosen.size} onChange={(all) => onChange(new Set(all ? available.map((v) => v.position) : []))} />
            <p className="narrow text-[15px] text-muted tabular-nums" aria-live="polite">
              {chosen.size} de {available.length}
              {seconds > 0 && `, ${remaining(seconds)}`}
            </p>
          </div>
          {available.length > 1 && (
            <Range
              first={first}
              last={last}
              onPick={(from, to) => onChange(new Set(available.filter((v) => v.position >= from && v.position <= to).map((v) => v.position)))}
            />
          )}
        </div>
        <ul className="max-h-[min(60vh,34rem)] overflow-y-auto overscroll-contain" tabIndex={-1}>
          {playlist.videos.map((video) => (
            <li key={video.position} className="border-b border-line [contain-intrinsic-size:auto_4rem] [content-visibility:auto] last:border-0">
              <label
                className={`flex min-h-16 items-center gap-3 px-3 py-1.5 has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ink ${video.unavailable ? 'cursor-not-allowed text-muted' : 'hover:bg-fill'}`}
              >
                <Checkbox checked={chosen.has(video.position)} disabled={!!video.unavailable} onChange={() => toggle(video.position)} />
                <span className="narrow w-7 shrink-0 text-right font-bold tabular-nums">{video.position}</span>
                <Artwork id={video.id} className={`aspect-video w-20 shrink-0 rounded-[3px] ${video.unavailable ? 'opacity-50 grayscale' : ''}`} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-[15px] leading-snug font-semibold wrap-anywhere">{video.title}</span>
                  <span className="narrow text-sm text-muted tabular-nums">{video.unavailable ?? duration(video.duration)}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      </div>
      {(hidden > 0 || playlist.truncated) && (
        <div className="space-y-1.5 px-1 pt-3">
          {hidden > 0 && <Note>{hidden === 1 ? 'Hay 1 vídeo que no se puede descargar.' : `Hay ${hidden} vídeos que no se pueden descargar.`}</Note>}
          {playlist.truncated && <Note tone="warn">Es una playlist muy larga: solo se muestran los primeros {playlist.videos.length} vídeos.</Note>}
        </div>
      )}
    </section>
  )
}

function Checkbox({ checked, disabled, indeterminate = false, onChange }: { checked: boolean; disabled?: boolean; indeterminate?: boolean; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate
  }, [indeterminate])
  return (
    <span className="relative grid size-6 shrink-0 place-items-center">
      <input
        ref={input}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="absolute inset-0 appearance-none rounded-[4px] border-2 border-control outline-none checked:border-rec checked:bg-rec indeterminate:border-rec indeterminate:bg-rec disabled:border-line"
      />
      {indeterminate ? (
        <span className="pointer-events-none relative h-[3px] w-3 bg-white" />
      ) : (
        checked && <Icon name="check" className="pointer-events-none relative size-5 text-white" />
      )}
    </span>
  )
}

function SelectAll({ total, selected, onChange }: { total: number; selected: number; onChange: (all: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-3 rounded-md pr-3 font-bold has-focus-visible:outline-3 has-focus-visible:outline-ink">
      <Checkbox checked={total > 0 && selected === total} indeterminate={selected > 0 && selected < total} disabled={!total} onChange={() => onChange(selected < total)} />
      Seleccionar todo
    </label>
  )
}

function Range({ first, last, onPick }: { first: number; last: number; onPick: (from: number, to: number) => void }) {
  const [from, setFrom] = useState(String(first))
  const [to, setTo] = useState(String(last))
  const [start, end] = [Number(from), Number(to)]
  const valid = Number.isInteger(start) && Number.isInteger(end) && start >= first && start <= end && start <= last
  const box = 'field w-14 px-1 text-center tabular-nums'
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-[15px]"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) onPick(start, end)
      }}
    >
      Del
      <input className={box} inputMode="numeric" aria-label="Primer vídeo del rango" value={from} onChange={(e) => setFrom(e.target.value)} onFocus={(e) => e.target.select()} />
      al
      <input className={box} inputMode="numeric" aria-label="Último vídeo del rango" value={to} onChange={(e) => setTo(e.target.value)} onFocus={(e) => e.target.select()} />
      <Button type="submit" disabled={!valid}>
        Elegir<span className="sr-only"> rango</span>
      </Button>
    </form>
  )
}
