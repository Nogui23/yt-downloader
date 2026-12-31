import type { ComponentType } from 'react'

/**
 * Todo lo que se pide al servidor pasa por aquí.
 * La demo estática (`npm run build:demo`) cambia este archivo entero por `src/demo/server.tsx`.
 */
export type Events = Pick<EventSource, 'close' | 'readyState'> & {
  onerror: (() => void) | null
  addEventListener(type: 'snapshot' | 'update', listener: (event: { data: string }) => void): void
}

export const request = (path: string, init?: RequestInit): Promise<Response> => fetch(`/api${path}`, init)

/** Dirección de un archivo, para enlaces, vídeos e imágenes. */
export const fileUrl = (path: string): string => `/api${path}`

export const openEvents = (): Events => new EventSource('/api/events') as Events

const SIZES = { small: ['hqdefault'], large: ['maxresdefault', 'hq720', 'hqdefault'] }

/** Miniaturas de un vídeo de YouTube, de mejor a peor. */
export const thumbnails = (id: string, size: keyof typeof SIZES): string[] => SIZES[size].map((name) => `https://i.ytimg.com/vi/${id}/${name}.jpg`)

/** Solo existen en la demo. */
export const DemoNotice: ComponentType | null = null
export const DemoExamples: ComponentType<{ onPick: (url: string) => void }> | null = null
