import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Artwork, videoId } from '../components/Artwork'
import { Dialog } from '../components/editor/controls'
import { ExportDialog } from '../components/editor/ExportDialog'
import { ClipPanel, ImagePanel, ratioOf, shapeOf, TextPanel, type Shape } from '../components/editor/Panels'
import { Preview } from '../components/editor/Preview'
import { Timeline } from '../components/editor/Timeline'
import { Icon, type IconName } from '../components/icons'
import { Button, buttonClass, IconButton, Note, Segmented, Spinner, useAction, useToast } from '../components/ui'
import { api, ApiError, type Job } from '../lib/api'
import { layout, locate, newProject, splitAt, timecode, total, trim, useHistory, wholeClip, type Media, type Project } from '../lib/editor'
import { duration as clock, remaining } from '../lib/format'
import { useJobs } from '../lib/jobs'
import { Playback, usePlayback } from '../lib/playback'
import { follow } from '../lib/router'
import { fileUrl, request } from '../lib/server'

interface Opened {
  media: Media[]
  project: Project | null
  lost: boolean
}

export function Editor({ id }: { id: string }) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    api<Opened>(`/edit/${id}`, 'GET', undefined, abort.signal).then(setOpened, (reason: Error) => !abort.signal.aborted && setError(reason.message))
    return () => abort.abort()
  }, [id])

  if (error)
    return (
      <div className="mx-auto max-w-xl pt-[18vh]">
        <h1 className="wide text-4xl">No se puede editar</h1>
        <p className="mt-4 text-lg text-muted">{error}</p>
        <a href="/cola" onClick={follow} className={buttonClass('primary', 'mt-7')}>
          Ir a la cola
        </a>
      </div>
    )
  if (!opened)
    return (
      <p className="flex justify-center gap-3 pt-[30vh] text-muted">
        <Spinner className="size-5" /> Abriendo el editor…
      </p>
    )
  return <Desk id={id} opened={opened} />
}

type Saving = 'saved' | 'saving' | 'failed'

/** Guarda solo, poco después de cada cambio, y al salir. */
function useAutosave(id: string, project: Project): [Saving, string] {
  const [state, setState] = useState<Saving>('saved')
  const [error, setError] = useState('')
  const saved = useRef(project)
  const latest = useRef(project)
  latest.current = project
  useEffect(() => {
    if (project === saved.current) return
    setState('saving')
    let retry: ReturnType<typeof setTimeout> | undefined
    const save = () =>
      api(`/edit/${id}`, 'PUT', project).then(
        () => {
          saved.current = project
          if (latest.current === project) setState('saved')
        },
        (reason: ApiError) => {
          if (latest.current !== project) return
          setState('failed')
          setError(reason.message)
          // Sin conexión se insiste; lo demás no se arregla repitiendo.
          if (!reason.status) retry = setTimeout(save, 4000)
        },
      )
    const timer = setTimeout(save, 700)
    return () => {
      clearTimeout(timer)
      clearTimeout(retry)
    }
  }, [id, project])
  useEffect(() => {
    const flush = () => {
      if (latest.current === saved.current) return
      saved.current = latest.current
      void request(`/edit/${id}`, { method: 'PUT', keepalive: true, headers: { 'X-Requested-With': 'dyt', 'Content-Type': 'application/json' }, body: JSON.stringify(latest.current) }).catch(() => {})
    }
    addEventListener('pagehide', flush)
    return () => {
      removeEventListener('pagehide', flush)
      flush()
    }
  }, [id])
  return [state, error]
}

type Tab = 'clip' | 'image' | 'text'

