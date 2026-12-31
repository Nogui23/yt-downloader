import { useState } from 'react'
import { api, type Job } from '../lib/api'
import { bytes, describe } from '../lib/format'
import { fileUrl } from '../lib/server'
import { Reels } from './Cassette'
import { Expiry } from './Expiry'
import { Icon } from './icons'
import { JobSpine, position } from './Job'
import { Button, buttonClass, Confirm, IconButton, useAction } from './ui'

export type Item = { id: string; job: Job; jobs?: undefined } | { id: string; jobs: Job[]; job?: undefined }

/** Junta los trabajos de cada playlist, en el sitio del más reciente. */
export function collect(jobs: Job[]): Item[] {
  const groups = new Map<string, Job[]>()
  const items: Item[] = []
  for (const job of jobs) {
    if (job.kind === 'proxy') continue
    if (!job.group) items.push({ id: job.id, job })
    else if (groups.has(job.group.id)) groups.get(job.group.id)!.push(job)
    else {
      const members = [job]
      groups.set(job.group.id, members)
      items.push({ id: job.group.id, jobs: members })
    }
  }
  for (const members of groups.values()) members.sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  return items
}

// Fuera del componente: al terminar, la playlist cambia de sección y se monta de nuevo.
const opened = new Set<string>()

/** Una playlist en la cola: el estuche con todas sus cintas. */
export function JobGroup({ jobs }: { jobs: Job[] }) {
  const group = jobs[0].group!
  const [open, setOpen] = useState(opened.has(group.id))
  const run = useAction()
  const toggle = () => {
    if (!opened.delete(group.id)) opened.add(group.id)
    setOpen(!open)
  }
  const count = (...states: Job['status'][]) => jobs.filter((job) => states.includes(job.status)).length
  const [done, failed, canceled, active] = [count('done'), count('failed'), count('canceled'), count('queued', 'running')]
  const saved = jobs.filter((job) => job.file)
  const expired = done - saved.length
  const size = saved.reduce((sum, job) => sum + job.file!.size, 0)
  const progress = jobs.reduce((sum, job) => sum + position(job), 0) / jobs.length
  const act = (action: string, method = 'POST') => () => void run(() => api(`/groups/${group.id}${action}`, method))
  const problems = [failed && `${failed} con error`, canceled && `${canceled} ${canceled === 1 ? 'cancelado' : 'cancelados'}`].filter(Boolean).join(', ')
  const [confirming, setConfirming] = useState(false)
  const remove = act('', 'DELETE')
  const listId = `playlist-${group.id}`

  return (
    <li className={`shell kind-${jobs[0].options.kind} rounded-xl p-2`}>
      <div className="paper overflow-hidden rounded-md">
        <div aria-hidden="true" className="stripes h-4" />
        <div className="flex items-end gap-4 px-3 py-3 sm:px-4">
          <div className="min-w-0 flex-1">
            <h3 className="heading line-clamp-2 text-xl wrap-anywhere">{group.title}</h3>
            <p className="narrow mt-1 text-[15px] text-muted">{describe(jobs[0].options)}</p>
            <div className="narrow text-[15px]">
              <Expiry jobs={jobs} active={active > 0} />
            </div>
          </div>
          <p className="shrink-0 text-right tabular-nums">
            <span className="wide block text-3xl">
              {done}/{jobs.length}
            </span>
            {problems && <span className="narrow text-[15px] font-bold text-danger">{problems}</span>}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-2 sm:pl-2">
        <Reels progress={progress} spinning={jobs.some((job) => job.status === 'running')} label={`Progreso de la playlist ${group.title}`} className="w-28 shrink-0" />
        <span className="narrow min-w-16 flex-1 font-bold tabular-nums">{active ? `${Math.floor(progress * 100)} %` : saved.length ? bytes(size) : expired ? 'Caducada' : ''}</span>
        {!active && (
          <div className="sm:order-last">
            {saved.length ? (
              <IconButton icon="trash" label={`Borrar la playlist «${group.title}»`} onClick={() => setConfirming(true)} />
            ) : (
              <IconButton icon="close" label="Quitar playlist de la lista" onClick={remove} />
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-auto">
          {saved.length > 0 && (
            <a href={fileUrl(`/groups/${group.id}/zip`)} download={`${group.title}.zip`} className={buttonClass(active ? 'secondary' : 'primary')}>
              <Icon name="download" />
              Guardar ZIP<span className="sr-only"> de «{group.title}» en mi ordenador</span>
            </a>
          )}
          {failed + canceled + expired > 0 && (
            <Button onClick={act('/retry')}>
              <Icon name="retry" />
              {failed + canceled ? `Reintentar ${failed + canceled + expired}` : 'Volver a descargar'}
            </Button>
          )}
          {active > 0 && <Button onClick={act('/cancel')}>Cancelar</Button>}
          <Button aria-expanded={open} aria-controls={listId} onClick={toggle}>
            {open ? 'Ocultar vídeos' : 'Ver vídeos'}
            <Icon name="chevron" className={`size-5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
          </Button>
        </div>
      </div>
      {confirming && (
        <Confirm
          title="¿Borrar la playlist?"
          action="Borrar"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            remove()
          }}
        >
          <p className="text-muted">
            {saved.length === 1 ? 'Se borrará 1 archivo' : `Se borrarán ${saved.length} archivos`} del servidor. Lo que ya hayas guardado en tu dispositivo no se toca.
          </p>
        </Confirm>
      )}
      <ul id={listId} hidden={!open} className="mt-2 border-t border-line pt-1">
        {open && jobs.map((job) => <JobSpine key={job.id} job={job} inside />)}
      </ul>
    </li>
  )
}

export const JobItem = ({ item }: { item: Item }) => (item.jobs ? <JobGroup jobs={item.jobs} /> : <JobSpine job={item.job} />)
