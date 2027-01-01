import type { ReactNode, RefObject } from 'react'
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

const settingsTabs = [
  ['General', 'settings'], ['Appearance', 'appearance'], ['Voice', 'mic'], ['AI', 'key'],
] as const
export type SettingsTab = typeof settingsTabs[number][0]
export type Page = 'Tasks' | 'Calendar' | SettingsTab

export function TaskNavigation({
  lists, counts, busy, view, selectView, page, navigate, settingsTrigger, calendarList, filterCalendar,
}: {
  lists: TaskList[]
  counts: ReturnType<typeof computeSidebarCounts>
  busy: boolean
  view: NavView
  selectView: (next: NavView) => void
  page: Page
  navigate: (next: Page) => void
  settingsTrigger: RefObject<HTMLButtonElement | null>
  calendarList: number | null
  filterCalendar: (id: number | null) => void
}) {
  const section = page === 'Tasks' || page === 'Calendar' ? page : 'Settings'
  function item(label: string, icon: IconName, active: boolean, select: () => void, count?: number, key = label) {
    return (
      <button key={key} type="button" className="nav-item" aria-current={active ? 'page' : undefined}
        disabled={busy} onClick={select}>
        <Icon name={icon} />
        <span className="nav-label">{label}</span>
        {count !== undefined && <span className="nav-count">{count}</span>}
      </button>
    )
  }

  return (
    <div className="navigation">
      <nav className="icon-rail" aria-label="Sections">
        {(['Tasks', 'Calendar', 'Settings'] as const).map(label => (
          <button key={label} ref={label === 'Settings' ? settingsTrigger : undefined} type="button" aria-label={label} title={label}
            aria-current={section === label ? 'page' : undefined} disabled={busy}
            onClick={() => navigate(label === 'Settings' ? 'General' : label)}>
            <Icon name={label === 'Settings' ? 'settings' : label === 'Tasks' ? 'tasks' : 'calendar'}
              size={label === 'Settings' ? 20 : 23} />
          </button>
        ))}
      </nav>
      <nav id="sidebar" aria-label={section + ' views'}>
        {section === 'Tasks' ? (
          <>
            <div className="sidebar-title">
              <button type="button" aria-label="All tasks" title="All tasks" disabled={busy}
                aria-current={view === 'all' ? 'page' : undefined} onClick={() => selectView('all')}>Tasks</button>
              <Inactive icon="plus" label="Add list" />
            </div>
            {lists.length > 0 && <div className="sidebar-section-label">My lists</div>}
            {lists.map(list => item(list.name, getListIcon(list.name), view === `list:${list.id}`,
              () => selectView(`list:${list.id}`), counts.byList[list.id] ?? 0, String(list.id)))}
            <div className="sidebar-bottom">
              {item('Completed', 'checkCircle', view === 'completed', () => selectView('completed'))}
              {item('Trash', 'trash', view === 'trash', () => selectView('trash'))}
            </div>
          </>
        ) : (
          <>
            <h2 className="sidebar-title">{section}</h2>
            {page === 'Calendar' ? (
              <>
                {item('All tasks', 'calendar', calendarList === null, () => filterCalendar(null))}
                {lists.map(list => item(list.name, getListIcon(list.name), calendarList === list.id,
                  () => filterCalendar(list.id), undefined, String(list.id)))}
              </>
            ) : settingsTabs.map(([tab, icon]) => item(tab, icon, page === tab, () => navigate(tab)))}
          </>
        )}
      </nav>
    </div>
  )
}
