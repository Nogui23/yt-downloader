import { useEffect, useState } from 'react'
import type { Job } from '../lib/api'
import { useJobs } from '../lib/jobs'

/** Cuánto le queda a un archivo en el servidor. En una playlist cuenta desde que termina el último vídeo. */
export function Expiry({ jobs, active = false }: { jobs: Job[]; active?: boolean }) {
  const { offset } = useJobs()
  const [, tick] = useState(0)
  const lasts = jobs.find((job) => job.file)?.file?.lasts
  useEffect(() => {
    if (!lasts || active) return
    const timer = setInterval(() => tick((n) => n + 1), 5000)
    return () => clearInterval(timer)
  }, [lasts, active])
  if (!lasts) return null

  if (active) return <p className="text-muted">Se borrará {Math.round(lasts / 60)} min después de terminar</p>
  const end = Math.max(...jobs.map((job) => job.finished_at ?? 0)) + lasts
  const minutes = Math.ceil((end - (Date.now() + offset) / 1000) / 60)
  return <p className={`font-bold ${minutes <= 3 ? 'text-danger' : 'text-muted'}`}>{minutes > 0 ? `Se borra en ${minutes} min` : 'A punto de borrarse'}</p>
}
