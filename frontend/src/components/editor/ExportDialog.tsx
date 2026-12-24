import { useEffect, useState } from 'react'
import { api, type AudioFormat } from '../../lib/api'
import { duration as clock } from '../../lib/format'
import { fastProblem, outputSize, timecode, total, type Media, type Project } from '../../lib/editor'
import { loadFont, textImage } from '../../lib/text'
import { Button, Note, OptionGrid, Segmented } from '../ui'
import { Dialog } from './controls'

type Kind = 'video' | 'audio' | 'gif' | 'frame'
const GIF_SECONDS = 60

export function ExportDialog({ project, media, time, onClose, onStarted }: { project: Project; media: Map<string, Media>; time: number; onClose: () => void; onStarted: (job: string) => void }) {
  const files = project.clips.map((clip) => media.get(clip.media_id))
  const isAudio = files[0]?.kind === 'audio'
  const hasSound = files.some((file) => file?.acodec)
  const problem = fastProblem(project, media)
  const [kind, setKind] = useState<Kind>(isAudio ? 'audio' : 'video')
  const [mode, setMode] = useState<'fast' | 'precise'>('precise')
  const [height, setHeight] = useState(0)
  const [audioFormat, setAudioFormat] = useState<AudioFormat>('mp3')
  const [gifWidth, setGifWidth] = useState(480)
  const [gifFps, setGifFps] = useState(15)
  const [early, setEarly] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const length = total(project)
  const tooLong = kind === 'gif' && length > GIF_SECONDS
  const full = outputSize(project, media)
  const short = Math.min(full.width, full.height)

  // Cuánto se adelanta de verdad cada corte al copiar sin recodificar.
  useEffect(() => {
    if (kind !== 'video' || mode !== 'fast' || problem) return
    const abort = new AbortController()
    setEarly(null)
    api<number[]>('/exports/starts', 'POST', project, abort.signal).then(
      (starts) => setEarly(Math.max(...starts.map((at, i) => project.clips[i].start - at))),
      () => {},
    )
    return () => abort.abort()
  }, [kind, mode, problem, project])

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const options = { kind, mode: kind === 'video' ? mode : 'precise', height: height || null, audio_format: audioFormat, gif_width: gifWidth, gif_fps: gifFps, at: Math.min(time, length) }
      const visible = kind === 'audio' ? [] : project.texts.filter((t) => t.text.trim() && t.start < length)
      await loadFont()
      const size = outputSize(project, media, kind === 'gif' ? null : height)
      const texts = []
      for (const text of visible) texts.push({ start: text.start, end: text.end, png: await textImage(text, size) })
      const { id } = await api<{ id: string }>('/exports', 'POST', { project, options, texts })
      onStarted(id)
    } catch (reason) {
      setError((reason as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog title="Exportar" onClose={onClose}>
      <div className="space-y-5">
        {!isAudio && (
          <Segmented
            legend="Qué exportar"
            value={kind}
            onChange={setKind}
            options={[{ value: 'video', label: 'Vídeo' }, ...(hasSound ? [{ value: 'audio' as Kind, label: 'Audio' }] : []), { value: 'gif', label: 'GIF' }, { value: 'frame', label: 'Foto' }]}
          />
        )}
        {kind === 'video' && (
          <>
            <div className="[&_fieldset>div]:grid-cols-2">
            <OptionGrid
              legend="Tipo de corte"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'precise', label: 'Preciso', size: 'Corta donde has marcado. Tarda más.' },
                { value: 'fast', label: 'Rápido', size: 'Sin perder calidad, casi al instante.' },
              ]}
            />
            </div>
            {mode === 'fast' &&
              (problem ? (
                <Note tone="warn">{problem} Usa el corte preciso.</Note>
              ) : (
                <Note>
                  {early === null
                    ? 'Cada trozo puede empezar un poco antes de lo marcado.'
                    : early < 0.05
                      ? 'Los cortes caen justo donde has marcado.'
                      : `Los trozos empezarán hasta ${early.toLocaleString('es-ES', { maximumFractionDigits: 1 })} s antes de lo marcado, porque solo se puede cortar en ciertos fotogramas.`}
                </Note>
              ))}
            {mode === 'precise' && short > 480 && (
              <div className="space-y-2">
                <p className="font-bold">Tamaño</p>
                <Segmented legend="Tamaño" value={height} onChange={setHeight} options={[{ value: 0, label: 'Original' }, ...[1080, 720, 480].filter((h) => h < short).map((h) => ({ value: h, label: `${h}p` }))]} />
              </div>
            )}
          </>
        )}
        {kind === 'audio' && (
          <div className="space-y-2">
            <p className="font-bold">Formato</p>
            <Segmented legend="Formato de audio" value={audioFormat} onChange={setAudioFormat} options={(['mp3', 'm4a', 'opus', 'flac', 'wav'] as const).map((value) => ({ value, label: value === 'opus' ? 'Opus' : value.toUpperCase() }))} />
          </div>
        )}
        {kind === 'gif' &&
          (tooLong ? (
            <Note tone="warn">Un GIF puede durar como mucho {GIF_SECONDS} segundos y el montaje dura {clock(length)}. Recórtalo antes.</Note>
          ) : (
            <>
              <div className="space-y-2">
                <p className="font-bold">Ancho</p>
                <Segmented legend="Ancho" value={gifWidth} onChange={setGifWidth} options={[320, 480, 640].map((value) => ({ value, label: `${value} px` }))} />
              </div>
              <div className="space-y-2">
                <p className="font-bold">Fotogramas por segundo</p>
                <Segmented legend="Fotogramas por segundo" value={gifFps} onChange={setGifFps} options={[10, 15, 20].map((value) => ({ value, label: String(value) }))} />
              </div>
              {length > 15 && <Note>Los GIF ocupan mucho. Para más de unos segundos suele ser mejor un vídeo.</Note>}
            </>
          ))}
        {kind === 'frame' && <Note>Se guardará en PNG la imagen que estás viendo, la del instante {timecode(Math.min(time, length))}.</Note>}
        {error && <Note tone="error">{error}</Note>}
        <Button variant="primary" className="w-full" busy={busy} disabled={tooLong || (kind === 'video' && mode === 'fast' && problem !== null)} onClick={start}>
          {busy ? 'Preparando' : { video: 'Exportar vídeo', audio: 'Exportar audio', gif: 'Exportar GIF', frame: 'Exportar foto' }[kind]}
        </Button>
      </div>
    </Dialog>
  )
}
