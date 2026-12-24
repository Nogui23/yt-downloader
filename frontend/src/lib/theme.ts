export type Theme = 'auto' | 'light' | 'dark'
const system = matchMedia('(prefers-color-scheme: dark)')

export function getTheme(): Theme {
  const saved = localStorage.getItem('theme')
  return saved === 'light' || saved === 'dark' ? saved : 'auto'
}

function apply() {
  const theme = getTheme()
  const dark = theme === 'dark' || (theme === 'auto' && system.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0b0d12' : '#eef2f8')
}

export function setTheme(theme: Theme) {
  localStorage.setItem('theme', theme)
  apply()
}

system.addEventListener('change', apply)
apply()
