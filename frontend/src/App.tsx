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
    <>
      {/* El lomo de la aplicación: a la izquierda en pantallas anchas, abajo en el móvil. */}
      <div className="shell fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)] md:inset-y-0 md:right-auto md:flex md:w-24 md:flex-col md:pb-0">
        <nav aria-label="Secciones" className="flex md:flex-col">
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
              className="relative flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[13px] font-bold text-muted transition-colors duration-150 hover:text-white focus-visible:-outline-offset-4 aria-[current]:bg-rec aria-[current]:text-white md:h-20 md:flex-none"
            >
              <Icon name={section.icon} className="size-6" />
              {section.label}
              {section.path === '/cola' && active > 0 && (
                <span className="absolute top-2 left-1/2 ml-2.5 min-w-5 rounded-[4px] bg-white px-1 text-center text-xs leading-5 font-extrabold text-shell">
                  {active}
                  <span className="sr-only"> pendientes</span>
                </span>
              )}
            </a>
          ))}
        </nav>
        <p aria-hidden="true" className="wide mt-auto hidden rotate-180 self-center pt-6 text-4xl whitespace-nowrap [writing-mode:vertical-rl] md:block md:[@media(max-height:560px)]:hidden">
          Descargador
        </p>
      </div>
      <main className="px-4 pt-[env(safe-area-inset-top)] pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 md:pr-10 md:pb-16 md:pl-34">
        {!connected && (
          <p role="status" className="mt-4 flex w-fit items-center gap-2.5 rounded-lg bg-sheet px-4 py-3 font-bold">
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
