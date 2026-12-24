import { useState, type FormEvent } from 'react'
import { Button, Note } from '../components/ui'
import { api } from '../lib/api'

export function Access({ configured, onDone }: { configured: boolean; onDone: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password'))
    if (!configured && password !== data.get('repeat')) return setError('Las contraseñas no coinciden.')
    setBusy(true)
    setError('')
    try {
      if (configured) await api('/login', 'POST', { password })
      else await api('/setup', 'POST', { code: String(data.get('code')), password })
      onDone()
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <form onSubmit={submit} className="glass appear w-full max-w-sm space-y-4 rounded-[28px] p-6 sm:p-8">
        <img src="/icon.svg" alt="" className="size-14" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{configured ? 'Descargador' : 'Crea tu contraseña'}</h1>
          <p className="mt-1 text-muted">
            {configured ? 'Escribe tu contraseña para entrar.' : 'El código aparece al terminar la instalación en el servidor.'}
          </p>
        </div>
        {!configured && (
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Código de instalación</span>
            <input name="code" required autoFocus autoComplete="one-time-code" autoCapitalize="characters" className="field w-full" />
          </label>
        )}
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">Contraseña</span>
          <input
            name="password"
            type="password"
            required
            minLength={configured ? undefined : 8}
            autoFocus={configured}
            autoComplete={configured ? 'current-password' : 'new-password'}
            className="field w-full"
          />
        </label>
        {!configured && (
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Repite la contraseña</span>
            <input name="repeat" type="password" required autoComplete="new-password" className="field w-full" />
          </label>
        )}
        {error && <Note tone="error">{error}</Note>}
        <Button type="submit" variant="primary" busy={busy} className="w-full">
          {configured ? 'Entrar' : 'Crear contraseña'}
        </Button>
      </form>
    </main>
  )
}
