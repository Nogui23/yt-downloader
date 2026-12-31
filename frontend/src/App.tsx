import { useEffect } from 'react'
import { Icon, type IconName } from './components/icons'
import { Spinner, ToastProvider } from './components/ui'
import { connectJobs, useJobs } from './lib/jobs'
import { navigate, usePath } from './lib/router'
import { DemoNotice } from './lib/server'
import { Download } from './pages/Download'
import { Queue } from './pages/Queue'
import { Editor } from './pages/Editor'
import { Settings } from './pages/Settings'

const sections: { path: string; label: string; icon: IconName }[] = [
  { path: '/', label: 'Descargar', icon: 'download' },
  { path: '/cola', label: 'Cola', icon: 'queue' },
  { path: '/ajustes', label: 'Ajustes', icon: 'settings' },
]

export function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  )
}

function Shell() {
  const path = usePath()
  const { jobs, connected, outdated } = useJobs()
  useEffect(connectJobs, [])
  const active = jobs?.filter((j) => j.kind !== 'proxy' && (j.status === 'running' || j.status === 'queued')).length ?? 0
  // El editor cuelga de la cola, que es desde donde se abre.
  const editing = path.match(/^\/editor\/(\w+)$/)?.[1]
  const current = editing ? sections[1] : (sections.find((s) => s.path === path) ?? sections[0])
  useEffect(() => {
    document.title = `${editing ? 'Editor' : current.label} · Descargador`
  }, [current, editing])

  return (
    <>
      {/* El lomo de la aplicación: a la izquierda en pantallas anchas, abajo en el móvil. */}
      <div className={`shell fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)] md:inset-y-0 md:right-auto md:flex md:w-24 md:flex-col md:pb-0 ${editing ? 'max-md:hidden' : ''}`}>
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
      <main
        className={`pt-[env(safe-area-inset-top)] ${editing ? 'px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] md:pr-4 md:pl-28 lg:flex lg:h-dvh lg:flex-col lg:pb-4' : 'px-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 md:pr-10 md:pb-16 md:pl-34'}`}
      >
        {DemoNotice && !editing && <DemoNotice />}
        {!connected && (
          <p role="status" className="mt-4 flex w-fit items-center gap-2.5 rounded-lg bg-sheet px-4 py-3 font-bold">
            <Spinner /> Sin conexión con el servidor. Reconectando…
          </p>
        )}
        {connected && outdated && (
          <p role="status" className="mt-4 w-fit rounded-lg bg-sheet px-4 py-3 font-bold">
            La aplicación se ha actualizado. Ciérrala y vuelve a abrirla en el servidor para que todo funcione.
          </p>
        )}
        {current.path === '/' && <Download />}
        {current.path === '/cola' && !editing && <Queue />}
        {editing && <Editor key={editing} id={editing} />}
        {current.path === '/ajustes' && <Settings />}
      </main>
    </>
  )
}
