import { useEffect, useState } from 'react'
import { Icon } from './icons'

const SIZES = { small: ['hqdefault'], large: ['maxresdefault', 'hq720', 'hqdefault'] }

export const videoId = (url: string) => (URL.canParse(url) ? (new URL(url).searchParams.get('v') ?? '') : '')

/** Miniatura 16:9: la pequeña es 4:3 y el recorte le quita las bandas.
 *  YouTube no siempre tiene la grande: se va probando con la siguiente. */
export function Artwork({ id, own, size = 'small', className = '' }: { id: string; /** Imagen del propio archivo, para lo que sale del editor. */ own?: string | null; size?: keyof typeof SIZES; className?: string }) {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => setAttempt(0), [id, own, size])
  const sources = [...(own ? [`/api/media/${own}/thumbnail`] : []), ...(id ? SIZES[size].map((name) => `https://i.ytimg.com/vi/${id}/${name}.jpg`) : [])]
  const source = sources[attempt]
  if (!source)
    return (
      <span className={`grid place-items-center bg-fill text-muted ${className}`}>
        <Icon name="film" className="size-8" />
      </span>
    )
  const next = () => setAttempt((n) => n + 1)
  return (
    <img
      src={source}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className={`object-cover ${className}`}
      onError={next}
      // Cuando falta, YouTube responde con una imagen gris de 120 px.
      onLoad={(event) => source.startsWith('https') && event.currentTarget.naturalWidth <= 120 && next()}
    />
  )
}
