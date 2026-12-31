import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { copyFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

// Dirección donde se publica la demo. Solo se usa en las etiquetas para buscadores y redes.
const DEMO_URL = process.env.DEMO_URL ?? 'https://yt-downloader.asiernogues.com'
const DEMO_OUT = 'dist-demo'

/** La demo es la misma aplicación con el servidor simulado en el navegador. */
function demo(): Plugin {
  const title = 'Descargador: demo'
  const description = 'Demo de una aplicación autoalojada para descargar vídeos y editarlos desde el navegador. Con vídeos de ejemplo y sin conexión a YouTube.'
  const meta = (attrs: Record<string, string>) => ({ tag: 'meta', attrs, injectTo: 'head' as const })
  return {
    name: 'demo',
    config: () => ({
      resolve: { alias: [{ find: /^\.{1,2}\/(?:.*\/)?server$/, replacement: path('./src/demo/server.tsx') }] },
      build: { outDir: DEMO_OUT, assetsInlineLimit: 0 },
    }),
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => ({
        html: html.replace(/<title>.*<\/title>/, `<title>${title}</title>`),
        tags: [
          meta({ name: 'description', content: description }),
          { tag: 'link', attrs: { rel: 'canonical', href: `${DEMO_URL}/` }, injectTo: 'head' },
          meta({ property: 'og:type', content: 'website' }),
          meta({ property: 'og:locale', content: 'es_ES' }),
          meta({ property: 'og:url', content: `${DEMO_URL}/` }),
          meta({ property: 'og:title', content: title }),
          meta({ property: 'og:description', content: description }),
          meta({ property: 'og:image', content: `${DEMO_URL}/og-image.png` }),
          meta({ name: 'twitter:card', content: 'summary_large_image' }),
        ],
      }),
    },
    // Así cada sección se puede abrir y recargar en cualquier alojamiento, sin configurar nada.
    closeBundle() {
      for (const page of ['cola', 'ajustes', '404']) copyFileSync(`${DEMO_OUT}/index.html`, `${DEMO_OUT}/${page}.html`)
      copyFileSync(path('./src/demo/og-image.png'), `${DEMO_OUT}/og-image.png`)
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), mode === 'demo' && demo()],
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
}))
