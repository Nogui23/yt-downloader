import { useCallback, useEffect, useState } from 'react'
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
    <div className="md:pl-60">
      <nav
        aria-label="Secciones"
        className="glass fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-40 flex rounded-[26px] p-1.5 md:inset-x-auto md:inset-y-4 md:left-4 md:w-52 md:flex-col md:gap-1 md:p-3"
      >
        <p className="hidden items-center gap-2.5 px-2 pt-2 pb-5 text-lg font-bold md:flex">
          <img src="/icon.svg" alt="" className="size-8" /> Descargador
        </p>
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
            className="flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-[20px] text-xs font-semibold text-muted transition hover:text-ink aria-[current]:bg-accent-soft aria-[current]:text-accent md:min-h-11 md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-2xl md:px-3 md:text-base"
          >
            <Icon name={section.icon} className="size-[22px]" />
            <span>
              {section.label}
              {section.path === '/cola' && active > 0 && (
                <span className="ml-1.5 inline-block min-w-5 rounded-full bg-accent px-1.5 text-center text-xs leading-5 text-on-accent">
                  {active}
                  <span className="sr-only"> pendientes</span>
                </span>
              )}
            </span>
          </a>
        ))}
      </nav>
      <main className="px-4 pt-[env(safe-area-inset-top)] pb-[calc(7rem+env(safe-area-inset-bottom))] md:px-8 md:pb-12">
        {!connected && (
          <p role="status" className="card mx-auto mt-4 flex max-w-2xl items-center gap-2 p-3 text-sm text-warn">
            <Spinner /> Se ha perdido la conexión con el servidor. Reconectando…
          </p>
        )}
        {current.path === '/' && <Download />}
        {current.path === '/cola' && <Queue />}
        {current.path === '/ajustes' && <Settings onLogout={onLogout} />}
      </main>
    </div>
  )
}
