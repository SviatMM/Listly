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

export function TopBar({ demo, collapsed, toggle }: {
  demo: boolean
  collapsed: boolean
  toggle: () => void
}) {
  return (
    <header className="topbar">
      <div className="window-tools">
        <span className="dots" aria-hidden="true" />
        <button type="button" aria-label="Toggle sidebar" aria-expanded={!collapsed}
          aria-controls="sidebar" onClick={toggle}>
          <Icon name="panel" size={21} />
        </button>
        <Inactive icon="chevronLeft" label="Back" />
        <Inactive icon="chevronRight" label="Forward" />
      </div>
      <div className="command-island" role="group" aria-label="Task commands unavailable" aria-disabled="true">
        <Icon name="waveform" size={26} />
        <span>Type a task or speak</span>
        <Inactive icon="plus" label="Attach" />
        <Inactive icon="mic" label="Dictate" />
        {demo && <span className="demo-badge">Demo</span>}
      </div>
      <div className="window-tools">
        <Inactive icon="search" label="Search" />
        <Inactive icon="more" label="More options" />
      </div>
    </header>
  )
}

export function TaskNavigation({ lists, counts, busy, view, selectView, defaultView }: {
  lists: TaskList[]
  counts: ReturnType<typeof computeSidebarCounts>
  busy: boolean
  view: NavView
  selectView: (next: NavView) => void
  defaultView: NavView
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
        <Inactive icon="settings" label="Settings" />
      </div>
      <nav id="sidebar" aria-label="Task views">
        <div className="sidebar-title">
          <button type="button" aria-label="All tasks" title="All tasks" disabled={busy}
            aria-current={view === 'all' ? 'page' : undefined} onClick={() => selectView('all')}>
            Tasks
          </button>
          <Inactive icon="plus" label="Add list" />
        </div>
        {item('today', 'today', 'Today', counts.today)}
        {item('upcoming', 'upcoming', 'Upcoming', counts.upcoming)}
        {lists.length > 0 && <div className="sidebar-section-label">My lists</div>}
        {lists.map(list => item(`list:${list.id}`, getListIcon(list.name), list.name, counts.byList[list.id] ?? 0))}
        <div className="sidebar-bottom">
          {item('completed', 'checkCircle', 'Completed')}
          {item('trash', 'trash', 'Trash')}
        </div>
      </nav>
    </>
  )
}
