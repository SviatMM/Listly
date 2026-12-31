import type { ReactNode } from 'react'
import type { TaskList } from './api'
import { getListIcon, Icon, type IconName } from './icons'
import type { NavView, computeSidebarCounts } from './taskViews'

function Inactive({ icon, label }: { icon: IconName; label: string }) {
  return (
    <button type="button" disabled aria-label={label} title={label + ' unavailable'}>
      <Icon name={icon} size={20} />
    </button>
  )
}

export function TopBar({ children, collapsed, toggle }: {
  children: ReactNode
  collapsed: boolean
  toggle: () => void
}) {
  return (
    <header className="topbar">
      <div className="window-tools">
        <button type="button" aria-label="Toggle sidebar" aria-expanded={!collapsed}
          aria-controls="sidebar" onClick={toggle}>
          <Icon name="panel" size={21} />
        </button>
        <span className="app-brand" role="img" aria-label="Listly">
          <svg viewBox="0 0 34 24" aria-hidden="true"><path
            d="M5 4v11c0 2.8 1.8 4 4 4h1.4c2.6 0 2.6-4 4.6-4s2.1 5 4.2 5 2.2-3.3 4.1-3.3 2.1 2 4.1 2H30" fill="none" stroke="currentColor" strokeWidth="3.5"
            strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span aria-hidden="true">istly</span>
        </span>
      </div>
      {children}
      <div className="window-tools">
        <Inactive icon="search" label="Search" />
        <Inactive icon="more" label="More options" />
      </div>
    </header>
  )
}

export function TaskNavigation({
  lists,
  counts,
  busy,
  view,
  selectView,
  defaultView,
  onOpenSettings,
}: {
  lists: TaskList[]
  counts: ReturnType<typeof computeSidebarCounts>
  busy: boolean
  view: NavView
  selectView: (next: NavView) => void
  defaultView: NavView
  onOpenSettings: (trigger: HTMLButtonElement) => void
}) {
  function item(target: NavView, icon: IconName, label: string, count?: number) {
    return (
      <button key={target} type="button" className="nav-item"
        aria-current={view === target ? 'page' : undefined}
        disabled={busy} onClick={() => selectView(target)}>
        <Icon name={icon} />
        <span className="nav-label">{label}</span>
        {count !== undefined && <span className="nav-count">{count}</span>}
      </button>
    )
  }

  return (
    <>
      <div className="icon-rail">
        <button type="button" aria-label="Tasks" aria-current="page"
          disabled={busy} onClick={() => selectView(defaultView)}>
          <Icon name="tasks" size={23} />
        </button>
        <Inactive icon="calendar" label="Calendar" />
        <button
          type="button"
          aria-label="Settings"
          aria-haspopup="dialog"
          title="Settings"
          disabled={busy}
          onClick={event => onOpenSettings(event.currentTarget)}
        >
          <Icon name="settings" size={20} />
        </button>
      </div>
      <nav id="sidebar" aria-label="Task views">
        <div className="sidebar-title">
          <button type="button" aria-label="All tasks" title="All tasks" disabled={busy}
            aria-current={view === 'all' ? 'page' : undefined} onClick={() => selectView('all')}>
            Tasks
          </button>
          <Inactive icon="plus" label="Add list" />
        </div>
        {lists.length > 0 && <div className="sidebar-section-label">My lists</div>}
        {lists.map(list => item(`list:${list.id}`, getListIcon(list.name), list.name, counts.byList[list.id] ?? 0))}
        <div className="sidebar-bottom">
          {item('completed', 'checkCircle', 'Completed')}
          {item('trash', 'trash', 'Trash')}
          <button
            type="button"
            className="nav-item mobile-settings-item"
            aria-label="Settings"
            title="Settings"
            aria-haspopup="dialog"
            disabled={busy}
            onClick={event => onOpenSettings(event.currentTarget)}
          >
            <Icon name="settings" size={18} />
          </button>
        </div>
      </nav>
    </>
  )
}
