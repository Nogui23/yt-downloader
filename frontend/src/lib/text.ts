import type { Size, TextItem } from './editor'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

const FONT = (size: number) => `750 ${size}px "Archivo Variable", system-ui, sans-serif`
export const loadFont = () => document.fonts.load(FONT(40), 'Añ').catch(() => [])

function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      const longer = line ? `${line} ${word}` : word
      if (line && context.measureText(longer).width > width) {
        lines.push(line)
        line = word
      } else line = longer
    }
    lines.push(line)
  }
  return lines
}

const isDark = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  return r * 0.3 + g * 0.59 + b * 0.11 < 110
}

/** Dibuja un texto. Lo usan la vista previa y la exportación, así que salen iguales. Devuelve lo que ocupa. */
export function drawText(context: CanvasRenderingContext2D, item: TextItem, { width, height }: Size): Box {
  const size = item.size * height
  context.font = FONT(size)
  context.textAlign = 'center'
  context.textBaseline = 'alphabetic'
  context.lineJoin = 'round'
  const lines = wrap(context, item.text, width * 0.92)
  const step = size * 1.16
  const pad = size * 0.32
  const inner = Math.max(...lines.map((line) => context.measureText(line).width))
  const box = { width: inner + pad * 2, height: step * lines.length + pad * 1.2, x: 0, y: 0 }
  const keep = (at: number, length: number, room: number) => (length > room ? (room - length) / 2 : Math.min(Math.max(at - length / 2, 0), room - length))
  box.x = keep(item.x * width, box.width, width)
  box.y = keep(item.y * height, box.height, height)
  const contrast = isDark(item.color) ? '#ffffff' : '#000000'
  if (item.background) {
    context.fillStyle = `${contrast}c8`
    context.beginPath()
    context.roundRect(box.x, box.y, box.width, box.height, size * 0.18)
    context.fill()
  }
  lines.forEach((line, index) => {
    const x = box.x + box.width / 2
    const y = box.y + pad * 0.6 + step * index + size * 0.93
    if (!item.background) {
      context.lineWidth = size * 0.14
      context.strokeStyle = contrast
      context.strokeText(line, x, y)
    }
    context.fillStyle = item.color
    context.fillText(line, x, y)
  })
  return box
}

/** El texto como imagen transparente del tamaño final, para que ffmpeg lo ponga encima. */
export async function textImage(item: TextItem, size: Size): Promise<string> {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  drawText(canvas.getContext('2d')!, item, size)
  return canvas.toDataURL('image/png').split(',')[1]
}
