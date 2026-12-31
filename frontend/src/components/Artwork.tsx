import { useEffect, useState } from 'react'
import { fileUrl, thumbnails } from '../lib/server'
import { Icon } from './icons'

export const videoId = (url: string) => (URL.canParse(url) ? (new URL(url).searchParams.get('v') ?? '') : '')

/** Miniatura 16:9: la pequeña es 4:3 y el recorte le quita las bandas.
 *  YouTube no siempre tiene la grande: se va probando con la siguiente. */
export function Artwork({ id, own, size = 'small', className = '' }: { id: string; /** Imagen del propio archivo, para lo que sale del editor. */ own?: string | null; size?: 'small' | 'large'; className?: string }) {
  const [attempt, setAttempt] = useState(0)
  useEffect(() => setAttempt(0), [id, own, size])
  const sources = [...(own ? [fileUrl(`/media/${own}/thumbnail`)] : []), ...(id ? thumbnails(id, size) : [])]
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
