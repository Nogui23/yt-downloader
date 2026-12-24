import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Confirm, Note, Segmented, Spinner, useAction } from '../components/ui'
import { api, type Settings as Values, type System, type Ytdlp } from '../lib/api'
import { bytes } from '../lib/format'
import { getTheme, setTheme } from '../lib/theme'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-3 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <h2 className="heading text-2xl lg:pt-4">{title}</h2>
      <div className="divide-y divide-line rounded-xl bg-sheet px-5">{children}</div>
    </section>
  )
}

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-4">
      <div className="min-w-0 flex-1 basis-60">
        <p className="font-bold">{label}</p>
        {hint && <div className="mt-0.5 text-[15px] leading-snug text-muted wrap-anywhere">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

export function Settings() {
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

  const used = system ? 1 - system.disk_free / system.disk_total : 0
  return (
    <div className="mx-auto max-w-5xl space-y-8 pt-8 md:pt-12">
      <h1 className="wide mb-10 text-5xl">Ajustes</h1>
      {error && <Note tone="error">{error}</Note>}
      {!values && !error && <Spinner className="size-6" />}
      {values && system && (
        <>
          <Section title="Espacio en disco">
            <div className="py-5">
              <p className="flex flex-wrap items-baseline justify-between gap-x-6">
                <span className="wide text-[1.7rem] sm:text-4xl">{bytes(system.disk_free)} libres</span>
                <span className="text-muted">de {bytes(system.disk_total)}</span>
              </p>
              <div role="meter" aria-label="Disco ocupado" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)} className="mt-4 h-5 overflow-hidden rounded-[3px] bg-fill">
                <div className="h-full bg-rec" style={{ width: `${used * 100}%` }} />
              </div>
            </div>
            <Row label="Tus descargas" hint={`Se borran solas a los ${system.keep_minutes} minutos. Están en ${system.media_dir}`}>
              <span className="text-muted tabular-nums">{bytes(system.media_used)}</span>
            </Row>
            <Row label="Espacio que se reserva" hint="No se descarga nada si quedaría menos que esto.">
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void save({ min_free_gb: Number(new FormData(event.currentTarget).get('free')) })
                }}
              >
                <input name="free" type="number" min="0.5" max="1000" step="0.5" required defaultValue={values.min_free_gb} aria-label="Gigabytes que se reservan" className="field w-20" />
                <span className="text-muted">GB</span>
                <Button type="submit">Guardar</Button>
              </form>
            </Row>
          </Section>

          <Section title="General">
            <Row label="Aspecto">
              <Segmented
                legend="Aspecto"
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
            </Row>
            <Row label="Descargas a la vez" hint={values.max_concurrent > 3 ? 'Con tantas es más fácil que YouTube limite las peticiones.' : undefined}>
              <Segmented legend="Descargas a la vez" value={values.max_concurrent} onChange={(max_concurrent) => save({ max_concurrent })} options={[1, 2, 3, 4, 5].map((value) => ({ value, label: String(value) }))} />
            </Row>
            {system.gpu && (
              <Row label="Exportar con la gráfica" hint="Es más rápido. Si falla con algún vídeo, se usa el procesador.">
                <Segmented
                  legend="Exportar con la gráfica"
                  value={values.use_gpu ? 1 : 0}
                  onChange={(value) => save({ use_gpu: value === 1 })}
                  options={[
                    { value: 1, label: 'Sí' },
                    { value: 0, label: 'No' },
                  ]}
                />
              </Row>
            )}
          </Section>

          <Cookies present={hasCookies} onChange={setHasCookies} />
          <Updates />
        </>
      )}
    </div>
  )
}

function Updates() {
  const [status, setStatus] = useState<Ytdlp | null>(null)
  const run = useAction()
  const running = status?.state === 'running'
  useEffect(() => {
    const load = () => void api<Ytdlp>('/system/ytdlp').then(setStatus, () => {})
    load()
    if (!running) return
    const timer = setInterval(load, 1500)
    return () => clearInterval(timer)
  }, [running])
  if (!status) return null

  const when = status.at && new Date(status.at * 1000).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <Section title="Actualizaciones">
      <Row
        label={`yt-dlp ${status.version}`}
        hint={
          <>
            <p>Es lo que habla con YouTube. Si las descargas empiezan a fallar, actualízalo.</p>
            <div role="status">
              {running ? <p>Buscando e instalando la última versión…</p> : status.state === 'failed' ? <Note tone="error">{status.message}</Note> : when && <p>{`${status.message} Comprobado: ${when}.`}</p>}
            </div>
          </>
        }
      >
        <Button busy={running} onClick={() => run(async () => setStatus(await api<Ytdlp>('/system/ytdlp/update', 'POST')))}>
          {running ? 'Actualizando' : 'Actualizar'}
        </Button>
      </Row>
    </Section>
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
      <Row
        label={present ? 'Hay cookies guardadas' : 'No hay cookies guardadas'}
        hint="Permiten descargar vídeos a los que tu cuenta tiene acceso, como los privados o los de miembros. Se guardan en tu servidor y no se vuelven a mostrar."
      >
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept=".txt,text/plain" hidden onChange={(event) => upload(event.target.files?.[0])} />
          <Button onClick={() => input.current?.click()}>{present ? 'Sustituir' : 'Subir cookies.txt'}</Button>
          {present && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              Borrar
            </Button>
          )}
        </div>
      </Row>
      <div className="py-4">
        <Note tone="warn">Usar cookies puede hacer que YouTube restrinja o suspenda la cuenta. Es más prudente usar una secundaria.</Note>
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