function Desk({ id, opened }: { id: string; opened: Opened }) {
  const [media, setMedia] = useState(() => new Map(opened.media.map((m) => [m.id, m])))
  const { project, canUndo, canRedo, change: commit, undo, redo, settle } = useHistory(opened.project ?? newProject(media.get(id)!))
  const [playback] = useState(() => new Playback(project))
  const [saving, saveError] = useAutosave(id, project)
  const [selected, setSelected] = useState(project.clips[0].id)
  const [selectedText, setSelectedText] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('clip')
  const [shape, setShape] = useState<Shape>(() => shapeOf(project, media))
  const [dialog, setDialog] = useState<'export' | 'add' | 'keys' | null>(null)
  const [exported, setExported] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  const [lost, setLost] = useState(opened.lost)
  const { jobs } = useJobs()
  const notify = useToast()
  const playing = usePlayback(playback, (p) => p.playing)
  const isAudio = media.get(project.clips[0].media_id)?.kind === 'audio'
  const title = media.get(id)!.title

  // --- Reproducción ---
  const wantedTime = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    playback.update(project, wantedTime.current)
    wantedTime.current = undefined
  }, [playback, project])
  useEffect(() => () => playback.close(), [playback])
  const clip = project.clips.find((c) => c.id === selected) ?? locate(project, playback.time).clip
  const change = useCallback(
    (to: (project: Project) => Project | null, key?: string, time?: number) => {
      wantedTime.current = time
      commit(to, key)
    },
    [commit],
  )
  const seek = (time: number) => {
    playback.seek(time)
    setSelected(locate(project, playback.time).clip.id)
  }
  // Al parar, el trozo elegido es el que se está viendo.
  const wasPlaying = useRef(false)
  useEffect(() => {
    if (wasPlaying.current && !playing) setSelected(locate(project, playback.time).clip.id)
    wasPlaying.current = playing
  }, [playing, project, playback])

  // --- Versiones ligeras ---
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const run = useAction()
  const askProxy = useCallback((source: string) => {
    setBroken((all) => new Set(all).add(source))
    void run(() => api(`/media/${source}/proxy`, 'POST'))
  }, [run])
  const waiting = [...broken].filter((source) => !media.get(source)?.proxy)
  const proxyJob = jobs?.find((job) => job.kind === 'proxy' && 'media_id' in job.options && waiting.includes(job.options.media_id ?? ''))
  useEffect(() => {
    if (!waiting.length || proxyJob?.status === 'failed') return
    const check = () =>
      waiting.forEach((source) =>
        void api<Media>(`/media/${source}/describe`).then(
          (found) => found.proxy && setMedia((all) => new Map(all).set(source, found)),
          () => {},
        ),
      )
    const timer = setInterval(check, 2000)
    return () => clearInterval(timer)
  }, [waiting.join(), proxyJob?.status])
  const urls = useMemo(() => {
    const all: Record<string, string> = {}
    for (const [source, info] of media) if (info.proxy || !broken.has(source)) all[source] = fileUrl(`/media/${source}/${info.proxy ? 'proxy' : 'play'}`)
    return all
  }, [media, broken])

  // --- Mientras está abierto, nada caduca ---
  useEffect(() => {
    const hold = () => void api(`/edit/${id}/hold`, 'POST').catch((reason: ApiError) => reason.status === 404 && setGone(true))
    const timer = setInterval(hold, 45_000)
    return () => clearInterval(timer)
  }, [id])

  // --- Acciones ---
  const cutHere = (edge: 'start' | 'end') => {
    const { clip, offset } = locate(project, playback.time)
    const at = clip.start + (playback.time - offset) * clip.speed
    const next = trim(project, clip.id, edge, at, media.get(clip.media_id)?.duration ?? clip.end)
    change(() => next, undefined, edge === 'start' ? offset : Math.max(offset, playback.time - 0.03))
    setSelected(clip.id)
  }
  const split = () => {
    const next = splitAt(project, playback.time)
    if (!next) return notify('Aquí ya hay un corte. Mueve el cabezal a otro punto.', true)
    change(() => next, undefined, playback.time)
    setSelected(locate(next, playback.time).clip.id)
  }
  const remove = () => {
    if (project.clips.length < 2) return notify('Es el único trozo que queda.', true)
    const { offset } = layout(project.clips).find((p) => p.clip.id === clip.id)!
    const next = { ...project, clips: project.clips.filter((c) => c.id !== clip.id) }
    change(() => next, undefined, Math.min(offset, total(next) - 0.01))
    setSelected(locate(next, Math.min(offset, total(next) - 0.01)).clip.id)
  }
  const add = async (source: string) => {
    setDialog(null)
    await run(async () => {
      const found = media.get(source) ?? (await api<Media>(`/media/${source}/describe`))
      setMedia((all) => new Map(all).set(source, found))
      const fresh = wholeClip(found)
      change((p) => ({ ...p, clips: [...p.clips, fresh] }), undefined, total(project))
      setSelected(fresh.id)
      setTab('clip')
    })
  }
  const history = (step: () => void) => () => {
    wantedTime.current = undefined
    step()
  }
  const chooseText = (text: string) => {
    setSelectedText(text)
    setTab('text')
    const item = project.texts.find((t) => t.id === text)
    if (item && !playback.playing && (playback.time < item.start || playback.time >= item.end)) seek(Math.min(item.start + 0.01, total(project)))
  }
  const frame = 1 / (media.get(clip.media_id)?.fps || 25)

  // --- Teclado ---
  const keys = useRef((_event: KeyboardEvent) => {})
  keys.current = (event) => {
    const target = event.target as HTMLElement
    if (dialog || document.querySelector('dialog[open]') || target.closest('textarea, select, input:not([type=range], [type=radio], [type=checkbox])')) return
    const key = event.key.toLowerCase()
    const control = target.closest('button, a, input, [role=slider]')
    let action: (() => void) | undefined
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z') action = history(event.shiftKey ? redo : undo)
      else if (key === 'y') action = history(redo)
    } else if (event.altKey) return
    else if (key === ' ') action = target.closest('button, a, input') ? undefined : playback.toggle
    else if (key === 'i') action = () => cutHere('start')
    else if (key === 'o') action = () => cutHere('end')
    else if (key === 's') action = split
    else if (key === 'delete' || key === 'backspace') action = remove
    else if (key === '?') action = () => setDialog('keys')
    else if (control?.matches('input')) return
    else if (key === 'arrowleft' || key === 'arrowright') {
      const by = (key === 'arrowleft' ? -1 : 1) * (event.shiftKey ? 1 : frame)
      action = () => {
        playback.pause()
        seek(playback.time + by)
      }
    } else if (key === 'home') action = () => seek(0)
    else if (key === 'end') action = () => seek(total(project))
    if (!action) return
    event.preventDefault()
    action()
  }
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keys.current(event)
    addEventListener('keydown', listener)
    return () => removeEventListener('keydown', listener)
  }, [])

  const job = jobs?.find((j) => j.id === exported)
  const tools: { icon: IconName; label: string; hint: string; run: () => void; disabled?: boolean }[] = [
    { icon: 'trimIn', label: 'Empieza aquí', hint: 'I', run: () => cutHere('start') },
    { icon: 'trimOut', label: 'Acaba aquí', hint: 'O', run: () => cutHere('end') },
    { icon: 'split', label: 'Dividir', hint: 'S', run: split },
    { icon: 'trash', label: 'Quitar trozo', hint: 'Supr', run: remove, disabled: project.clips.length < 2 },
    { icon: 'plus', label: 'Unir otro', hint: '', run: () => setDialog('add') },
  ]

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 pt-3"
      // Tras pulsar un botón con el ratón, el espacio debe reproducir y no volver a pulsarlo.
      onClick={(event) => event.detail > 0 && (document.activeElement as HTMLElement | null)?.closest('button')?.blur()}
    >
      <header className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <a href="/cola" onClick={follow} aria-label="Volver a la cola" title="Volver a la cola" className="grid size-11 shrink-0 place-items-center rounded-md hover:bg-fill">
          <Icon name="back" />
        </a>
        <div className="min-w-0 flex-1 pr-2 max-sm:order-last max-sm:basis-full max-sm:px-1">
          <h1 className="heading truncate text-lg sm:text-xl">{title}</h1>
          <p role="status" className={`narrow text-sm ${saving === 'failed' ? 'font-bold text-danger' : 'text-muted'}`}>
            {{ saved: 'Guardado', saving: 'Guardando…', failed: `Sin guardar. ${saveError}` }[saving]}
          </p>
        </div>
        <span className="flex-1 sm:hidden" />
        <IconButton icon="undo" label="Deshacer" disabled={!canUndo} onClick={history(undo)} />
        <IconButton icon="redo" label="Rehacer" disabled={!canRedo} onClick={history(redo)} />
        <span className="max-md:hidden">
          <IconButton icon="keyboard" label="Atajos de teclado" onClick={() => setDialog('keys')} />
        </span>
        <Button
          variant="primary"
          className="ml-1"
          onClick={() => {
            playback.pause()
            setDialog('export')
          }}
        >
          Exportar
        </Button>
      </header>

      {gone && <Banner tone="error">El archivo original se ha borrado del servidor. Vuelve a descargarlo para seguir.</Banner>}
      {lost && (
        <Banner tone="warn" onClose={() => setLost(false)}>
          Faltan trozos de un archivo que ya se ha borrado.
        </Banner>
      )}
      {job && <Exported job={job} onClose={() => setExported(null)} />}

      <div className="grid min-h-0 gap-3 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-[minmax(0,1fr)_auto]">
        <section aria-label="Vista previa" className="shell relative flex min-h-0 min-w-0 flex-col rounded-xl p-2 max-lg:sticky max-lg:top-2 max-lg:z-30 [@media(max-height:560px)]:static">
          <Preview
            project={project}
            media={media}
            urls={urls}
            playback={playback}
            change={commit}
            settle={settle}
            cropping={tab === 'image' && project.crop !== null}
            ratio={ratioOf(shape)}
            selectedText={tab === 'text' ? selectedText : null}
            onSelectText={chooseText}
            onFail={askProxy}
          />
          {waiting.length > 0 && (
            <div className="absolute inset-2 grid place-content-center gap-3 rounded-md bg-shell/90 p-6 text-center">
              {proxyJob?.status === 'failed' ? (
                <>
                  <p className="font-bold">{proxyJob.error}</p>
                  <Button className="justify-self-center" onClick={() => waiting.forEach(askProxy)}>
                    Reintentar
                  </Button>
                </>
              ) : (
                <>
                  <p role="status" className="flex items-center justify-center gap-3 font-bold">
                    <Spinner /> Preparando una versión que este navegador pueda reproducir
                  </p>
                  <p className="text-muted tabular-nums">
                    {proxyJob?.progress ? `${Math.floor(proxyJob.progress * 100)} %` : ''} {proxyJob?.eta ? `Quedan ${remaining(proxyJob.eta)}. ` : ''}
                    Se exportará desde el original.
                  </p>
                </>
              )}
            </div>
          )}
        </section>

        <section aria-label="Ajustes del montaje" className="min-w-0 rounded-xl bg-sheet p-4 max-lg:order-last lg:row-span-2 lg:overflow-y-auto">
          {!isAudio && (
            <div className="mb-5">
              <Segmented
                legend="Qué cambiar"
                value={tab}
                onChange={setTab}
                options={[
                  { value: 'clip', label: 'Trozo' },
                  { value: 'image', label: 'Imagen' },
                  { value: 'text', label: 'Texto' },
                ]}
              />
            </div>
          )}
          {(tab === 'clip' || isAudio) && <ClipPanel project={project} media={media} change={change} settle={settle} clip={clip} />}
          {tab === 'image' && !isAudio && <ImagePanel project={project} media={media} change={change} settle={settle} shape={project.crop ? shape : 'full'} onShape={setShape} />}
          {tab === 'text' && !isAudio && <TextPanel project={project} media={media} change={change} settle={settle} playback={playback} selected={selectedText} onSelect={setSelectedText} />}
        </section>

        <section aria-label="Línea de tiempo" className="shell min-w-0 rounded-xl px-2 pt-2 pb-1">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <button type="button" onClick={playback.toggle} aria-label={playing ? 'Pausar' : 'Reproducir'} title={`${playing ? 'Pausar' : 'Reproducir'} (espacio)`} className="grid h-12 w-16 place-items-center rounded-md bg-rec text-white transition-colors duration-150 hover:bg-[#b32a0b] focus-visible:outline-white">
              <Icon name={playing ? 'pause' : 'play'} className="size-6" />
            </button>
            <Clock playback={playback} length={total(project)} />
            <div className="grid grid-cols-5 gap-1 max-sm:w-full sm:ml-auto sm:flex">
              {tools.map((tool) => (
                <button
                  key={tool.label}
                  type="button"
                  disabled={tool.disabled}
                  title={tool.hint ? `${tool.label} (${tool.hint})` : tool.label}
                  onClick={tool.run}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-md bg-fill px-3 font-bold whitespace-nowrap transition-colors duration-150 hover:bg-line focus-visible:outline-white active:opacity-75 disabled:opacity-45 max-xl:flex-col max-xl:gap-0.5 max-xl:px-1.5 max-xl:py-1.5 max-xl:text-[13px] max-xl:leading-tight max-sm:whitespace-normal"
                >
                  <Icon name={tool.icon} className="size-5" />
                  <span className="narrow">{tool.label}</span>
                </button>
              ))}
            </div>
          </div>
          <Timeline project={project} media={media} playback={playback} selected={clip.id} selectedText={tab === 'text' ? selectedText : null} change={change} settle={settle} onSeek={seek} onSelect={setSelected} onSelectText={chooseText} />
        </section>
      </div>

      {dialog === 'export' && (
        <ExportDialog
          project={project}
          media={media}
          time={playback.time}
          onClose={() => setDialog(null)}
          onStarted={(started) => {
            setExported(started)
            setDialog(null)
          }}
        />
      )}
      {dialog === 'add' && <AddDialog kind={isAudio ? 'audio' : 'video'} jobs={jobs ?? []} onAdd={add} onClose={() => setDialog(null)} />}
      {dialog === 'keys' && <Keys onClose={() => setDialog(null)} />}
    </div>
  )
}

