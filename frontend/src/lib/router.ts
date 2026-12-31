import type React from 'react'
import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
addEventListener('popstate', () => listeners.forEach((l) => l()))

export function navigate(path: string) {
  if (path !== location.pathname) history.pushState(null, '', path)
  scrollTo(0, 0)
  listeners.forEach((l) => l())
}

/** Para enlaces internos: respeta abrir en otra pestaña. */
export function follow(event: React.MouseEvent<HTMLAnchorElement>) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  navigate(event.currentTarget.pathname)
}

export function usePath() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // Un alojamiento estático puede añadir una barra al final.
    () => location.pathname.replace(/(.)\/$/, '$1'),
  )
}
