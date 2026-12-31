import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Job } from './api'
import { openEvents, type Events } from './server'

/** Copia local de la cola, alimentada por SSE. */
interface State {
  jobs: Job[] | null
  connected: boolean
  /** Lo que adelanta el reloj del servidor al de este dispositivo, en milisegundos. */
  offset: number
  /** Segundos que duran las descargas en el servidor. */
  keep: number
  /** El servidor en marcha es de una versión anterior a esta web. */
  outdated: boolean
}

let state: State = { jobs: null, connected: true, offset: 0, keep: 900, outdated: false }
let source: Events | null = null
let retry: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

export function connectJobs() {
  const open = () => {
    source = openEvents()
    source.addEventListener('snapshot', (event) => {
      const { now, keep, outdated, jobs } = JSON.parse(event.data) as { now: number; keep: number; outdated?: boolean; jobs: Job[] }
      set({ jobs, connected: true, keep, outdated: outdated ?? true, offset: now * 1000 - Date.now() })
    })
    source.addEventListener('update', (event) => {
      const { changed, removed } = JSON.parse(event.data) as { changed: Job[]; removed: string[] }
      const byId = new Map((state.jobs ?? []).map((job) => [job.id, job]))
      removed.forEach((id) => byId.delete(id))
      changed.forEach((job) => byId.set(job.id, job))
      set({ jobs: [...byId.values()].sort((a, b) => b.created_at - a.created_at) })
    })
    source.onerror = () => {
      set({ connected: false })
      // El navegador reconecta solo, salvo si ha recibido un error HTTP.
      if (source?.readyState === EventSource.CLOSED) retry = setTimeout(open, 3000)
    }
  }
  open()
  return () => {
    clearTimeout(retry)
    source?.close()
    source = null
    state = { jobs: null, connected: true, offset: 0, keep: 900, outdated: false }
  }
}

/** Hora del servidor en segundos, que avanza mientras haga falta. */
export function useServerTime(every: number, active: boolean): number {
  const { offset } = useJobs()
  const [, tick] = useState(0)
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => tick((n) => n + 1), every)
    return () => clearInterval(timer)
  }, [every, active])
  return (Date.now() + offset) / 1000
}

export function useJobs() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}