function Clock({ playback, length }: { playback: Playback; length: number }) {
  const time = usePlayback(playback, (p) => timecode(p.time))
  return (
    <p className="narrow px-1 text-lg tabular-nums">
      <span className="font-bold">{time}</span> <span className="text-muted">de {timecode(length)}</span>
    </p>
  )
}

function Banner({ tone, onClose, children }: { tone: 'warn' | 'error'; onClose?: () => void; children: string }) {
  return (
    <div className="flex min-h-12 items-center gap-2 rounded-lg bg-sheet py-1 pr-1 pl-4 font-bold">
      <div className="flex-1">
        <Note tone={tone}>{children}</Note>
      </div>
      {onClose && <IconButton icon="close" label="Cerrar aviso" onClick={onClose} />}
    </div>
  )
}

/** Cómo va la última exportación, sin salir del editor. */
function Exported({ job, onClose }: { job: Job; onClose: () => void }) {
  const run = useAction()
  const active = job.status === 'queued' || job.status === 'running'
  const percent = Math.floor((job.progress ?? 0) * 100)
  const text = {
    queued: 'La exportación espera su turno en la cola',
    running: job.stage === 'saving' ? 'Guardando la exportación' : `Exportando: ${percent} %${job.eta ? `, quedan ${remaining(job.eta)}` : ''}`,
    done: job.file ? 'La exportación está lista' : 'La exportación ha caducado',
    failed: job.error ?? 'La exportación ha fallado',
    canceled: 'Exportación cancelada',
  }[job.status]
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-sheet py-1.5 pr-1.5 pl-4">
      <div className="min-w-0 flex-1 basis-48">
        <p role="status" className={`font-bold tabular-nums ${job.status === 'failed' ? 'text-danger' : ''}`}>
          {text}
        </p>
        {active && (
          <div role="progressbar" aria-label="Progreso de la exportación" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1.5 mb-1 h-2 overflow-hidden rounded-[2px] bg-fill">
            <div className="h-full bg-rec transition-[width] duration-500" style={{ width: `${percent}%` }} />
          </div>
        )}
        {job.warning && <Note tone="warn">{job.warning}</Note>}
      </div>
      {job.file && (
        <a href={fileUrl(`/media/${job.media_id}/file`)} download={job.file.name} className={buttonClass('primary')}>
          <Icon name="download" /> Guardar
        </a>
      )}
      {active ? (
        <Button disabled={job.stage === 'canceling' || job.stage === 'saving'} onClick={() => run(() => api(`/jobs/${job.id}/cancel`, 'POST'))}>
          Cancelar
        </Button>
      ) : (
        <IconButton icon="close" label="Cerrar aviso" onClick={onClose} />
      )}
    </div>
  )
}

