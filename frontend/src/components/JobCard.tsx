import { useState } from 'react'
import { api, type Job } from '../lib/api'
import { bytes, describe, language, remaining } from '../lib/format'
import { Icon } from './icons'
import { buttonClass, IconButton, Note, ProgressBar, useAction } from './ui'

const stages: Record<NonNullable<Job['stage']>, string> = {
  preparing: 'Preparando',
  downloading: 'Descargando',
  converting: 'Convirtiendo el audio',
  processing: 'Uniendo y etiquetando',
  saving: 'Guardando',
  canceling: 'Cancelando',
}

function status(job: Job): string {
  switch (job.status) {
    case 'queued':
      return 'En espera'
    case 'running': {
      const parts = [stages[job.stage ?? 'preparing']]
      if (job.stage === 'downloading') {
        if (job.progress != null) parts[0] += ` ${Math.floor(job.progress * 100)} %`
        if (job.total) parts.push(`${bytes(job.downloaded)} de ${bytes(job.total)}`)
        if (job.speed) parts.push(`${bytes(job.speed)}/s`)
        if (job.eta) parts.push(`quedan ${remaining(job.eta)}`)
      }
      return parts.join(' · ')
    }
    case 'done':
      return job.file ? `Listo · ${bytes(job.file.size)}` : 'Listo, pero el archivo ya no está en la biblioteca'
    case 'failed':
      return 'Ha fallado'
    case 'canceled':
      return 'Cancelado'
  }
}

export function JobCard({ job }: { job: Job }) {
  const run = useAction()
  const [broken, setBroken] = useState(false)
  const act = (path: string, method = 'POST') => run(() => api(`/jobs/${job.id}${path}`, method))
  const active = job.status === 'queued' || job.status === 'running'
  const measured = job.stage === 'downloading' ? job.progress : null

  return (
    <article className="card appear p-3 sm:p-4" aria-label={job.title}>
      <div className="flex gap-3 sm:gap-4">
        <div className="relative grid aspect-video w-24 shrink-0 place-items-center self-start overflow-hidden rounded-xl bg-line text-muted sm:w-36">
          {job.thumbnail && !broken ? (
            <img src={job.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} />
          ) : (
            <Icon name="download" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 leading-snug font-semibold wrap-anywhere">{job.title}</h3>
          <p className="mt-0.5 truncate text-sm text-muted">{[describe(job.options), job.channel].filter(Boolean).join(' · ')}</p>
          <p className="mt-1 text-sm text-muted tabular-nums">{status(job)}</p>
        </div>
        <div className="-mt-1 -mr-1 flex flex-col sm:flex-row">
          {active && (
            <IconButton icon="close" label="Cancelar descarga" disabled={job.stage === 'canceling' || job.stage === 'saving'} onClick={() => act('/cancel')} />
          )}
          {(job.status === 'failed' || job.status === 'canceled') && <IconButton icon="retry" label="Reintentar" onClick={() => act('/retry')} />}
          {!active && <IconButton icon="close" label="Quitar de la lista" onClick={() => act('', 'DELETE')} />}
        </div>
      </div>
      {job.status === 'running' && (
        <div className="mt-3">
          <ProgressBar value={measured} label={`Progreso de ${job.title}`} />
        </div>
      )}
      {job.error && (
        <div className="mt-3">
          <Note tone="error">{job.error}</Note>
        </div>
      )}
      {job.warning && (
        <div className="mt-3">
          <Note tone="warn">{job.warning}</Note>
        </div>
      )}
      {job.file && (
        <div className="mt-3 flex flex-wrap gap-2">
          <a href={`/api/media/${job.media_id}/file`} download className={buttonClass('secondary', 'max-sm:w-full')}>
            <Icon name="download" />
            Guardar en mi ordenador
          </a>
          {job.file.sidecars.map((name, index) => (
            <a key={name} href={`/api/media/${job.media_id}/sidecars/${index}`} download className={buttonClass('secondary', 'max-sm:w-full')}>
              <Icon name="download" />
              {name.endsWith('.srt') ? `Subtítulos: ${language(name.split('.').at(-2) ?? '')}` : 'Miniatura'}
            </a>
          ))}
        </div>
      )}
    </article>
  )
}
