import { useState } from 'react'
import { JobCard } from '../components/JobCard'
import { Button, buttonClass, Confirm, Empty, Spinner, useAction } from '../components/ui'
import { api, type Job } from '../lib/api'
import { useJobs } from '../lib/jobs'
import { navigate } from '../lib/router'

export function Queue() {
  const { jobs } = useJobs()
  const [confirming, setConfirming] = useState(false)
  const run = useAction()

  if (!jobs)
    return (
      <p className="flex justify-center gap-3 pt-20 text-muted">
        <Spinner className="size-5" /> Cargando la cola…
      </p>
    )

  // Lo que está en marcha arriba y lo pendiente en el orden en que se descargará.
  const running = jobs.filter((j) => j.status === 'running')
  const queued = jobs.filter((j) => j.status === 'queued').reverse()
  const finished = jobs.filter((j) => !['running', 'queued'].includes(j.status))

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <h1 className="pt-4 text-3xl font-bold tracking-tight">Cola</h1>
      {!jobs.length && (
        <Empty icon="queue" title="No hay descargas">
          <p className="text-muted">Pega un enlace y aquí verás cómo avanza.</p>
          <a
            href="/"
            className={buttonClass('primary', 'mt-2')}
            onClick={(event) => {
              event.preventDefault()
              navigate('/')
            }}
          >
            Descargar un vídeo
          </a>
        </Empty>
      )}
      <Group title="En marcha" jobs={running} />
      <Group title="En espera" jobs={queued} />
      <Group title="Terminadas" jobs={finished}>
        <Button onClick={() => setConfirming(true)}>Vaciar</Button>
      </Group>
      {confirming && (
        <Confirm
          title="¿Vaciar las terminadas?"
          action="Vaciar"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            void run(() => api('/jobs/finished', 'DELETE'))
          }}
        >
          <p className="text-muted">Solo se borra el historial de la cola. Los archivos descargados siguen en el servidor.</p>
        </Confirm>
      )}
    </div>
  )
}

function Group({ title, jobs, children }: { title: string; jobs: Job[]; children?: React.ReactNode }) {
  if (!jobs.length) return null
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex min-h-11 items-center justify-between">
        <h2 className="text-lg font-semibold">
          {title} <span className="font-normal text-muted">{jobs.length}</span>
        </h2>
        {children}
      </div>
      {jobs.map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
    </section>
  )
}
