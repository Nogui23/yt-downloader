import { memo, useState, type ReactNode } from 'react'
import { api, type Job } from '../lib/api'
import { bytes, describe, language, remaining } from '../lib/format'
import { useServerTime } from '../lib/jobs'
import { follow } from '../lib/router'
import { fileUrl } from '../lib/server'
import { Artwork, videoId } from './Artwork'
import { Cassette, Reels } from './Cassette'
import { Expiry } from './Expiry'
import { Icon } from './icons'
import { Player } from './Player'
import { Button, buttonClass, IconButton, Note, useAction } from './ui'

const stages: Record<NonNullable<Job['stage']>, string> = {
  preparing: 'Preparando',
  waiting: 'Empieza enseguida',
  downloading: 'Descargando',
  converting: 'Convirtiendo el audio',
  exporting: 'Exportando',
  processing: 'Uniendo vídeo y audio',
  saving: 'Guardando',
  canceling: 'Cancelando',
}

const isActive = (job: Job) => job.status === 'queued' || job.status === 'running'

/** Cuánta cinta ha pasado: al terminar de bajar, toda, aunque quede procesar. */
export function position(job: Job): number {
  if (job.status === 'done') return 1
  if (job.status !== 'running') return 0
  return !job.stage || ['preparing', 'waiting', 'downloading', 'exporting'].includes(job.stage) ? (job.progress ?? 0) : 1
}

const working = (job: Job) => job.stage === 'converting' || job.stage === 'processing'
const percent = (job: Job) => `${Math.floor((job.progress ?? 0) * 100)} %`

/** Lo más importante de cada momento, en pocas palabras. */
function Headline({ job }: { job: Job }) {
  const waiting = job.status === 'running' && job.stage === 'waiting'
  const now = useServerTime(500, waiting)
  if (waiting) return `Empieza en ${remaining(Math.max(1, job.updated_at + (job.eta ?? 0) - now))}`
  if (job.stage === 'processing' && job.options.kind === 'audio') return 'Terminando el audio'
  if (job.status === 'running') return (job.stage === 'downloading' || job.stage === 'exporting') && job.progress != null ? percent(job) : stages[job.stage ?? 'preparing']
  if (job.status === 'done') return job.file ? bytes(job.file.size) : 'Caducado'
  return { queued: 'En espera', failed: 'Ha fallado', canceled: 'Cancelado' }[job.status]
}

/** Los datos que acompañan al titular mientras se descarga. */
function facts(job: Job): string[] {
  if (job.kind === 'export') return job.stage === 'saving' ? [] : ['Exportando el montaje', job.eta ? `Quedan ${remaining(job.eta)}` : ''].filter(Boolean)
  if (job.stage === 'preparing' || !job.stage) return ['Buscando el vídeo en YouTube']
  if (job.stage === 'waiting') return ['YouTube hace esperar unos segundos', job.total ? bytes(job.total) : ''].filter(Boolean)
  const left = job.eta ? `Quedan ${remaining(job.eta)}` : ''
  if (working(job)) return [percent(job), left].filter(Boolean)
  if (job.stage !== 'downloading') return []
  return [left, job.total ? `${bytes(job.downloaded)} de ${bytes(job.total)}` : job.downloaded ? bytes(job.downloaded) : '', job.speed ? `${bytes(job.speed)}/s` : ''].filter(Boolean)
}

function Actions({ job }: { job: Job }) {
  const run = useAction()
  const act = (path: string, method: string, done?: string) => () => void run(() => api(`/jobs/${job.id}${path}`, method), done)
  if (isActive(job)) return <IconButton icon="close" label={job.kind === 'export' ? 'Cancelar exportación' : 'Cancelar descarga'} disabled={job.stage === 'canceling' || job.stage === 'saving'} onClick={act('/cancel', 'POST')} />
  if (job.file) return <IconButton icon="trash" label={`Borrar «${job.title}»`} onClick={act('', 'DELETE', 'Borrado')} />
  return (
    <>
      <IconButton icon="retry" label={job.status === 'done' ? (job.kind === 'export' ? 'Volver a exportar' : 'Volver a descargar') : 'Reintentar'} onClick={act('/retry', 'POST')} />
      <IconButton icon="close" label="Quitar de la lista" onClick={act('', 'DELETE')} />
    </>
  )
}

