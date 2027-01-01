export type IconName =
  | 'panel'
  | 'search'
  | 'more'
  | 'filter'
  | 'tasks'
  | 'calendar'
  | 'settings'
  | 'appearance'
  | 'key'
  | 'all'
  | 'inbox'
  | 'folder'
  | 'checkCircle'
  | 'check'
  | 'trash'
  | 'restore'
  | 'plus'
  | 'clock'
  | 'chevronDown'
  | 'chevronRight'
  | 'chevronLeft'
  | 'close'
  | 'info'
  | 'mic'
  | 'stop'
  | 'waveform'

function renderIcon(name: IconName) {
  switch (name) {
    case 'panel':
      return <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M10 4v16" /></>
    case 'search':
      return <><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></>
    case 'more':
      return [4, 12, 20].map(x => <circle key={x} cx={x} cy="12" r="1.6" fill="currentColor" stroke="none" />)
    case 'filter':
      return <path d="M3 7h8m4 0h6M3 17h4m4 0h10M11 5h4v4h-4zM7 15h4v4H7z" />
    case 'tasks':
      return <path d="M4 7l2 2 3.5-4M12.5 7H20M4 16.5l2 2 3.5-4M12.5 16.5H20" />
    case 'calendar':
      return (
        <>
          <rect x="3.5" y="5" width="17" height="15.5" rx="3" />
          <path d="M8 3v4M16 3v4M3.5 10h17" />
        </>
      )
    case 'appearance':
      return <><circle cx="12" cy="12" r="4.5" /><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2" /></>
    case 'key':
      return <path d="M12 12a5.8 5.8 0 1 1 4 3l-2 2h-3v3H8v2H2v-4zM17 7h.2" />
    case 'settings':
      return (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </>
      )
    case 'all':
      return (
        <path d="M12 4L4 8.2 12 12.4l8-4.2L12 4zM4 12.2L12 16.4l8-4.2M4 16.2L12 20.4l8-4.2" />
      )
    case 'inbox':
      return (
        <>
          <path d="M4 13.5l2.1-7A2.5 2.5 0 0 1 8.5 4.75h7a2.5 2.5 0 0 1 2.4 1.75l2.1 7v4.25A2.5 2.5 0 0 1 17.5 20.25h-11A2.5 2.5 0 0 1 4 17.75z" />
          <path d="M4 13.5h4.2l1.3 2.25h5l1.3-2.25H20" />
        </>
      )
    case 'folder':
      return (
        <path d="M3.5 7.75A2.75 2.75 0 0 1 6.25 5h2.9a2 2 0 0 1 1.6.8l.9 1.2a2 2 0 0 0 1.6.8h4.5a2.75 2.75 0 0 1 2.75 2.75v6.7A2.75 2.75 0 0 1 17.75 20H6.25a2.75 2.75 0 0 1-2.75-2.75z" />
      )
    case 'checkCircle':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M8.5 12.25l2.35 2.35 4.65-5.1" />
        </>
      )
    case 'check':
      return <path d="M5.5 12.5l4.25 4.25L18.5 7.5" />
    case 'trash':
      return (
        <path d="M4.5 6.5h15M9 6.5V4.75A1.75 1.75 0 0 1 10.75 3h2.5A1.75 1.75 0 0 1 15 4.75V6.5M6.5 6.5l.75 12a2 2 0 0 0 2 1.85h5.5a2 2 0 0 0 2-1.85l.75-12M10 11v5M14 11v5" />
      )
    case 'restore':
      return (
        <path d="M4 9V4m0 5h5M4.5 9a8 8 0 1 1 1.6 8.3" />
      )
    case 'plus':
      return <path d="M12 5v14M5 12h14" />
    case 'clock':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </>
      )
    case 'chevronDown':
      return <path d="M6.5 9.5L12 15l5.5-5.5" />
    case 'chevronRight':
      return <path d="M9.5 6.5L15 12l-5.5 5.5" />
    case 'chevronLeft':
      return <path d="M14.5 6.5L9 12l5.5 5.5" />
    case 'close':
      return <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    case 'info':
      return (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5M12 8h.01" />
        </>
      )
    case 'mic':
      return (
        <>
          <rect x="9" y="3.5" width="6" height="11" rx="3" />
          <path d="M5.75 11.25a6.25 6.25 0 0 0 12.5 0M12 17.5v3M8.75 20.5h6.5" />
        </>
      )
    case 'stop':
      return <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />
    case 'waveform':
      return (
        <path d="M1 10.5v3M4.7 8v8M8.3 4v16M12 9v6M15.7 2v20M19.3 6v12M23 10v4" strokeWidth="2.2" />
      )
  }
}

export function Icon({
  name,
  size = 18,
  className,
}: {
  name: IconName
  size?: number
  className?: string
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'check' ? 2.4 : 1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {renderIcon(name)}
    </svg>
  )
}

export function getListIcon(name: string): IconName {
  return name.trim().toLowerCase() === 'inbox' ? 'inbox' : 'folder'
}
