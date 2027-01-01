import type { ReactNode, RefObject } from 'react'
import type { TaskList } from './api'
import { getMessages } from './i18n.ts'
import { getListIcon, Icon, type IconName } from './icons'
import type { InterfaceLanguage } from './preferences'
import type { NavView, SidebarCounts } from './taskViews'

function Inactive({ icon, label, title }: { icon: IconName; label: string; title: string }) {
  return (
    <button type="button" disabled aria-label={label} title={title}>
      <Icon name={icon} size={20} />
    </button>
  )
}

export function TopBar({ children, collapsed, toggle, lang = 'en' }: {
  children: ReactNode
  collapsed: boolean
  toggle: () => void
  lang?: InterfaceLanguage
}) {
  const t = getMessages(lang).nav
  return (
    <header className="topbar">
      <div className="window-tools">
        <button type="button" aria-label={t.toggleSidebar} aria-expanded={!collapsed}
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
        <Inactive icon="search" label={t.search} title={t.unavailableSuffix(t.search)} />
        <Inactive icon="more" label={t.moreOptions} title={t.unavailableSuffix(t.moreOptions)} />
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
  lists, counts, busy, view, selectView, page, navigate, settingsTrigger, addListTrigger, onOpenAddList,
  calendarList, filterCalendar, lang = 'en',
}: {
  lists: TaskList[]
  counts: SidebarCounts
  busy: boolean
  view: NavView
  selectView: (next: NavView) => void
  page: Page
  navigate: (next: Page) => void
  settingsTrigger: RefObject<HTMLButtonElement | null>
  addListTrigger: RefObject<HTMLButtonElement | null>
  onOpenAddList: () => void
  calendarList: number | null
  filterCalendar: (id: number | null) => void
  lang?: InterfaceLanguage
}) {
  const t = getMessages(lang).nav
  const section = page === 'Tasks' || page === 'Calendar' ? page : 'Settings'
  const sectionTitle = section === 'Tasks' ? t.tasks : section === 'Calendar' ? t.calendar : t.settings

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
      <nav className="icon-rail" aria-label={t.sections}>
        {([
          ['Tasks', t.tasks],
          ['Calendar', t.calendar],
          ['Settings', t.settings],
        ] as const).map(([key, label]) => (
          <button key={key} ref={key === 'Settings' ? settingsTrigger : undefined} type="button" aria-label={label} title={label}
            aria-current={section === key ? 'page' : undefined} disabled={busy}
            onClick={() => navigate(key === 'Settings' ? 'General' : key)}>
            <Icon name={key === 'Settings' ? 'settings' : key === 'Tasks' ? 'tasks' : 'calendar'}
              size={key === 'Settings' ? 20 : 23} />
            <span className="mobile-label">{label}</span>
          </button>
        ))}
      </nav>
      <nav id="sidebar" data-section={section} aria-label={t.viewsAria(section)}>
        {section === 'Tasks' ? (
          <>
            <div className="sidebar-title">
              <button type="button" aria-label={t.allTasks} title={t.allTasks} disabled={busy}
                aria-current={view === 'all' ? 'page' : undefined} onClick={() => selectView('all')}>
                <span className="desktop-label">{t.tasks}</span>
                <span className="mobile-label">{t.all}</span>
              </button>
              <button
                ref={addListTrigger}
                type="button"
                className="add-list-button"
                aria-label={t.addList}
                title={t.addList}
                disabled={busy}
                onClick={onOpenAddList}
              >
                <Icon name="plus" size={20} />
              </button>
            </div>
            {lists.length > 0 && <div className="sidebar-section-label">{t.myLists}</div>}
            {lists.map(list => item(list.name, getListIcon(list.name), view === `list:${list.id}`,
              () => selectView(`list:${list.id}`), counts.byList[list.id] ?? 0, String(list.id)))}
            <div className="sidebar-bottom">
              {item(t.completed, 'checkCircle', view === 'completed', () => selectView('completed'), undefined, 'completed')}
              {item(t.trash, 'trash', view === 'trash', () => selectView('trash'), undefined, 'trash')}
            </div>
          </>
        ) : (
          <>
            <h2 className="sidebar-title">{sectionTitle}</h2>
            {page === 'Calendar' ? (
              <>
                {item(t.allTasks, 'calendar', calendarList === null, () => filterCalendar(null), undefined, 'all')}
                {lists.map(list => item(list.name, getListIcon(list.name), calendarList === list.id,
                  () => filterCalendar(list.id), undefined, String(list.id)))}
              </>
            ) : settingsTabs.map(([tab, icon]) => item(t.settingsTabs[tab], icon, page === tab, () => navigate(tab), undefined, tab))}
          </>
        )}
      </nav>
    </div>
  )
}
