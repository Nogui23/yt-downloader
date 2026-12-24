import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { JobCard } from '../components/JobCard'
import { Button, Choices, IconButton, Note, Spinner, useAction, type Choice } from '../components/ui'
import { api, type AudioFormat, type Container, type Options, type Video } from '../lib/api'
import { bytes, duration, language } from '../lib/format'
import { useJobs } from '../lib/jobs'
import { navigate } from '../lib/router'

type Entry = { url: string; state: 'loading' } | { url: string; state: 'ready'; video: Video } | { url: string; state: 'error'; message: string }

const DEFAULTS: Options = { kind: 'video', container: 'mp4', quality: 1080, audio_format: 'mp3', bitrate: 192, subtitles: null }

function savedOptions(): Options {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('format') ?? '{}'), subtitles: null }
  } catch {
    return DEFAULTS
  }
}

const splitUrls = (text: string) => [...new Set(text.split(/[\s,]+/).filter((part) => /[./]/.test(part)))].slice(0, 100)

/** Calidad que se descargará de verdad: la elegida o, si no existe, la inmediatamente inferior. */
function resolve(video: Video, options: Options) {
  const rows = video.video[options.container]
  if (options.quality === 'max') return rows[0]
  return rows.find((row) => row.quality <= (options.quality as number)) ?? rows.at(-1)
}

function sizeOf(video: Video, options: Options): number | null | undefined {
  if (options.kind === 'thumbnail') return undefined
  if (options.kind === 'audio') return video.audio[options.audio_format === 'mp3' ? `mp3-${options.bitrate}` : options.audio_format]
  return resolve(video, options)?.size
}

const codecs: Record<string, string> = { h264: 'H.264', av1: 'AV1', vp9: 'VP9', h265: 'H.265' }

export function Download() {
  const [text, setText] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [options, setOptions] = useState(savedOptions)
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef(new Map<string, AbortController>())
  const run = useAction()
  const { jobs } = useJobs()

  // Consulta cada enlace en cuanto se deja de escribir y descarta los que se han borrado.
  useEffect(() => {
    const urls = splitUrls(text)
    const timer = setTimeout(
      () => {
        for (const [url, controller] of pending.current)
          if (!urls.includes(url)) {
            controller.abort()
            pending.current.delete(url)
          }
        setEntries((old) => urls.map((url) => old.find((e) => e.url === url) ?? { url, state: 'loading' }))
        for (const url of urls) {
          if (pending.current.has(url)) continue
          const controller = new AbortController()
          pending.current.set(url, controller)
          const update = (next: Entry) => {
            if (!controller.signal.aborted) setEntries((old) => old.map((e) => (e.url === url ? next : e)))
          }
          api<Video>('/inspect', 'POST', { url }, controller.signal).then(
            (video) => update({ url, state: 'ready', video }),
            (error: Error) => update({ url, state: 'error', message: error.message }),
          )
        }
      },
      urls.length ? 350 : 0,
    )
    return () => clearTimeout(timer)
  }, [text])

  useEffect(() => {
    const requests = pending.current
    return () => requests.forEach((controller) => controller.abort())
  }, [])

  useEffect(() => {
    const field = input.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = `${Math.min(field.scrollHeight, 160)}px`
  }, [text])

  const videos = useMemo(() => {
    const unique = new Map<string, Video>()
    for (const entry of entries) if (entry.state === 'ready') unique.set(entry.video.id, entry.video)
    return [...unique.values()]
  }, [entries])
  const loading = entries.some((e) => e.state === 'loading')

  const change = (next: Partial<Options>) => {
    const merged = { ...options, ...next }
    setOptions(merged)
    localStorage.setItem('format', JSON.stringify({ ...merged, subtitles: undefined }))
  }

  async function download() {
    setSending(true)
    const ok = await run(
      () => api('/downloads', 'POST', { urls: videos.map((v) => v.url), options }),
      videos.length > 1 ? `${videos.length} vídeos añadidos a la cola` : 'Añadido a la cola',
    )
    setSending(false)
    if (ok) {
      // Se conservan los enlaces que han fallado para poder corregirlos.
      setText(entries.flatMap((e) => (e.state === 'error' ? [e.url] : [])).join('\n'))
      setOptions((old) => ({ ...old, subtitles: null }))
      input.current?.focus()
    }
  }

  const drop = (url: string) => setText(splitUrls(text).filter((u) => u !== url).join('\n'))
  const recent = (jobs ?? []).slice(0, 3)

  return (
    <div className={`mx-auto max-w-2xl space-y-5 transition-[padding] ${entries.length || recent.length ? '' : 'md:pt-[14vh]'}`}>
      <header className="pt-4 text-center">
        <h1 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">Pega un enlace y descárgalo</h1>
        <p className="mt-2 text-muted">Vídeos y Shorts de YouTube. Puedes pegar varios a la vez.</p>
      </header>

      <div className="card flex items-start gap-2 rounded-[26px] p-2 pl-4 focus-within:ring-3 focus-within:ring-accent/60">
        <Icon name="link" className="mt-3 text-muted" />
        <textarea
          ref={input}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={1}
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          inputMode="url"
          aria-label="Enlaces de YouTube"
          placeholder="https://www.youtube.com/watch?v=…"
          className="min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2.5 leading-6 outline-none placeholder:text-muted"
        />
        {text && <IconButton icon="close" label="Borrar enlaces" onClick={() => setText('')} />}
      </div>

      {entries.length > 0 && (
        <section aria-label="Vista previa" aria-busy={loading} className="space-y-3">
          {entries.map((entry) => (
            <Preview key={entry.url} entry={entry} options={options} onRemove={entries.length > 1 ? () => drop(entry.url) : undefined} />
          ))}
        </section>
      )}

      {videos.length > 0 && (
        <section aria-label="Formato" className="card appear space-y-5 p-4 sm:p-5">
          <FormatPicker videos={videos} options={options} onChange={change} />
          <Button variant="primary" className="w-full text-lg" busy={sending} disabled={loading || !available(videos, options)} onClick={download}>
            {!sending && <Icon name="download" />}
            {videos.length > 1 ? `Descargar ${videos.length} vídeos` : 'Descargar'}
            <Total videos={videos} options={options} />
          </Button>
        </section>
      )}

      {recent.length > 0 && (
        <section aria-labelledby="recientes" className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h2 id="recientes" className="text-lg font-semibold">
              Últimas descargas
            </h2>
            <button type="button" onClick={() => navigate('/cola')} className="min-h-11 px-2 font-semibold text-accent">
              Ver la cola
            </button>
          </div>
          {recent.map((job) => (
            <JobCard key={job.id} job={job} />
          ))}
        </section>
      )}
    </div>
  )
}