function AddDialog({ kind, jobs, onAdd, onClose }: { kind: 'video' | 'audio'; jobs: Job[]; onAdd: (id: string) => void; onClose: () => void }) {
  const files = jobs.filter((job) => job.file && job.options.kind === kind)
  return (
    <Dialog title={kind === 'video' ? 'Unir otro vídeo' : 'Unir otro audio'} onClose={onClose}>
      <p className="mb-4 text-muted">Se añade al final. Para usar otro, descárgalo antes; aquí aparece todo lo que sigue en la cola.</p>
      <ul className="space-y-1.5">
        {files.map((job) => (
          <li key={job.id}>
            <button type="button" onClick={() => onAdd(job.media_id!)} className="flex w-full items-center gap-3 overflow-hidden rounded-md bg-fill pr-3 text-left transition-colors duration-150 hover:bg-line">
              <Artwork id={videoId(job.url)} own={job.kind === 'export' ? job.media_id : null} className="aspect-video w-24 shrink-0" />
              <span className="line-clamp-2 min-w-0 flex-1 font-bold wrap-anywhere">{job.title}</span>
              <span className="narrow text-muted tabular-nums">{clock(job.duration)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}

const SHORTCUTS = [
  ['Espacio', 'Reproducir o pausar'],
  ['← →', 'Un fotograma atrás o adelante'],
  ['Mayús + ← →', 'Un segundo atrás o adelante'],
  ['Inicio, Fin', 'Ir al principio o al final'],
  ['I', 'El trozo empieza aquí'],
  ['O', 'El trozo acaba aquí'],
  ['S', 'Dividir'],
  ['Supr', 'Quitar el trozo elegido'],
  ['Ctrl + Z', 'Deshacer'],
  ['Ctrl + Mayús + Z', 'Rehacer'],
  ['Ctrl + rueda', 'Acercar o alejar la línea de tiempo'],
]

function Keys({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Atajos de teclado" onClose={onClose}>
      <dl className="divide-y divide-line">
        {SHORTCUTS.map(([keys, what]) => (
          <div key={keys} className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="shrink-0 font-bold">{keys}</dt>
            <dd className="text-right text-muted">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
