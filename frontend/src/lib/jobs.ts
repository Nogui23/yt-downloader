import { useSyncExternalStore } from 'react'
import type { Job } from './api'

/** Copia local de la cola, alimentada por SSE. */
interface State {
  jobs: Job[] | null
  connected: boolean
}

let state: State = { jobs: null, connected: true }
let source: EventSource | null = null
let retry: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
}

export function connectJobs(onSessionLost: () => void) {
  const open = () => {
    source = new EventSource('/api/events')
    source.addEventListener('snapshot', (event) => set({ jobs: JSON.parse(event.data), connected: true }))
    source.addEventListener('update', (event) => {
      const { changed, removed } = JSON.parse(event.data) as { changed: Job[]; removed: string[] }
      const byId = new Map((state.jobs ?? []).map((job) => [job.id, job]))
      removed.forEach((id) => byId.delete(id))
      changed.forEach((job) => byId.set(job.id, job))
      set({ jobs: [...byId.values()].sort((a, b) => b.created_at - a.created_at) })
    })
    source.onerror = async () => {
      set({ connected: false })
      // El navegador reconecta solo salvo si recibe un error HTTP; entonces hay que averiguar la causa.
      if (source?.readyState !== EventSource.CLOSED) return
      const session = await fetch('/api/session')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
      if (session && !session.authenticated) onSessionLost()
      else if (source) retry = setTimeout(open, 3000)
    }
  }
  open()
  return () => {
    clearTimeout(retry)
    source?.close()
    source = null
    state = { jobs: null, connected: true }
  }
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
