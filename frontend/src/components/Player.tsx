import { useEffect, useId, useRef, useState } from 'react'
import { api, type Job } from '../lib/api'
import { fileUrl } from '../lib/server'
import { Artwork, videoId } from './Artwork'
import { Icon } from './icons'
import { buttonClass, IconButton, Note } from './ui'

/** Ver o escuchar lo descargado sin salir de la aplicación. */
export function Player({ job, onClose }: { job: Job; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [failed, setFailed] = useState(false)
  // Si caduca con el reproductor abierto, lo que ya se está viendo no debe desaparecer.
  const [media] = useState(job.media_id)
  const source = fileUrl(`/media/${media}/play`)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    // Mientras está abierto, el archivo no caduca.
    const hold = () => void api(`/media/${media}/hold`, 'POST').catch(() => {})
    hold()
    const timer = setInterval(hold, 45_000)
    const player = element?.querySelector<HTMLMediaElement>('video, audio')
    if (player) player.src = source
    return () => {
      clearInterval(timer)
      // Sin esto el navegador sigue descargando el archivo y no se puede borrar.
      player?.removeAttribute('src')
      player?.load()
      element?.close()
    }
  }, [media, source])

  const events = { controls: true, autoPlay: true, onError: () => setFailed(true) }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className="shell insert fixed m-auto w-[min(64rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-xl p-0"
    >
      <div className="flex items-center gap-3 py-2 pr-2 pl-4">
        <h2 id={id} className="heading line-clamp-2 min-w-0 flex-1 text-lg wrap-anywhere">
          {job.title}
        </h2>
        <IconButton icon="close" label="Cerrar" onClick={onClose} />
      </div>
      {failed ? (
        <div className="paper grid justify-items-start gap-4 p-6">
          <Note tone="error">Este navegador no puede reproducir el archivo. Guárdalo y ábrelo con otro programa, como VLC.</Note>
          <a href={fileUrl(`/media/${media}/file`)} download={job.file?.name ?? true} className={buttonClass('primary')}>
            <Icon name="download" />
            Guardar
          </a>
        </div>
      ) : job.options.kind === 'thumbnail' ? (
        <img src={source} alt={job.title} onError={() => setFailed(true)} className="max-h-[calc(100dvh-7rem)] w-full object-contain" />
      ) : job.options.kind === 'audio' ? (
        <>
          <Artwork id={videoId(job.url)} size="large" className="mx-auto aspect-video max-h-[calc(100dvh-12rem)] w-full" />
          <audio {...events} className="my-3 w-full px-3" />
        </>
      ) : (
        <video {...events} playsInline className="max-h-[calc(100dvh-7rem)] w-full bg-black" />
      )}
    </dialog>
  )
}
