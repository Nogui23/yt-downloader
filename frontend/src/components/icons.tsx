const paths = {
  download: 'M12 4v11m-5-4.5 5 5 5-5M5 20h14',
  queue: 'M4 6h16M4 12h16M4 18h10',
  settings: 'M4 7h9m5 0h2M4 17h2m5 0h9M13 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0ZM6 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Z',
  close: 'm6 6 12 12M18 6 6 18',
  retry: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  alert: 'M12 8v5m0 3.5v.01M10.3 4 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z',
  info: 'M12 11v5m0-8.5v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  chevron: 'm7 10 5 5 5-5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1-1',
  film: 'M4 5h16v14H4zM8 5v14m8-14v14M4 9.7h4m-4 4.6h4m8-4.6h4m-4 4.6h4',
  play: 'M8 5.5v13l10.5-6.5z',
  plus: 'M12 5v14M5 12h14',
  pause: 'M8 5.5v13m8-13v13',
  back: 'M19 12H5m6-6-6 6 6 6',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5m5 5H10a6 6 0 0 0 0 12h3',
  edit: 'M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4',
  split: 'M12 3v18M8 8l-4 4 4 4m8-8 4 4-4 4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  volume: 'M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9a4.5 4.5 0 0 1 0 6m2.5-8.5a8 8 0 0 1 0 11',
  mute: 'M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9.5l5 5m0-5-5 5',
  rotate: 'M4 11a8 8 0 1 1 2.3 6.3M4 5v6h6',
  turn: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  mirror: 'M12 3v18M8.5 7 3 17h5.5zM15.5 7 21 17h-5.5z',
  tumble: 'M3 12h18M7 8.5 17 3v5.5zM7 15.5 17 21v-5.5z',
  minus: 'M5 12h14',
  trimIn: 'M5 4v16M20 12H10m4-4-4 4 4 4',
  trimOut: 'M19 4v16M4 12h10m-4-4 4 4-4 4',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
  trash: 'M5 7h14M10 7V4.5h4V7m-7 0 1 13h8l1-13',
} as const

export type IconName = keyof typeof paths

export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${className.includes('size-') ? '' : 'size-5'} ${className}`} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
