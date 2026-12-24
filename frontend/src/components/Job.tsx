import { api, type Job } from '../lib/api'
import { bytes, describe, duration, language, remaining } from '../lib/format'
import { Artwork, Reveal, videoId } from './Artwork'
import { Icon } from './icons'
import { buttonClass, IconButton, Note, useAction } from './ui'

const stages: Record<NonNullable<Job['stage']>, string> = {
  preparing: 'Preparando',
  downloading: 'Descargando',
  converting: 'Convirtiendo el audio',
  processing: 'Uniendo vídeo y audio',
  saving: 'Guardando',
  canceling: 'Cancelando',
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'

function useJobActions(job: Job) {
  const run = useAction()
  const act = (path: string, method: string) => () => void run(() => api(`/jobs/${job.id}${path}`, method))
  return { cancel: act('/cancel', 'POST'), retry: act('/retry', 'POST'), remove: act('', 'DELETE') }
}

function CancelButton({ job, onClick }: { job: Job; onClick: () => void }) {
  return <IconButton icon="close" label="Cancelar descarga" disabled={job.stage === 'canceling' || job.stage === 'saving'} onClick={onClick} />
}

function SaveLinks({ job, primary }: { job: Job; primary?: boolean }) {
  if (!job.file) return null
  return (
    <>
      <a href={`/api/media/${job.media_id}/file`} download className={buttonClass(primary ? 'primary' : 'secondary')}>
        <Icon name="download" />
        Guardar en mi ordenador
      </a>
      {job.file.sidecars.map((name, index) => (
        <a key={name} href={`/api/media/${job.media_id}/sidecars/${index}`} download className={buttonClass()}>
          <Icon name="download" />
          {name.endsWith('.srt') ? `Subtítulos en ${language(name.split('.').at(-2) ?? '').toLowerCase()}` : 'Miniatura'}
        </a>
      ))}
    </>
  )
}

/** Descarga con protagonismo: la imagen es la barra de progreso. */
export function JobTile({ job, large = false }: { job: Job; large?: boolean }) {
  const actions = useJobActions(job)
  const id = videoId(job.url)
  const running = job.status === 'running'
  const measured = running && job.stage === 'downloading' ? job.progress : null
  const headline = measured != null ? `${Math.floor(measured * 100)} %` : running ? stages[job.stage ?? 'preparing'] : job.status === 'queued' ? 'En espera' : null

  return (
    <article aria-label={job.title} className="min-w-0">
      <div className={`relative aspect-video overflow-hidden bg-black shadow-[var(--shadow)] ${large ? 'rounded-3xl' : 'rounded-2xl'}`}>
        {isActive(job) ? (
          <Reveal id={id} size={large ? 'large' : 'small'} progress={measured} busy={running} label={`Progreso de ${job.title}`} />
        ) : (
          <Artwork id={id} size={large ? 'large' : 'small'} className={`size-full ${job.status === 'done' ? '' : 'opacity-60 grayscale'}`} />
        )}
        {headline && (
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-linear-to-t from-black/90 via-black/50 to-transparent px-4 pt-20 pb-3 text-white">
            <span className={`title tabular-nums ${large ? 'text-3xl sm:text-4xl' : 'text-2xl'}`}>{headline}</span>
            {measured != null && job.eta != null && <span className="pb-0.5 text-sm tabular-nums">quedan {remaining(job.eta)}</span>}
          </div>
        )}
      </div>
      <div className="relative mt-3 flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 leading-snug font-semibold wrap-anywhere">{job.title}</h3>
          <p className="mt-0.5 text-sm text-muted tabular-nums">
            {measured != null && job.total
              ? `${bytes(job.downloaded)} de ${bytes(job.total)}${job.speed ? `, a ${bytes(job.speed)}/s` : ''}`
              : job.status === 'canceled'
                ? 'Cancelado'
                : `${describe(job.options)}${job.file ? `, ${bytes(job.file.size)}` : ''}`}
          </p>
        </div>
        {isActive(job) && <CancelButton job={job} onClick={actions.cancel} />}
        {(job.status === 'failed' || job.status === 'canceled') && <IconButton icon="retry" label="Reintentar" onClick={actions.retry} />}
        {job.file && (
          <a
            href={`/api/media/${job.media_id}/file`}
            download
            aria-label={`Guardar «${job.title}» en mi ordenador`}
            title="Guardar en mi ordenador"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-accent text-on-accent transition hover:brightness-105 active:opacity-70"
          >
            <Icon name="download" />
          </a>
        )}
      </div>
      {job.error && (
        <div className="mt-2">
          <Note tone="error">{job.error}</Note>
        </div>
      )}
    </article>
  )
}

/** Una línea de la cola: en espera o terminada. */
export function JobRow({ job }: { job: Job }) {
  const actions = useJobActions(job)
  const state =
    job.status === 'queued'
      ? 'En espera'
      : job.status === 'canceled'
        ? 'Cancelado'
        : job.status === 'done'
          ? job.file
            ? bytes(job.file.size)
            : 'El archivo ya no está en el servidor'
          : null
  return (
    <li className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-3 py-4">
      <div className="relative aspect-video w-24 shrink-0 self-start overflow-hidden rounded-xl sm:w-40">
        <Artwork id={videoId(job.url)} className={`size-full ${job.status === 'done' ? '' : 'opacity-60 grayscale'}`} />
        {job.duration != null && <Duration seconds={job.duration} />}
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 leading-snug font-semibold wrap-anywhere">{job.title}</h3>
        {job.channel && <p className="truncate text-sm text-muted">{job.channel}</p>}
        <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-muted tabular-nums">
          <span>{describe(job.options)}</span>
          {state && <span>{state}</span>}
        </p>
        {job.error && (
          <div className="mt-1.5">
            <Note tone="error">{job.error}</Note>
          </div>
        )}
        {job.warning && (
          <div className="mt-1.5">
            <Note tone="warn">{job.warning}</Note>
          </div>
        )}
      </div>
      <div className="-mt-2 -mr-2 flex shrink-0 flex-col self-start sm:order-last sm:m-0 sm:flex-row sm:self-center">
        {job.status === 'queued' && <CancelButton job={job} onClick={actions.cancel} />}
        {(job.status === 'failed' || job.status === 'canceled') && <IconButton icon="retry" label="Reintentar" onClick={actions.retry} />}
        {!isActive(job) && <IconButton icon="close" label="Quitar de la lista" onClick={actions.remove} />}
      </div>
      {job.file && (
        <div className="flex w-full flex-wrap gap-2 max-sm:*:flex-1 lg:w-auto">
          <SaveLinks job={job} />
        </div>
      )}
    </li>
  )
}

export function Duration({ seconds }: { seconds: number }) {
  return <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/80 px-1.5 py-0.5 text-xs font-semibold text-white tabular-nums">{duration(seconds)}</span>
}
