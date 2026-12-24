import type { ExportInfo, Options } from './api'

const number = (value: number, digits: number) =>
  value.toLocaleString('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits })

export function bytes(value: number | null | undefined): string {
  if (value == null) return 'tamaño desconocido'
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${number(value, unit >= 3 || (unit === 2 && value < 10) ? 1 : 0)} ${units[unit]}`
}

export function duration(seconds: number | null | undefined): string {
  if (seconds == null) return ''
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function remaining(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`
}

export function describe(options: Options | ExportInfo): string {
  if ('export' in options) {
    const format = options.format.toUpperCase()
    if (options.export.kind === 'gif') return 'GIF del editor'
    if (options.export.kind === 'frame') return 'Fotograma en PNG'
    if (options.export.kind === 'audio') return `Audio del editor en ${format}`
    return `${format} del editor, ${options.mode === 'fast' ? 'corte rápido' : options.height ? `${options.height}p` : 'corte preciso'}`
  }
  if (options.kind === 'thumbnail') return 'Miniatura'
  if (options.kind === 'audio')
    return options.audio_format === 'mp3' ? `MP3 ${options.bitrate} kbps` : options.audio_format === 'opus' ? 'Opus' : options.audio_format.toUpperCase()
  return `${options.container.toUpperCase()}, ${options.quality === 'max' ? 'calidad máxima' : `${options.quality}p`}`
}

const names = new Intl.DisplayNames('es', { type: 'language', fallback: 'none' })

/** Nombre del idioma en español; si el código no es estándar, el que da YouTube. */
export function language(code: string, fallback = code): string {
  try {
    const name = names.of(code.replace(/-orig$/, '')) ?? fallback
    return name[0].toUpperCase() + name.slice(1) + (code.endsWith('-orig') ? ' (original)' : '')
  } catch {
    return fallback
  }
}
