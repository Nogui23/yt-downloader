import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { Icon, type IconName } from './icons'

type Variant = 'primary' | 'secondary' | 'danger'
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:brightness-110 disabled:brightness-100',
  secondary: 'bg-accent-soft text-accent hover:brightness-95 dark:hover:brightness-125',
  danger: 'text-danger border border-current hover:bg-danger/10',
}

export const buttonClass = (variant: Variant = 'secondary', extra = '') =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 font-semibold whitespace-nowrap transition active:scale-[0.98] disabled:opacity-55 disabled:active:scale-100 ${variants[variant]} ${extra}`

export function Button({
  variant,
  className,
  busy,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy} aria-busy={busy} className={buttonClass(variant, className)}>
      {busy && <Spinner />}
      {children}
    </button>
  )
}

export function IconButton({ icon, label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return (
    <button
      type="button"
      {...props}
      aria-label={label}
      title={label}
      className="grid size-11 shrink-0 place-items-center rounded-full text-muted transition hover:bg-accent-soft hover:text-accent disabled:opacity-45"
    >
      <Icon name={icon} />
    </button>
  )
}

export function Spinner({ className = 'size-4' }: { className?: string }) {
  return <span aria-hidden="true" className={`${className} inline-block shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent`} />
}

export interface Choice<T> {
  value: T
  label: string
  detail?: string
}

/** Grupo de opciones accesible: por dentro son botones de radio. */
export function Choices<T extends string | number>({
  legend,
  options,
  value,
  onChange,
  segmented = false,
}: {
  legend: string
  options: Choice<T>[]
  value: T
  onChange: (value: T) => void
  segmented?: boolean
}) {
  const name = useId()
  return (
    <fieldset className="min-w-0">
      <legend className={segmented ? 'sr-only' : 'mb-2 text-sm font-medium text-muted'}>{legend}</legend>
      <div className={segmented ? 'flex rounded-full border border-line bg-field p-1' : 'flex flex-wrap gap-2'}>
        {options.map((option) => (
          <label
            key={option.value}
            className={`relative flex min-h-11 items-center justify-center gap-1.5 px-4 text-[15px] transition has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${
              segmented
                ? 'flex-1 rounded-full font-semibold text-muted has-checked:bg-accent has-checked:text-on-accent'
                : 'rounded-2xl border border-control bg-field has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent has-checked:ring-1 has-checked:ring-accent'
            }`}
          >
            <input
              type="radio"
              name={name}
              className="absolute inset-0 cursor-pointer appearance-none rounded-[inherit] outline-none"
              checked={option.value === value}
              onChange={() => onChange(option.value)}
            />
            <span className="font-semibold">{option.label}</span>
            {option.detail && <span className="text-sm opacity-90">{option.detail}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const tones = { info: ['info', 'text-muted'], warn: ['alert', 'text-warn'], error: ['alert', 'text-danger'] } as const

export function Note({ tone = 'info', children }: { tone?: keyof typeof tones; children: ReactNode }) {
  const [icon, color] = tones[tone]
  return (
    <p role={tone === 'error' ? 'alert' : undefined} className={`flex gap-2 text-sm leading-snug ${color}`}>
      <Icon name={icon} className="mt-px size-[18px]" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

export function ProgressBar({ value, label }: { value: number | null; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value == null ? undefined : Math.round(value * 100)}
      className="h-1.5 overflow-hidden rounded-full bg-line"
    >
      {value == null ? (
        <div className="indeterminate h-full w-2/5 animate-[slide_1.4s_ease-in-out_infinite] rounded-full bg-accent" />
      ) : (
        <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${value * 100}%` }} />
      )}
    </div>
  )
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="card appear flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span className="grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">
        <Icon name={icon} className="size-7" />
      </span>
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </div>
  )
}

export function Confirm({
  title,
  children,
  action,
  onConfirm,
  onClose,
}: {
  title: string
  children: ReactNode
  action: string
  onConfirm: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      className="glass appear m-auto w-[min(26rem,calc(100vw-2rem))] rounded-[28px] p-6 text-ink"
    >
      <h2 id={id} className="text-xl font-semibold">
        {title}
      </h2>
      <div className="mt-2">{children}</div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>Volver</Button>
        <Button variant="danger" onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </dialog>
  )
}

type Notify = (text: string, error?: boolean) => void
const ToastContext = createContext<Notify>(() => {})
export const useToast = () => useContext(ToastContext)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ id: number; text: string; error: boolean } | null>(null)
  const notify = useCallback<Notify>((text, error = false) => setToast({ id: Date.now(), text, error }), [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.error ? 7000 : 3500)
    return () => clearTimeout(timer)
  }, [toast])
  return (
    <ToastContext value={notify}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-50 flex justify-center md:bottom-8">
        {toast && (
          <div key={toast.id} className="glass appear flex items-center gap-2 rounded-full px-5 py-3 font-medium">
            <span className={toast.error ? 'text-danger' : 'text-ok'}>
              <Icon name={toast.error ? 'alert' : 'check'} />
            </span>
            {toast.text}
          </div>
        )}
      </div>
    </ToastContext>
  )
}

/** Ejecuta una acción mostrando el error, si lo hay, en un aviso. */
export function useAction() {
  const notify = useToast()
  return useCallback(
    async (action: () => Promise<unknown>, success?: string) => {
      try {
        await action()
        if (success) notify(success)
        return true
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Algo ha fallado.', true)
        return false
      }
    },
    [notify],
  )
}
