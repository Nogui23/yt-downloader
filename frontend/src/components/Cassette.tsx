import type { ReactNode } from 'react'
import type { Options } from '../lib/api'
import { duration as clock } from '../lib/format'
import { Artwork } from './Artwork'

const EMPTY = 15
const FULL = 47
/** Radio de la bobina: el área de cinta es proporcional a lo que queda enrollado. */
const radius = (amount: number) => Math.sqrt(EMPTY ** 2 + (FULL ** 2 - EMPTY ** 2) * amount)

function Hub({ x }: { x: number }) {
  return (
    <g className="hub">
      <circle cx={x} cy={32} r={13} fill="#fff" />
      {[0, 60, 120].map((angle) => (
        <rect key={angle} x={x - 1.6} y={21} width={3.2} height={22} fill="#121513" transform={`rotate(${angle} ${x} 32)`} />
      ))}
      <circle cx={x} cy={32} r={6.5} fill="#fff" />
    </g>
  )
}

/** Ventana de la cinta. La cinta pasa de la bobina izquierda a la derecha según avanza. */
export function Reels({ progress, spinning = false, label, className = '' }: { progress: number; spinning?: boolean; label?: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 240 64"
      className={`block ${spinning ? 'spinning' : ''} ${className}`}
      {...(label
        ? { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.floor(progress * 100) }
        : { 'aria-hidden': true })}
    >
      <rect width="240" height="64" rx="6" fill="#46524c" />
      <svg width="240" height="64" viewBox="0 0 240 64">
        <circle className="reel" cx={52} cy={32} r={radius(1 - progress)} fill="#2a1a13" />
        <circle className="reel" cx={188} cy={32} r={radius(progress)} fill="#2a1a13" />
        <Hub x={52} />
        <Hub x={188} />
      </svg>
      <rect x="1" y="1" width="238" height="62" rx="5" fill="none" stroke="#000" strokeOpacity="0.5" strokeWidth="2" />
    </svg>
  )
}

const Screw = () => <span aria-hidden="true" className="size-[2.4cqw] shrink-0 rounded-full bg-white/25" />

/** Una cinta de frente: etiqueta con la miniatura y, debajo, las bobinas. */
export function Cassette({
  id,
  title,
  channel,
  seconds,
  kind,
  progress = 0,
  spinning,
  progressLabel,
  large = false,
  children,
}: {
  id?: string
  title: string
  channel?: string | null
  seconds?: number | null
  kind: Options['kind'] | 'blank'
  progress?: number
  spinning?: boolean
  progressLabel?: string
  large?: boolean
  children?: ReactNode
}) {
  return (
    <article aria-label={title} className="@container min-w-0">
      <div className="shell rounded-[3.2cqw] p-[3.2cqw] pb-[2.6cqw]">
        <div className={`paper kind-${kind} overflow-hidden rounded-[1.4cqw]`}>
          <div className="flex min-h-[13cqw] items-end gap-[3cqw] px-[3cqw] py-[2.4cqw]">
            <div className="min-w-0 flex-1">
              <h2 className={`heading line-clamp-2 wrap-anywhere ${large ? 'text-[clamp(1.05rem,4.6cqw,1.75rem)]' : 'text-[clamp(1rem,5cqw,1.25rem)]'}`}>{title}</h2>
              {channel && <p className="mt-1 truncate text-sm text-muted">{channel}</p>}
            </div>
            {seconds != null && <span className="narrow shrink-0 text-lg leading-none font-bold tabular-nums">{clock(seconds)}</span>}
          </div>
          <div className="stripes h-[5cqw]" />
          <div className="aspect-video bg-fill">{id ? <Artwork id={id} size={large ? 'large' : 'small'} className="size-full" /> : children}</div>
        </div>
        <div className="mt-[2.6cqw] flex items-center justify-between px-[1cqw]">
          <Screw />
          <Reels progress={progress} spinning={spinning} label={progressLabel} className="w-[56cqw]" />
          <Screw />
        </div>
      </div>
    </article>
  )
}
