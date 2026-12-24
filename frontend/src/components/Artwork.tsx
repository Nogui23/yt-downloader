import { useEffect, useState } from 'react'
import { Icon } from './icons'

const SIZES = { small: ['hqdefault'], large: ['maxresdefault', 'hq720', 'hqdefault'] }

export const videoId = (url: string) => new URL(url).searchParams.get('v') ?? ''
export const ambientImage = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`

/** Miniatura 16:9: la pequeña es 4:3 y el recorte le quita las bandas.
 *  YouTube no siempre tiene la grande: se va probando con la siguiente. */
export function Artwork({ id, size = 'small', className = '' }: { id: string; size?: keyof typeof SIZES; className?: string }) {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => setAttempt(0), [id, size])
  const name = SIZES[size][attempt]
  if (!name)
    return (
      <span className={`grid place-items-center bg-fill text-muted ${className}`}>
        <Icon name="film" className="size-8" />
      </span>
    )
  const next = () => setAttempt((n) => n + 1)
  return (
    <img
      src={`https://i.ytimg.com/vi/${id}/${name}.jpg`}
      alt=""
      referrerPolicy="no-referrer"
      className={`object-cover ${className}`}
      onError={next}
      // Cuando falta, YouTube responde con una imagen gris de 120 px.
      onLoad={(event) => event.currentTarget.naturalWidth <= 120 && next()}
    />
  )
}

/** El fotograma pasa de gris a color según avanza la descarga, con un cabezal en el borde. */
export function Reveal({ id, size, progress, busy, label }: { id: string; size?: keyof typeof SIZES; progress: number | null; busy: boolean; label: string }) {
  const percent = progress == null ? 0 : progress * 100
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress == null ? undefined : Math.floor(percent)}
      className="absolute inset-0"
    >
      <Artwork id={id} size={size} className="absolute inset-0 size-full brightness-[0.55] grayscale" />
      <div className="absolute inset-0 transition-[clip-path] duration-700 ease-linear" style={{ clipPath: `inset(0 ${100 - percent}% 0 0)` }}>
        <Artwork id={id} size={size} className="size-full" />
      </div>
      {progress != null && progress < 1 && (
        <span className="absolute inset-y-0 w-[3px] -translate-x-1/2 bg-accent shadow-[0_0_14px_rgb(0_0_0/0.6)] transition-[left] duration-700 ease-linear" style={{ left: `${percent}%` }} />
      )}
      {busy && progress == null && <span className="sweep absolute inset-y-0 w-[3px] animate-[sweep_1.6s_ease-in-out_infinite_alternate] bg-accent" />}
    </div>
  )
}
