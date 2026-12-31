import { useEffect, useMemo, useRef, useState } from 'react'
import { Cassette } from '../components/Cassette'
import { Icon } from '../components/icons'
import { collect, JobItem } from '../components/JobGroup'
import { PlaylistPicker, selectable } from '../components/PlaylistPicker'
import { Button, IconButton, Note, OptionGrid, Segmented, Spinner, useAction, type Choice } from '../components/ui'
import { api, type AudioFormat, type Container, type Options, type Playlist, type Video } from '../lib/api'
import { bytes, language } from '../lib/format'
import { useJobs } from '../lib/jobs'
import { navigate } from '../lib/router'
import { DemoExamples } from '../lib/server'

type Entry = { url: string; state: 'loading' } | { url: string; state: 'ready'; video: Video } | { url: string; state: 'playlist'; playlist: Playlist } | { url: string; state: 'error'; message: string }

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
  const [picked, setPicked] = useState<Record<string, Set<number>>>({})
  const input = useRef<HTMLTextAreaElement>(null)
  const pending = useRef(new Map<string, AbortController>())
  const run = useAction()
  const { jobs, keep } = useJobs()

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
          api<Video | Playlist>('/inspect', 'POST', { url }, controller.signal).then(
            (found) => {
              if (found.type === 'video') return update({ url, state: 'ready', video: found })
              setPicked((old) => ({ ...old, [found.id]: new Set(selectable(found).map((v) => v.position)) }))
              update({ url, state: 'playlist', playlist: found })
            },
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
    // El campo se ensancha al aparecer la vista previa: hay que volver a medir.
  }, [text, entries.length])

  const videos = useMemo(() => {
    const unique = new Map<string, Video>()
    for (const entry of entries) if (entry.state === 'ready') unique.set(entry.video.id, entry.video)
    return [...unique.values()]
  }, [entries])
  const playlists = useMemo(() => {
    const unique = new Map<string, Playlist>()
    for (const entry of entries) if (entry.state === 'playlist') unique.set(entry.playlist.id, entry.playlist)
    return [...unique.values()]
  }, [entries])
  const total = videos.length + playlists.reduce((sum, p) => sum + (picked[p.id]?.size ?? 0), 0)
  const loading = entries.some((e) => e.state === 'loading')

  const change = (next: Partial<Options>) => {
    const merged = { ...options, ...next }
    setOptions(merged)
    localStorage.setItem('format', JSON.stringify({ ...merged, subtitles: undefined }))
  }

  async function download() {
    setSending(true)
    const ok = await run(
      () =>
        api('/downloads', 'POST', {
          urls: videos.map((v) => v.url),
          playlists: playlists
            .map((p) => ({ url: p.url, videos: p.videos.filter((v) => picked[p.id]?.has(v.position)).map(({ id, position }) => ({ id, position })) }))
            .filter((p) => p.videos.length),
          options,
        }),
      total > 1 ? `${total} vídeos añadidos a la cola` : 'Añadido a la cola',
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
  const recent = collect(jobs ?? []).slice(0, 3)
  const started = entries.length > 0

  async function paste() {
    try {
      const clip = await navigator.clipboard.readText()
      if (clip) setText((old) => (old ? `${old}\n${clip}` : clip))
    } catch {
      input.current?.focus()
    }
  }

  return (
    <div className="mx-auto max-w-6xl pt-8 md:pt-12">
      <div className="grid items-start gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:grid-rows-[auto_1fr]">
        <div>
          <h1 className={`wide ${started ? 'text-3xl' : 'text-[2.6rem] sm:text-6xl lg:mt-6'}`}>Pega el enlace y quédate el vídeo</h1>
          <div className={`flex items-start gap-1 rounded-lg border-2 border-ink bg-sheet p-1.5 pl-4 focus-within:outline-2 focus-within:outline-ink ${started ? 'mt-5' : 'mt-8'}`}>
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
              placeholder="Enlace de YouTube"
              className="min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2 text-lg leading-7 outline-none placeholder:text-muted"
            />
            {text ? (
              <IconButton icon="close" label="Borrar enlaces" onClick={() => setText('')} />
            ) : (
              // El navegador solo deja leer el portapapeles en HTTPS o en local.
              'clipboard' in navigator && (
                <Button variant="primary" onClick={paste}>
                  Pegar
                </Button>
              )
            )}
          </div>
          {!started && <p className="mt-3 text-muted">Sirven vídeos, Shorts y playlists. Puedes pegar varios enlaces a la vez. Cada descarga espera {Math.round(keep / 60)} min a que la guardes y luego se borra.</p>}
          {DemoExamples && !started && <DemoExamples onPick={setText} />}
        </div>

        <section aria-label="Vista previa" aria-busy={loading} className={`lg:col-start-2 lg:row-span-2 lg:row-start-1 ${entries.length > 1 ? 'grid grid-cols-2 gap-3 sm:gap-4' : ''} ${started ? '' : 'max-lg:hidden'}`}>
          {!started && <Cassette title="Cinta sin grabar" kind="blank" large />}
          {entries.map((entry) =>
            entry.state === 'playlist' ? (
              <div key={entry.url} className="col-span-full min-w-0">
                <PlaylistPicker
                  playlist={entry.playlist}
                  chosen={picked[entry.playlist.id]}
                  onChange={(next) => setPicked((old) => ({ ...old, [entry.playlist.id]: next }))}
                  onRemove={entries.length > 1 ? () => drop(entry.url) : undefined}
                />
              </div>
            ) : (
              <Preview
                key={entry.url}
                entry={entry}
                options={options}
                large={entries.length === 1}
                onRemove={entries.length > 1 ? () => drop(entry.url) : undefined}
                onPlaylist={(playlist) => setText(splitUrls(text).map((u) => (u === entry.url ? playlist : u)).join('\n'))}
              />
            ),
          )}
        </section>

        {videos.length + playlists.length > 0 && (
          <section aria-label="Formato" className="space-y-4 rounded-xl bg-sheet p-4 sm:p-5">
            <FormatPicker videos={videos} mixed={playlists.length > 0} options={options} onChange={change} />
            <Button variant="primary" className="min-h-14 w-full text-lg" busy={sending} disabled={loading || !total || !available(videos, options)} onClick={download}>
              {total > 1 ? `Descargar ${total} vídeos` : total || !playlists.length ? 'Descargar' : 'Elige algún vídeo'}
              {!playlists.length && <Total videos={videos} options={options} />}
            </Button>
          </section>
        )}
      </div>

      {recent.length > 0 && !started && (
        <section aria-labelledby="recientes" className="mt-14">
          <div className="mb-3 flex items-center justify-between gap-4">
            <h2 id="recientes" className="heading text-2xl">
              Últimas descargas
            </h2>
            <button type="button" onClick={() => navigate('/cola')} className="min-h-11 shrink-0 px-1 font-bold whitespace-nowrap underline decoration-2 underline-offset-4">
              Ver todas
            </button>
          </div>
          <ul className="space-y-1.5">
            {recent.map((item) => (
              <JobItem key={item.id} item={item} />
            ))}
          </ul>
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
  return <span className="font-medium">({bytes(sizes.reduce((a, b) => a + b, 0))})</span>
}

function Preview({ entry, options, large, onRemove, onPlaylist }: { entry: Exclude<Entry, { state: 'playlist' }>; options: Options; large: boolean; onRemove?: () => void; onPlaylist: (url: string) => void }) {
  if (entry.state === 'error')
    return (
      <div className="flex items-start gap-2 self-start rounded-xl bg-sheet p-4 max-sm:col-span-2">
        <div className="min-w-0 flex-1 space-y-2">
          <Note tone="error">{entry.message}</Note>
          <p className="truncate text-sm text-muted">{entry.url}</p>
        </div>
        {onRemove && <IconButton icon="close" label="Quitar enlace" onClick={onRemove} />}
      </div>
    )
  if (entry.state === 'loading')
    return (
      <Cassette title="Leyendo el enlace…" kind="blank" spinning large={large}>
        <span className="grid size-full place-items-center text-muted">
          <Spinner className="size-8" />
        </span>
      </Cassette>
    )

  const { video } = entry
  const row = options.kind === 'video' ? resolve(video, options) : undefined
  return (
    <div className="insert min-w-0">
      <Cassette id={video.id} title={video.title} channel={video.channel} seconds={video.duration} kind={options.kind} large={large} />
      {onRemove && (
        <div className="mt-1 flex min-h-11 items-center justify-between gap-2">
          <p className="narrow text-[15px] text-muted">{row && `${row.quality}p${row.size ? `, ${bytes(row.size)}` : ''}`}</p>
          <IconButton icon="close" label={`Quitar «${video.title}»`} onClick={onRemove} />
        </div>
      )}
      {video.playlist_url && (
        <Button className="mt-2 w-full whitespace-normal" onClick={() => onPlaylist(video.playlist_url!)}>
          <Icon name="queue" />
          Ver la playlist entera
        </Button>
      )}
    </div>
  )
}

// En una playlist no se consulta cada vídeo, así que se ofrecen las calidades habituales.
const COMMON = [2160, 1440, 1080, 720, 480]

/** `mixed`: hay alguna playlist, cuyos formatos no se conocen de antemano. */
function FormatPicker({ videos, mixed, options, onChange }: { videos: Video[]; mixed: boolean; options: Options; onChange: (next: Partial<Options>) => void }) {
  const single = videos.length === 1 && !mixed ? videos[0] : null
  const all = [...new Set(videos.flatMap((v) => v.video[options.container].map((r) => r.quality)))].sort((a, b) => b - a)
  const top = all[0]
  const visible = all.filter((q, index) => q >= 480 || index === 0 || top <= 480)
  // La primera opción siempre es «la mejor que haya», sea cual sea.
  const wanted = options.quality === 'max' || options.quality >= top ? 'max' : (visible.find((q) => q <= (options.quality as number)) ?? visible.at(-1))
  const detail = (next: Partial<Options>) => {
    const size = single && sizeOf(single, { ...options, ...next })
    return typeof size === 'number' ? bytes(size) : undefined
  }
  const common: Choice<string>[] = [{ value: 'max', label: 'Máxima' }, ...COMMON.map((q) => ({ value: String(q), label: `${q}p` }))]
  const qualities: Choice<string>[] = mixed ? common : visible.map((q, index) => {
    const row = single?.video[options.container].find((r) => r.quality === q)
    return {
      value: index ? String(q) : 'max',
      label: `${q}p`,
      detail: row?.fps && row.fps > 30 ? `${row.fps} fps` : undefined,
      size: detail({ quality: index ? q : 'max' }),
    }
  })
  const audio: Choice<AudioFormat>[] = (
    [
      ['mp3', 'MP3', 'Universal'],
      ['m4a', 'M4A', 'Original'],
      ['opus', 'Opus', 'Original'],
      ['flac', 'FLAC', undefined],
      ['wav', 'WAV', undefined],
    ] as const
  ).map(([value, label, note]) => ({ value, label, detail: note, size: detail({ audio_format: value }) }))
  const modern = !mixed && options.kind === 'video' && options.container === 'mp4' && videos.map((v) => resolve(v, options)?.codec).find((c) => c && c !== 'h264')

  return (
    <>
      <Segmented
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
          <OptionGrid legend="Calidad" value={String(mixed ? options.quality : wanted)} onChange={(q) => onChange({ quality: q === 'max' ? 'max' : Number(q) })} options={qualities} />
        ) : (
          <Note tone="warn">Este vídeo no está disponible en {options.container.toUpperCase()}. Elige otro tipo de archivo en «Más opciones».</Note>
        ))}
      {options.kind === 'video' && qualities.length > 0 && !available(videos, options) && (
        <Note tone="warn">Alguno de los vídeos no está disponible en {options.container.toUpperCase()}. Elige otro tipo de archivo en «Más opciones».</Note>
      )}
      {modern && <Note>En esta calidad YouTube usa {codecs[modern] ?? modern}. Se guarda sin recodificar, pero algún dispositivo antiguo puede no reproducirlo.</Note>}

      {mixed && options.kind === 'video' && (
        <Note>
          Si un vídeo no llega a esa calidad, se descarga en la mejor que tenga.
          {options.container === 'mp4' && (options.quality === 'max' || options.quality > 1080) && ' Por encima de 1080p YouTube usa AV1 o VP9, que algún dispositivo antiguo puede no reproducir.'}
        </Note>
      )}

      {options.kind === 'audio' &&
        (available(videos, options) ? (
          <OptionGrid legend="Formato" value={options.audio_format} onChange={(audio_format) => onChange({ audio_format })} options={audio} />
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
          <summary className="flex min-h-11 list-none items-center justify-between rounded-md font-bold [&::-webkit-details-marker]:hidden">
            Más opciones
            <Icon name="chevron" className="size-5 text-muted transition-transform duration-200 group-open:rotate-180" />
          </summary>
          <div className="space-y-5 pt-2">
            {options.kind === 'video' && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-muted">Tipo de archivo</p>
                <Segmented<Container>
                  legend="Tipo de archivo"
                  value={options.container}
                  onChange={(container) => onChange({ container })}
                  options={[
                    { value: 'mp4', label: 'MP4' },
                    { value: 'mkv', label: 'MKV' },
                    { value: 'webm', label: 'WebM' },
                  ]}
                />
                {options.container === 'webm' && <Note>WebM no admite miniatura incrustada: se guarda en un archivo aparte.</Note>}
              </div>
            )}
            {options.kind === 'audio' && options.audio_format === 'mp3' && (
              <Segmented
                legend="Calidad del MP3"
                value={options.bitrate}
                onChange={(bitrate) => onChange({ bitrate })}
                options={([128, 192, 320] as const).map((value) => ({ value, label: `${value} kbps` }))}
              />
            )}
            <SubtitlePicker videos={videos} mixed={mixed} options={options} onChange={onChange} />
          </div>
        </details>
      )}
    </>
  )
}

const COMMON_LANGS = ['es', 'en', 'ca', 'eu', 'gl', 'fr', 'de', 'it', 'pt', 'ja']

function SubtitlePicker({ videos, mixed, options, onChange }: { videos: Video[]; mixed: boolean; options: Options; onChange: (next: Partial<Options>) => void }) {
  const tracks = new Map<string, Video['subtitles'][number]>()
  if (mixed) for (const code of COMMON_LANGS) tracks.set(code, { code, name: language(code), auto: false })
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
                  className="flex min-h-11 items-center gap-1.5 rounded-md bg-fill px-4 font-bold"
                >
                  {tracks.get(code)?.name ?? code}
                  <Icon name="close" className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          {mixed && <Note>Se añaden en los vídeos que los tengan, aunque sean automáticos.</Note>}
          {options.kind === 'video' ? (
            <Segmented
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
