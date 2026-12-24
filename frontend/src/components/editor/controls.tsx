import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { clamp, parseTime, timecode } from '../../lib/editor'
import { IconButton } from '../ui'

/** Control deslizante con su valor escrito al lado. */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  show,
  onChange,
  onDone,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  show: (value: number) => string
  onChange: (value: number) => void
  onDone?: () => void
}) {
  return (
    <label className="block">
      <span className="flex justify-between gap-3 font-bold">
        {label}
        <span className="narrow font-normal text-muted tabular-nums">{show(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={show(value)}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerUp={onDone}
        onBlur={onDone}
        className="h-11 w-full accent-rec"
      />
    </label>
  )
}

/** Un instante que se puede escribir. */
export function TimeField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const apply = () => {
    const time = draft === null ? null : parseTime(draft)
    setDraft(null)
    if (time !== null) onChange(clamp(time, min, max))
  }
  return (
    <label className="block min-w-0 flex-1">
      <span className="font-bold">{label}</span>
      <input
        value={draft ?? timecode(value)}
        inputMode="decimal"
        autoComplete="off"
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={apply}
        onKeyDown={(event) => {
          if (event.key === 'Enter') apply()
          if (event.key === 'Escape') setDraft(null)
        }}
        className="field mt-1 w-full tabular-nums"
      />
    </label>
  )
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className="insert fixed m-auto max-h-[calc(100dvh-1.5rem)] w-[min(34rem,calc(100vw-1.5rem))] rounded-xl bg-sheet p-0 text-ink"
    >
      <div className="p-5 sm:p-6">
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 id={id} className="heading pt-1.5 text-2xl">
            {title}
          </h2>
          <IconButton icon="close" label="Cerrar" onClick={onClose} />
        </div>
        {children}
      </div>
    </dialog>
  )
}