/** Lo que se está descargando: la cinta entera. */
export function JobTape({ job, solo }: { job: Job; solo: boolean }) {
  const big = job.stage === 'downloading' || job.stage === 'exporting'
  return (
    <div className={`min-w-0 ${solo ? 'grid items-end gap-x-10 md:grid-cols-[1.2fr_1fr]' : ''}`}>
      <Cassette id={videoId(job.url)} title={job.title} channel={job.channel} seconds={job.duration} kind={job.options.kind} progress={position(job)} spinning progressLabel={`Progreso de ${job.title}`} large />
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className={`wide w-full tabular-nums ${big ? 'text-5xl' : 'text-3xl sm:text-4xl'} ${solo ? (big ? 'md:text-6xl' : 'md:text-5xl') : ''}`}>
          <Headline job={job} />
        </p>
        <div className="narrow min-w-0 flex-1 text-[17px] leading-snug text-muted tabular-nums">
          {facts(job).map((fact, index) => (
            <p key={index} className={index ? '' : 'font-bold text-ink'}>
              {fact}
            </p>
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
  const [playing, setPlaying] = useState(false)
  return (
    <li className={`shell kind-${job.options.kind} flex flex-wrap items-stretch rounded-lg ${inside ? 'py-1 [contain-intrinsic-size:auto_5rem] [content-visibility:auto]' : 'p-1.5'}`} style={inside ? { boxShadow: 'none' } : undefined}>
      <div className="paper flex min-w-0 flex-1 basis-64 items-stretch overflow-hidden rounded-[4px]">
        <span aria-hidden="true" className="w-3 shrink-0" style={{ background: 'var(--kind)' }} />
        <Artwork id={videoId(job.url)} own={job.kind === 'export' && job.file ? job.media_id : null} className={`aspect-video w-24 shrink-0 self-center sm:w-32 ${!job.file && !isActive(job) ? 'opacity-60 grayscale' : ''}`} />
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
      <div className="flex min-h-14 flex-wrap items-center gap-2 pl-3 max-sm:w-full max-sm:pt-1.5 sm:w-92 sm:pl-4 lg:w-120">
        {active && <Reels progress={position(job)} spinning label={`Progreso de ${job.title}`} className="w-28 shrink-0" />}
        <span className={`narrow min-w-16 flex-1 font-bold tabular-nums ${job.file ? 'max-sm:basis-[calc(100%-4rem)]' : ''}`}>
          <Headline job={job} />
          {active && (job.stage === 'downloading' || job.stage === 'exporting') && job.eta ? <span className="block font-normal text-muted">Quedan {remaining(job.eta)}</span> : null}
          {working(job) && active ? <span className="block font-normal text-muted">{percent(job)}</span> : null}
        </span>
        {job.file && (
          <Button className="max-sm:order-1 max-sm:flex-1" onClick={() => setPlaying(true)}>
            <Icon name="play" />
            {job.options.kind === 'audio' ? 'Oír' : 'Ver'}
            <span className="sr-only"> «{job.title}»</span>
          </Button>
        )}
        {job.file && job.options.kind !== 'thumbnail' && (
          <a href={`/editor/${job.media_id}`} onClick={follow} className={buttonClass('secondary', 'max-sm:order-1 max-sm:flex-1 sm:max-lg:px-3')}>
            <Icon name="edit" />
            <span className="sm:max-lg:sr-only">Editar</span>
            <span className="sr-only"> «{job.title}»</span>
          </a>
        )}
        {job.file && (
          <a href={fileUrl(`/media/${job.media_id}/file`)} download={job.file.name} className={buttonClass('primary', 'max-sm:order-1 max-sm:flex-1')}>
            <Icon name="download" />
            Guardar<span className="sr-only"> «{job.title}» en mi ordenador</span>
          </a>
        )}
        <Actions job={job} />
      </div>
      {playing && <Player job={job} onClose={() => setPlaying(false)} />}
      {job.file && job.file.sidecars.length > 0 && (
        <div className="flex w-full flex-wrap gap-1.5 pt-1.5">
          {job.file.sidecars.map((name, index) => (
            <a key={name} href={fileUrl(`/media/${job.media_id}/sidecars/${index}`)} download={name} className={buttonClass()}>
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
