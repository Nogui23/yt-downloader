import { useState } from 'react'
import { useAmbient } from '../components/Ambient'
import { ambientImage, videoId } from '../components/Artwork'
import { JobRow, JobTile } from '../components/Job'
import { Button, buttonClass, Confirm, Spinner, useAction } from '../components/ui'
import { api, type Job } from '../lib/api'
import { useJobs } from '../lib/jobs'
import { navigate } from '../lib/router'

export function Queue() {
  const { jobs } = useJobs()
  const [confirming, setConfirming] = useState(false)
  const run = useAction()
  // Lo pendiente, en el orden en que se descargará.
  const running = (jobs ?? []).filter((j) => j.status === 'running').reverse()
  const queued = (jobs ?? []).filter((j) => j.status === 'queued').reverse()
  const finished = (jobs ?? []).filter((j) => !['running', 'queued'].includes(j.status))
  const light = running[0] ?? jobs?.[0]
  useAmbient(light ? ambientImage(videoId(light.url)) : null)

  if (!jobs)
    return (
      <p className="flex justify-center gap-3 pt-[30vh] text-muted">
        <Spinner className="size-5" /> Cargando la cola…
      </p>
    )
  if (!jobs.length)
    return (
      <div className="mx-auto max-w-xl pt-[26vh] text-center">
        <h1 className="display text-4xl sm:text-5xl">La cola está vacía</h1>
        <p className="mt-4 text-lg text-muted">Aquí verás cómo avanza cada descarga.</p>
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
    )

  return (
    <div className="mx-auto max-w-5xl space-y-12 pt-8 md:pt-12">
      <h1 className="display text-5xl">Cola</h1>
      {running.length > 0 && (
        <section aria-label="Descargando ahora" className={`grid gap-x-6 gap-y-8 ${running.length > 1 ? 'sm:grid-cols-2' : 'max-w-3xl'}`}>
          {running.map((job) => (
            <JobTile key={job.id} job={job} large />
          ))}
        </section>
      )}
      <List title="A continuación" jobs={queued} />
      <List title="Terminadas" jobs={finished} action={<Button onClick={() => setConfirming(true)}>Vaciar</Button>} />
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
          <p className="text-muted">Solo se borra esta lista. Los archivos descargados siguen en el servidor.</p>
        </Confirm>
      )}
    </div>
  )
}

function List({ title, jobs, action }: { title: string; jobs: Job[]; action?: React.ReactNode }) {
  if (!jobs.length) return null
  return (
    <section aria-label={title}>
      <div className="mb-3 flex min-h-11 items-center justify-between">
        <h2 className="title text-2xl">{title}</h2>
        {action}
      </div>
      <ul className="panel divide-y divide-line rounded-[28px] px-4 sm:px-5">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </ul>
    </section>
  )
}
