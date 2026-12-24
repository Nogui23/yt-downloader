import type { Job } from '../lib/api'
import { useServerTime } from '../lib/jobs'

/** Cuánto le queda a un archivo en el servidor. En una playlist cuenta desde que termina el último vídeo. */
export function Expiry({ jobs, active = false }: { jobs: Job[]; active?: boolean }) {
  const lasts = jobs.find((job) => job.file)?.file?.lasts
  const now = useServerTime(5000, Boolean(lasts) && !active)
  if (!lasts) return null

  if (active) return <p className="text-muted">Se borrará {Math.round(lasts / 60)} min después de terminar</p>
  const minutes = Math.ceil((Math.max(...jobs.map((job) => job.finished_at ?? 0)) + lasts - now) / 60)
  return <p className={`font-bold ${minutes <= 3 ? 'text-danger' : 'text-muted'}`}>{minutes > 0 ? `Se borra en ${minutes} min` : 'A punto de borrarse'}</p>
}
