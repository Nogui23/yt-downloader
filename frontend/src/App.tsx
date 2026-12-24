import { useCallback, useEffect, useState } from 'react'
import { Ambient } from './components/Ambient'
import { Icon, type IconName } from './components/icons'
import { Button, Spinner, ToastProvider } from './components/ui'
import { api, setUnauthorizedHandler } from './lib/api'
import { connectJobs, useJobs } from './lib/jobs'
import { navigate, usePath } from './lib/router'
import { Access } from './pages/Access'
import { Download } from './pages/Download'
import { Queue } from './pages/Queue'
import { Settings } from './pages/Settings'

const sections: { path: string; label: string; icon: IconName }[] = [
  { path: '/', label: 'Descargar', icon: 'download' },
  { path: '/cola', label: 'Cola', icon: 'queue' },
  { path: '/ajustes', label: 'Ajustes', icon: 'settings' },
]

export function App() {
  return (
    <>
      <Ambient />
      <Gate />
    </>
  )
}

function Gate() {
  const [session, setSession] = useState<{ configured: boolean; authenticated: boolean } | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    setError('')
    api<{ configured: boolean; authenticated: boolean }>('/session').then(setSession, (reason: Error) => setError(reason.message))
  }, [])
  useEffect(() => {
    setUnauthorizedHandler(load)
    load()
  }, [load])

  if (error)
    return (
      <main className="grid min-h-dvh place-content-center justify-items-center gap-4 p-6 text-center">
        <p role="alert">{error}</p>
        <Button onClick={load}>Reintentar</Button>
      </main>
    )
  if (!session)
    return (
      <main className="grid min-h-dvh place-items-center text-muted" aria-label="Cargando">
        <Spinner className="size-7" />
      </main>
    )
  if (!session.authenticated) return <Access configured={session.configured} onDone={load} />
  return (
    <ToastProvider>
      <Shell onLogout={load} />
    </ToastProvider>
  )
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const path = usePath()
  const { jobs, connected } = useJobs()
  useEffect(() => connectJobs(onLogout), [onLogout])
  const active = jobs?.filter((j) => j.status === 'running' || j.status === 'queued').length ?? 0
  const current = sections.find((s) => s.path === path) ?? sections[0]
  useEffect(() => {
    document.title = `${current.label} · Descargador`
  }, [current])

  return (
    <>
      {/* Cápsula flotante: abajo en el móvil, a un lado en pantallas anchas. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-40 flex justify-center md:inset-y-0 md:right-auto md:left-5 md:items-center">
        <nav aria-label="Secciones" className="glass pointer-events-auto flex gap-1 rounded-[32px] p-1.5 md:flex-col">
          {sections.map((section) => (
            <a
              key={section.path}
              href={section.path}
              aria-current={section === current ? 'page' : undefined}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return
                event.preventDefault()
                navigate(section.path)
              }}
              className="relative flex h-14 w-24 flex-col items-center justify-center gap-1 rounded-[26px] text-xs font-semibold text-muted transition duration-200 hover:text-ink aria-[current]:bg-raised aria-[current]:text-ink md:h-16 md:w-20"
            >
              <Icon name={section.icon} className="size-6" />
              {section.label}
              {section.path === '/cola' && active > 0 && (
                <span className="absolute top-1 left-1/2 ml-2 min-w-[18px] rounded-full bg-accent px-1 text-center text-[11px] leading-[18px] font-bold text-on-accent">
                  {active}
                  <span className="sr-only"> pendientes</span>
                </span>
              )}
            </a>
          ))}
        </nav>
      </div>
      <main className="px-4 pt-[env(safe-area-inset-top)] pb-[calc(7.5rem+env(safe-area-inset-bottom))] sm:px-6 md:pr-8 md:pb-16 md:pl-34">
        {!connected && (
          <p role="status" className="glass mx-auto mt-4 flex w-fit items-center gap-2.5 rounded-full px-5 py-2.5 font-medium">
            <Spinner /> Sin conexión con el servidor. Reconectando…
          </p>
        )}
        {current.path === '/' && <Download />}
        {current.path === '/cola' && <Queue />}
        {current.path === '/ajustes' && <Settings onLogout={onLogout} />}
      </main>
    </>
  )
}
