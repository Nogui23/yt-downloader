import { useState } from 'react'
import { Cassette } from '../components/Cassette'
import { JobTape } from '../components/Job'
import { collect, JobItem, type Item } from '../components/JobGroup'
import { Button, buttonClass, Confirm, Spinner, useAction } from '../components/ui'
import { api } from '../lib/api'
import { useJobs } from '../lib/jobs'
import { navigate } from '../lib/router'

export function Queue() {
  const state = useJobs()
  // Las versiones ligeras son cosa del editor, que ya enseña cómo van.
  const jobs = state.jobs?.filter((j) => j.kind !== 'proxy')
  const [confirming, setConfirming] = useState(false)
  const run = useAction()
  // Lo pendiente, en el orden en que se descargará.
  const running = (jobs ?? []).filter((j) => j.status === 'running').reverse()
  const items = collect(jobs ?? [])
  const pending = (status: string) => status === 'queued' || status === 'running'
  // Una playlist sigue a la vista entera mientras le quede algo por descargar.
  const queued = items.filter((i) => (i.jobs ? i.jobs.some((j) => pending(j.status)) : i.job.status === 'queued')).reverse()
  const finished = items.filter((i) => !(i.jobs ?? [i.job]).some((j) => pending(j.status)))

  if (!jobs)
    return (
      <p className="flex justify-center gap-3 pt-[30vh] text-muted">
        <Spinner className="size-5" /> Cargando la cola…
      </p>
    )
  if (!jobs.length)
    return (
      <div className="mx-auto grid max-w-5xl items-center gap-10 pt-10 md:grid-cols-2 md:pt-20">
        <div>
        <h1 className="wide text-5xl">La cola está vacía</h1>
        <p className="mt-4 text-lg text-muted">Cada descarga aparecerá aquí como una cinta que se va llenando.</p>
        <a
          href="/"
          className={buttonClass('primary', 'mt-7')}
          onClick={(event) => {
            event.preventDefault()
            navigate('/')
          }}
        >
          Descargar un vídeo
        </a>
        </div>
        <Cassette title="Cinta sin grabar" kind="blank" large />
      </div>
    )

  return (
    <div className="mx-auto max-w-5xl space-y-12 pt-8 md:pt-12">
      <h1 className="wide text-5xl">Cola</h1>
      {running.length > 0 && (
        <section aria-label="Descargando ahora" className={`grid gap-x-6 gap-y-8 ${running.length > 1 ? 'md:grid-cols-2' : ''}`}>
          {running.map((job) => (
            <JobTape key={job.id} job={job} solo={running.length === 1} />
          ))}
        </section>
      )}
      <List title="Pendientes" items={queued} />
      <List title="Terminadas" items={finished} action={<Button onClick={() => setConfirming(true)}>Borrar todo</Button>} />
      {confirming && (
        <Confirm
          title="¿Borrar todo lo terminado?"
          action="Borrar todo"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            void run(() => api('/jobs/finished', 'DELETE'))
          }}
        >
          <p className="text-muted">Se borrarán también los archivos del servidor. Lo que ya hayas guardado en tu dispositivo no se toca.</p>
        </Confirm>
      )}
    </div>
  )
}

function List({ title, items, action }: { title: string; items: Item[]; action?: React.ReactNode }) {
  if (!items.length) return null
  return (
    <section aria-label={title}>
      <div className="mb-3 flex min-h-11 items-center justify-between">
        <h2 className="heading text-2xl">{title}</h2>
        {action}
      </div>
      <ul className="space-y-1.5">
        {items.map((item) => (
          <JobItem key={item.id} item={item} />
        ))}
      </ul>
    </section>
  )
}
