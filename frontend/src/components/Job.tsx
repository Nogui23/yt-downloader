import { memo, type ReactNode } from 'react'
import { api, type Job } from '../lib/api'
import { bytes, describe, language, remaining } from '../lib/format'
import { Artwork, videoId } from './Artwork'
import { Cassette, Reels } from './Cassette'
import { Expiry } from './Expiry'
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

/** Cuánta cinta ha pasado: al terminar de bajar, toda, aunque quede procesar. */
export function position(job: Job): number {
  if (job.status === 'done') return 1
  if (job.status !== 'running') return 0
  return !job.stage || job.stage === 'downloading' || job.stage === 'preparing' ? (job.progress ?? 0) : 1
}

function headline(job: Job): string {
  if (job.status === 'running') return job.stage === 'downloading' && job.progress != null ? `${Math.floor(job.progress * 100)} %` : stages[job.stage ?? 'preparing']
  if (job.status === 'done') return job.file ? bytes(job.file.size) : 'Caducado'
  return { queued: 'En espera', failed: 'Ha fallado', canceled: 'Cancelado' }[job.status]
}

function Actions({ job }: { job: Job }) {
  const run = useAction()
  const act = (path: string, method: string) => () => void run(() => api(`/jobs/${job.id}${path}`, method))
  return (
    <>
      {isActive(job) ? (
        <IconButton icon="close" label="Cancelar descarga" disabled={job.stage === 'canceling' || job.stage === 'saving'} onClick={act('/cancel', 'POST')} />
      ) : (
        <>
          {!job.file && <IconButton icon="retry" label={job.status === 'done' ? 'Volver a descargar' : 'Reintentar'} onClick={act('/retry', 'POST')} />}
          <IconButton icon="close" label="Quitar de la lista" onClick={act('', 'DELETE')} />
        </>
      )}
    </>
  )
}

/** Lo que se está descargando: la cinta entera. */
export function JobTape({ job, solo }: { job: Job; solo: boolean }) {
  const facts = [job.total ? `${bytes(job.downloaded)} de ${bytes(job.total)}` : '', job.speed ? `${bytes(job.speed)}/s` : '', job.eta ? `Quedan ${remaining(job.eta)}` : ''].filter(Boolean)
  return (
    <div className={`min-w-0 ${solo ? 'grid items-end gap-x-10 md:grid-cols-[1.2fr_1fr]' : ''}`}>
      <Cassette id={videoId(job.url)} title={job.title} channel={job.channel} seconds={job.duration} kind={job.options.kind} progress={position(job)} spinning progressLabel={`Progreso de ${job.title}`} large />
      <div className={`mt-4 flex items-center gap-4 ${solo ? 'md:flex-wrap' : ''}`}>
        <p className={`wide min-w-0 text-4xl tabular-nums sm:text-5xl ${solo ? 'md:w-full md:text-6xl' : ''}`}>{headline(job)}</p>
        <div className="narrow min-w-0 flex-1 text-[15px] leading-snug text-muted tabular-nums">
          {facts.map((fact) => (
            <p key={fact}>{fact}</p>
          ))}
        </div>
        <Actions job={job} />
      </div>
    </div>
  )
}

/** Una cinta vista de lomo, para apilarlas. Una playlist puede tener cientos: solo se redibuja la que cambia. */
export const JobSpine = memo(function JobSpine({ job, inside = false }: { job: Job; inside?: boolean }) {
  const active = job.status === 'running'
  return (
    <li className={`shell kind-${job.options.kind} flex flex-wrap items-stretch rounded-lg ${inside ? 'py-1 [contain-intrinsic-size:auto_5rem] [content-visibility:auto]' : 'p-1.5'}`} style={inside ? { boxShadow: 'none' } : undefined}>
      <div className="paper flex min-w-0 flex-1 basis-64 items-stretch overflow-hidden rounded-[4px]">
        <span aria-hidden="true" className="w-3 shrink-0" style={{ background: 'var(--kind)' }} />
        <Artwork id={videoId(job.url)} className={`aspect-video w-24 shrink-0 self-center sm:w-32 ${!job.file && !isActive(job) ? 'opacity-60 grayscale' : ''}`} />
        <div className="min-w-0 flex-1 self-center px-3 py-2.5 sm:px-4">
          <h3 className="heading line-clamp-2 text-[17px] wrap-anywhere">
            {job.position != null && <span className="narrow mr-1.5 text-muted">{job.position}</span>}
            {job.title}
          </h3>
          {!inside && <p className="narrow mt-1 text-[15px] text-muted">{describe(job.options)}</p>}
          {!inside && (
            <div className="narrow text-[15px]">
              <Expiry jobs={[job]} />
            </div>
          )}
          {job.error && <Spaced tone="error">{job.error}</Spaced>}
          {job.warning && <Spaced tone="warn">{job.warning}</Spaced>}
        </div>
      </div>
      <div className="flex min-h-14 items-center gap-2 pl-3 max-sm:w-full sm:w-72 sm:pl-4">
        {active && <Reels progress={position(job)} spinning label={`Progreso de ${job.title}`} className="w-28 shrink-0" />}
        <span className="narrow min-w-20 flex-1 font-bold tabular-nums">{headline(job)}</span>
        {job.file && (
          <a href={`/api/media/${job.media_id}/file`} download className={buttonClass('primary')}>
            <Icon name="download" />
            Guardar<span className="sr-only"> «{job.title}» en mi ordenador</span>
          </a>
        )}
        <Actions job={job} />
      </div>
      {job.file && job.file.sidecars.length > 0 && (
        <div className="flex w-full flex-wrap gap-1.5 pt-1.5">
          {job.file.sidecars.map((name, index) => (
            <a key={name} href={`/api/media/${job.media_id}/sidecars/${index}`} download className={buttonClass()}>
              <Icon name="download" />
              {name.endsWith('.srt') ? `Subtítulos en ${language(name.split('.').at(-2) ?? '').toLowerCase()}` : 'Miniatura'}
            </a>
          ))}
        </div>
      )}
    </li>
  )
})

function Spaced({ tone, children }: { tone: 'error' | 'warn'; children: ReactNode }) {
  return (
    <div className="mt-1.5">
      <Note tone={tone}>{children}</Note>
    </div>
  )
}
