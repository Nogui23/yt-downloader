import { useEffect, useState, useSyncExternalStore } from 'react'

let current: string | null = null
const listeners = new Set<() => void>()

/** Imagen que ilumina el fondo de toda la aplicación. */
export function useAmbient(image: string | null) {
  useEffect(() => {
    current = image
    listeners.forEach((l) => l())
  }, [image])
}

export function Ambient() {
  const image = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )
  // Se conserva la capa anterior debajo para fundir una con otra.
  const [layers, setLayers] = useState<{ key: number; image: string | null }[]>([{ key: 0, image: null }])
  useEffect(() => {
    setLayers((old) => {
      const last = old[old.length - 1]
      return last.image === image ? old : [last, { key: last.key + 1, image }]
    })
  }, [image])
  return (
    <div className="ambient" aria-hidden="true">
      {layers.map((layer) =>
        layer.image ? (
          <img key={layer.key} src={layer.image} alt="" referrerPolicy="no-referrer" className="bloom" />
        ) : (
          <div key={layer.key} className={layer.key ? 'bars bloom' : 'bars'} />
        ),
      )}
    </div>
  )
}
