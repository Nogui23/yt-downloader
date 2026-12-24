import { useEffect, useState } from 'react'
import { Icon } from './icons'

const SIZES = { small: ['hqdefault'], large: ['maxresdefault', 'hq720', 'hqdefault'] }

export const videoId = (url: string) => new URL(url).searchParams.get('v') ?? ''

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
      loading="lazy"
      referrerPolicy="no-referrer"
      className={`object-cover ${className}`}
      onError={next}
      // Cuando falta, YouTube responde con una imagen gris de 120 px.
      onLoad={(event) => event.currentTarget.naturalWidth <= 120 && next()}
    />
  )
}
