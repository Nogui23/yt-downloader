import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, Choices, Confirm, Note, ProgressBar, Spinner, useAction } from '../components/ui'
import { api, type Settings as Values, type System } from '../lib/api'
import { bytes } from '../lib/format'
import { getTheme, setTheme } from '../lib/theme'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  )
}

export function Settings({ onLogout }: { onLogout: () => void }) {
  const [values, setValues] = useState<Values | null>(null)
  const [system, setSystem] = useState<System | null>(null)
  const [hasCookies, setHasCookies] = useState(false)
  const [theme, chooseTheme] = useState(getTheme)
  const [error, setError] = useState('')
  const run = useAction()

  useEffect(() => {
    Promise.all([api<Values>('/settings'), api<System>('/system'), api<{ present: boolean }>('/settings/cookies')]).then(
      ([settings, info, cookies]) => {
        setValues(settings)
        setSystem(info)
        setHasCookies(cookies.present)
      },
      (reason: Error) => setError(reason.message),
    )
  }, [])

  async function save(next: Partial<Values>) {
    if (!values) return
    const previous = values
    const merged = { ...values, ...next }
    setValues(merged)
    if (!(await run(() => api('/settings', 'PUT', merged), 'Ajustes guardados'))) setValues(previous)
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="pt-4 text-3xl font-bold tracking-tight">Ajustes</h1>
      <Section title="Aspecto">
        <Choices
          segmented
          legend="Tema"
          value={theme}
          onChange={(value) => {
            setTheme(value)
            chooseTheme(value)
          }}
          options={[
            { value: 'auto', label: 'Automático' },
            { value: 'light', label: 'Claro' },
            { value: 'dark', label: 'Oscuro' },
          ]}
        />
      </Section>

      {error && <Note tone="error">{error}</Note>}
      {!values && !error && <Spinner className="mx-auto size-6" />}
      {values && system && (
        <>
          <Section title="Descargas">
            <Choices
              legend="Descargas simultáneas"
              value={values.max_concurrent}
              onChange={(max_concurrent) => save({ max_concurrent })}
              options={[1, 2, 3, 4, 5].map((value) => ({ value, label: String(value) }))}
            />
            {values.max_concurrent > 3 && <Note tone="warn">Con muchas a la vez es más fácil que YouTube limite las peticiones.</Note>}
            <form
              onSubmit={(event) => {
                event.preventDefault()
                void save({ min_free_gb: Number(new FormData(event.currentTarget).get('free')) })
              }}
            >
              <label className="block">
                <span className="mb-2 block text-sm font-medium text-muted">Espacio que debe quedar libre siempre, en GB</span>
                <span className="flex gap-2">
                  <input name="free" type="number" min="0.5" max="1000" step="0.5" required defaultValue={values.min_free_gb} className="field w-28" />
                  <Button type="submit">Guardar</Button>
                </span>
              </label>
            </form>
          </Section>

          <Section title="Almacenamiento">
            <ProgressBar value={1 - system.disk_free / system.disk_total} label="Disco ocupado" />
            <p className="text-muted">
              {bytes(system.disk_free)} libres de {bytes(system.disk_total)}. Tus descargas ocupan {bytes(system.media_used)}.
            </p>
            <p className="text-sm wrap-anywhere text-muted">Carpeta: {system.media_dir}</p>
          </Section>

          <Cookies present={hasCookies} onChange={setHasCookies} />
          <PasswordForm />

          <Section title="Sistema">
            <p className="text-muted">yt-dlp {system.ytdlp_version}</p>
            <Button onClick={() => run(() => api('/logout', 'POST')).then((ok) => ok && onLogout())}>Cerrar sesión</Button>
          </Section>
        </>
      )}
    </div>
  )
}

function Cookies({ present, onChange }: { present: boolean; onChange: (present: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [deleting, setDeleting] = useState(false)
  const run = useAction()

  async function upload(file: File | undefined) {
    if (!file) return
    const body = new FormData()
    body.append('file', file)
    if (await run(() => api('/settings/cookies', 'PUT', body), 'Cookies guardadas')) onChange(true)
    if (input.current) input.current.value = ''
  }

  return (
    <Section title="Cookies de YouTube">
      <p className="text-muted">
        Opcional. Sirven para vídeos a los que tu cuenta tiene acceso, como los privados o los de miembros. Se guardan solo en tu servidor y no se vuelven a mostrar.
      </p>
      <Note tone="warn">Usar cookies puede hacer que YouTube restrinja o suspenda la cuenta. Mejor con una cuenta secundaria.</Note>
      <p className="font-medium">{present ? 'Hay cookies guardadas.' : 'No hay cookies guardadas.'}</p>
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept=".txt,text/plain" hidden onChange={(event) => upload(event.target.files?.[0])} />
        <Button onClick={() => input.current?.click()}>{present ? 'Sustituir cookies.txt' : 'Subir cookies.txt'}</Button>
        {present && (
          <Button variant="danger" onClick={() => setDeleting(true)}>
            Borrar cookies
          </Button>
        )}
      </div>
      {deleting && (
        <Confirm
          title="¿Borrar las cookies?"
          action="Borrar"
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            setDeleting(false)
            if (await run(() => api('/settings/cookies', 'DELETE'), 'Cookies borradas')) onChange(false)
          }}
        >
          <p className="text-muted">Los vídeos que necesiten tu cuenta dejarán de poder descargarse.</p>
        </Confirm>
      )}
    </Section>
  )
}

function PasswordForm() {
  const run = useAction()
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const body = { current: data.get('current'), new: data.get('new') }
    if (await run(() => api('/password', 'POST', body), 'Contraseña cambiada')) form.reset()
  }
  return (
    <Section title="Contraseña">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-muted">Contraseña actual</span>
          <input name="current" type="password" required autoComplete="current-password" className="field w-full" />
        </label>
        <label className="block space-y-1.5">
          <span className="text-sm font-medium text-muted">Contraseña nueva</span>
          <input name="new" type="password" required minLength={8} autoComplete="new-password" className="field w-full" />
        </label>
        <p className="text-sm text-muted sm:col-span-2">Al cambiarla se cierra la sesión en los demás dispositivos.</p>
        <Button type="submit" className="sm:justify-self-start">
          Cambiar contraseña
        </Button>
      </form>
    </Section>
  )
}