function available(videos: Video[], options: Options) {
  if (options.kind === 'thumbnail') return true
  if (options.kind === 'audio') return videos.every((v) => Object.keys(v.audio).length)
  return videos.every((v) => v.video[options.container].length)
}

function Total({ videos, options }: { videos: Video[]; options: Options }) {
  const sizes = videos.map((v) => sizeOf(v, options))
  if (!sizes.every((s) => typeof s === 'number')) return null
  return <span className="font-normal">· {bytes(sizes.reduce((a, b) => a + b, 0))}</span>
}

function Preview({ entry, options, onRemove }: { entry: Entry; options: Options; onRemove?: () => void }) {
  if (entry.state === 'error')
    return (
      <div className="card appear flex items-center gap-2 p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="truncate text-sm text-muted">{entry.url}</p>
          <Note tone="error">{entry.message}</Note>
        </div>
        {onRemove && <IconButton icon="close" label="Quitar enlace" onClick={onRemove} />}
      </div>
    )
  if (entry.state === 'loading')
    return (
      <div className="card appear flex items-center gap-4 p-3 sm:p-4">
        <div className="grid aspect-video w-28 shrink-0 place-items-center rounded-xl bg-line text-muted sm:w-44">
          <Spinner className="size-6" />
        </div>
        <div className="min-w-0">
          <p className="font-medium">Consultando YouTube…</p>
          <p className="truncate text-sm text-muted">{entry.url}</p>
        </div>
      </div>
    )

  const { video } = entry
  const row = options.kind === 'video' ? resolve(video, options) : undefined
  const size = sizeOf(video, options)
  const facts = [
    row && `${row.quality}p${row.fps && row.fps > 30 ? ` a ${row.fps} fps` : ''}`,
    row && (codecs[row.codec] ?? row.codec),
    typeof size === 'number' && `unos ${bytes(size)}`,
    video.chapters > 0 && `${video.chapters} capítulos`,
  ].filter(Boolean)
  return (
    <article className="card appear flex gap-3 p-3 sm:gap-4 sm:p-4">
      <div className="relative aspect-video w-28 shrink-0 self-start overflow-hidden rounded-xl bg-line sm:w-44">
        <img src={video.thumbnail} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
        {video.duration != null && (
          <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/80 px-1.5 text-xs font-medium text-white tabular-nums">{duration(video.duration)}</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="line-clamp-2 leading-snug font-semibold wrap-anywhere sm:text-lg">{video.title}</h2>
        <p className="mt-0.5 truncate text-sm text-muted">{video.channel}</p>
        <p className="mt-1.5 text-sm text-muted">{facts.join(' · ')}</p>
      </div>
      {onRemove && <IconButton icon="close" label="Quitar vídeo" onClick={onRemove} />}
    </article>
  )
}

function FormatPicker({ videos, options, onChange }: { videos: Video[]; options: Options; onChange: (next: Partial<Options>) => void }) {
  const single = videos.length === 1 ? videos[0] : null
  const all = [...new Set(videos.flatMap((v) => v.video[options.container].map((r) => r.quality)))].sort((a, b) => b - a)
  const top = all[0]
  const visible = all.filter((q, index) => q >= 480 || index === 0 || top <= 480)
  // La primera opción siempre es «la mejor que haya», sea cual sea.
  const wanted = options.quality === 'max' || options.quality >= top ? 'max' : (visible.find((q) => q <= (options.quality as number)) ?? visible.at(-1))
  const detail = (next: Partial<Options>) => {
    const size = single && sizeOf(single, { ...options, ...next })
    return typeof size === 'number' ? bytes(size) : undefined
  }
  const qualities: Choice<string>[] = visible.map((q, index) => ({
    value: index ? String(q) : 'max',
    label: index ? `${q}p` : `Máxima (${q}p)`,
    detail: detail({ quality: index ? q : 'max' }),
  }))
  const audio: Choice<AudioFormat>[] = (['mp3', 'm4a', 'opus', 'flac', 'wav'] as const).map((value) => ({
    value,
    label: value === 'opus' ? 'Opus' : value.toUpperCase(),
    detail: detail({ audio_format: value }),
  }))
  const modern = options.kind === 'video' && options.container === 'mp4' && videos.map((v) => resolve(v, options)?.codec).find((c) => c && c !== 'h264')

  return (
    <>
      <Choices
        segmented
        legend="Qué descargar"
        value={options.kind}
        onChange={(kind) => onChange({ kind })}
        options={[
          { value: 'video', label: 'Vídeo' },
          { value: 'audio', label: 'Audio' },
          { value: 'thumbnail', label: 'Miniatura' },
        ]}
      />

      {options.kind === 'video' &&
        (qualities.length ? (
          <Choices legend="Calidad" value={String(wanted)} onChange={(q) => onChange({ quality: q === 'max' ? 'max' : Number(q) })} options={qualities} />
        ) : (
          <Note tone="warn">Este vídeo no está disponible en {options.container.toUpperCase()}. Elige otro contenedor en «Más opciones».</Note>
        ))}
      {options.kind === 'video' && qualities.length > 0 && !available(videos, options) && (
        <Note tone="warn">Alguno de los vídeos no está disponible en {options.container.toUpperCase()}. Elige otro contenedor en «Más opciones».</Note>
      )}
      {modern && <Note>En esta calidad YouTube usa {codecs[modern] ?? modern}. Se guarda sin recodificar, pero algún dispositivo antiguo puede no reproducirlo.</Note>}

      {options.kind === 'audio' &&
        (available(videos, options) ? (
          <Choices legend="Formato" value={options.audio_format} onChange={(audio_format) => onChange({ audio_format })} options={audio} />
        ) : (
          <Note tone="warn">Alguno de los vídeos no tiene audio.</Note>
        ))}
      {options.kind === 'audio' && (options.audio_format === 'flac' || options.audio_format === 'wav') && (
        <Note tone="warn">
          {options.audio_format.toUpperCase()} ocupa mucho más y no mejora la calidad: el audio de YouTube ya viene comprimido. Para conservarlo tal cual, elige Opus o M4A.
        </Note>
      )}
      {options.kind === 'thumbnail' && <Note>Se guarda solo la imagen, en JPG y con la mejor resolución disponible.</Note>}

      {options.kind !== 'thumbnail' && (
        <details className="group">
          <summary className="flex min-h-11 list-none items-center gap-1 font-semibold text-accent [&::-webkit-details-marker]:hidden">
            <Icon name="chevron" className="size-5 transition-transform group-open:rotate-180" />
            Más opciones
          </summary>
          <div className="space-y-5 pt-2">
            {options.kind === 'video' && (
              <div className="space-y-2">
                <Choices<Container>
                  legend="Contenedor"
                  value={options.container}
                  onChange={(container) => onChange({ container })}
                  options={[
                    { value: 'mp4', label: 'MP4', detail: 'el más compatible' },
                    { value: 'mkv', label: 'MKV' },
                    { value: 'webm', label: 'WebM' },
                  ]}
                />
                {options.container === 'webm' && <Note>WebM no admite miniatura incrustada: se guarda en un archivo aparte.</Note>}
              </div>
            )}
            {options.kind === 'audio' && options.audio_format === 'mp3' && (
              <Choices
                legend="Calidad del MP3"
                value={options.bitrate}
                onChange={(bitrate) => onChange({ bitrate })}
                options={([128, 192, 320] as const).map((value) => ({ value, label: `${value} kbps`, detail: detail({ bitrate: value }) }))}
              />
            )}
            <SubtitlePicker videos={videos} options={options} onChange={onChange} />
          </div>
        </details>
      )}
    </>
  )
}

function SubtitlePicker({ videos, options, onChange }: { videos: Video[]; options: Options; onChange: (next: Partial<Options>) => void }) {
  const tracks = new Map<string, Video['subtitles'][number]>()
  for (const track of videos.flatMap((v) => v.subtitles)) {
    const known = tracks.get(track.code)
    if (!known || (known.auto && !track.auto)) tracks.set(track.code, { ...track, name: language(track.code, track.name) })
  }
  if (!tracks.size) return <Note>{videos.length > 1 ? 'Estos vídeos no tienen subtítulos.' : 'Este vídeo no tiene subtítulos.'}</Note>

  const langs = options.subtitles?.langs ?? []
  const mode = options.subtitles?.mode ?? 'embed'
  const setLangs = (next: string[]) => onChange({ subtitles: next.length ? { langs: next, mode } : null })
  const sorted = [...tracks.values()].sort((a, b) => Number(a.auto) - Number(b.auto) || a.name.localeCompare(b.name, 'es'))
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="mb-2 block text-sm font-medium text-muted">Subtítulos</span>
        <select value="" disabled={langs.length >= 10} onChange={(event) => setLangs([...langs, event.target.value])} className="field w-full">
          <option value="">{langs.length ? 'Añadir otro idioma…' : 'Sin subtítulos'}</option>
          {sorted
            .filter((t) => !langs.includes(t.code))
            .map((t) => (
              <option key={t.code} value={t.code}>
                {t.name}
                {t.auto ? ' (automáticos)' : ''}
              </option>
            ))}
        </select>
      </label>
      {langs.length > 0 && (
        <>
          <ul className="flex flex-wrap gap-2">
            {langs.map((code) => (
              <li key={code}>
                <button
                  type="button"
                  onClick={() => setLangs(langs.filter((l) => l !== code))}
                  aria-label={`Quitar ${tracks.get(code)?.name ?? code}`}
                  className="flex min-h-11 items-center gap-1.5 rounded-full bg-accent-soft px-4 font-medium text-accent"
                >
                  {tracks.get(code)?.name ?? code}
                  <Icon name="close" className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          {options.kind === 'video' ? (
            <Choices
              legend="Cómo guardarlos"
              value={mode}
              onChange={(value) => onChange({ subtitles: { langs, mode: value } })}
              options={[
                { value: 'embed', label: 'Dentro del vídeo' },
                { value: 'srt', label: 'Archivo .srt' },
              ]}
            />
          ) : (
            <Note>Con el audio, los subtítulos se guardan en un archivo .srt.</Note>
          )}
        </>
      )}
    </div>
  )
}
