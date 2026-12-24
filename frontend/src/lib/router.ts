import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
addEventListener('popstate', () => listeners.forEach((l) => l()))

export function navigate(path: string) {
  if (path !== location.pathname) history.pushState(null, '', path)
  scrollTo(0, 0)
  listeners.forEach((l) => l())
}

export function usePath() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => location.pathname,
  )
}
