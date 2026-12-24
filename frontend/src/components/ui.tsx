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
  primary: 'bg-accent text-on-accent hover:brightness-105',
  secondary: 'bg-fill text-ink hover:bg-line',
  danger: 'bg-fill text-danger hover:bg-line',
}

export const buttonClass = (variant: Variant = 'secondary', extra = '') =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 font-semibold whitespace-nowrap transition duration-150 active:opacity-70 disabled:opacity-50 ${variants[variant]} ${extra}`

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
      className="grid size-11 shrink-0 place-items-center rounded-full text-muted transition duration-150 hover:bg-fill hover:text-ink active:opacity-70 disabled:opacity-45"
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
  size?: string
}

interface ChoiceProps<T> {
  legend: string
  options: Choice<T>[]
  value: T
  onChange: (value: T) => void
}

// El botón de radio real ocupa toda la opción: teclado y lectores de pantalla funcionan sin más.
const radio = 'absolute inset-0 size-full cursor-pointer appearance-none rounded-[inherit] outline-none'
const focus = 'has-focus-visible:outline-2 has-focus-visible:outline-ink'

/** Pocas opciones cortas, en una línea. */
export function Segmented<T extends string | number>({ legend, options, value, onChange }: ChoiceProps<T>) {
  const name = useId()
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{legend}</legend>
      <div className="flex rounded-full bg-fill p-[3px]">
        {options.map((option) => (
          <label
            key={option.value}
            className={`relative flex min-h-11 min-w-11 flex-auto items-center justify-center rounded-full px-3 font-medium whitespace-nowrap text-muted transition duration-200 has-checked:bg-raised has-checked:font-semibold has-checked:text-ink has-checked:shadow-[0_1px_4px_rgb(0_0_0/0.18)] ${focus}`}
          >
            <input type="radio" name={name} className={radio} checked={option.value === value} onChange={() => onChange(option.value)} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** Opciones que conviene comparar: una por fila, con el tamaño alineado a la derecha. */
export function OptionList<T extends string | number>({ legend, options, value, onChange }: ChoiceProps<T>) {
  const name = useId()
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className={`group relative flex min-h-12 items-center gap-3 rounded-xl px-2.5 transition duration-150 hover:bg-fill has-checked:bg-fill ${focus}`}>
          <input type="radio" name={name} className={radio} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span className="grid size-[22px] shrink-0 place-items-center rounded-full border-[1.5px] border-control text-transparent group-has-checked:border-accent group-has-checked:bg-accent group-has-checked:text-on-accent">
            <Icon name="check" className="size-4" />
          </span>
          <span className="font-medium group-has-checked:font-semibold">{option.label}</span>
          {option.detail && <span className="text-sm text-muted">{option.detail}</span>}
          {option.size && <span className="ml-auto text-[15px] text-muted tabular-nums group-has-checked:text-ink">{option.size}</span>}
        </label>
      ))}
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
      className="glass arrive fixed m-auto w-[min(26rem,calc(100vw-2rem))] rounded-[30px] p-6 text-ink"
    >
      <h2 id={id} className="title text-2xl">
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
          <div key={toast.id} className="glass arrive flex items-center gap-2.5 rounded-full py-2.5 pr-5 pl-3 font-medium">
            <span className={`grid size-7 shrink-0 place-items-center rounded-full ${toast.error ? 'text-danger' : 'bg-accent text-on-accent'}`}>
              <Icon name={toast.error ? 'alert' : 'check'} className="size-[18px]" />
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
