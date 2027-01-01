import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import type { TaskList, Todo } from './api'
import { getMessages } from './i18n.ts'
import { getListIcon, Icon, type IconName } from './icons'
import type { InterfaceLanguage } from './preferences'
import { searchTasks, type NavView, type SidebarCounts } from './taskViews'

export function TopBar({
  children,
  collapsed,
  toggle,
  busy,
  lists,
  todos,
  searchOpen,
  moreOpen,
  searchQuery,
  onSearchQuery,
  onToggleSearch,
  onToggleMore,
  onCloseMenus,
  onSelectSearchResult,
  onRefresh,
  onOpenSettings,
  lang = 'en',
}: {
  children: ReactNode
  collapsed: boolean
  toggle: () => void
  busy: boolean
  lists: TaskList[]
  todos: Todo[]
  searchOpen: boolean
  moreOpen: boolean
  searchQuery: string
  onSearchQuery: (value: string) => void
  onToggleSearch: () => void
  onToggleMore: () => void
  onCloseMenus: () => void
  onSelectSearchResult: (task: Todo) => void
  onRefresh: () => void
  onOpenSettings: () => void
  lang?: InterfaceLanguage
}) {
  const m = getMessages(lang)
  const t = m.nav
  const toolsRef = useRef<HTMLDivElement>(null)
  const searchBtnRef = useRef<HTMLButtonElement>(null)
  const moreBtnRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (searchOpen) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus())
    }
  }, [searchOpen])

  useEffect(() => {
    if (!searchOpen && !moreOpen) return
    function onPointerDown(event: PointerEvent) {
      if (!toolsRef.current?.contains(event.target as Node)) onCloseMenus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [searchOpen, moreOpen, onCloseMenus])

  const matches = searchOpen ? searchTasks(todos, searchQuery) : []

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
      <div
        ref={toolsRef}
        className="window-tools topbar-actions"
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          if (searchOpen) {
            event.preventDefault()
            event.stopPropagation()
            onCloseMenus()
            searchBtnRef.current?.focus()
          } else if (moreOpen) {
            event.preventDefault()
            event.stopPropagation()
            onCloseMenus()
            moreBtnRef.current?.focus()
          }
        }}
      >
        <button
          ref={searchBtnRef}
          type="button"
          aria-label={t.search}
          title={t.search}
          aria-expanded={searchOpen}
          className={searchOpen ? 'is-active' : undefined}
          onClick={onToggleSearch}
        >
          <Icon name="search" size={20} />
        </button>
        <button
          ref={moreBtnRef}
          type="button"
          aria-label={t.moreOptions}
          title={t.moreOptions}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          className={moreOpen ? 'is-active' : undefined}
          onClick={onToggleMore}
        >
          <Icon name="more" size={20} />
        </button>

        {searchOpen && (
          <div className="search-popover" role="search" aria-label={t.search}>
            <div className="search-field">
              <Icon name="search" size={15} />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                aria-label={t.searchPlaceholder}
                placeholder={t.searchPlaceholder}
                maxLength={200}
                autoComplete="off"
                onChange={event => onSearchQuery(event.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="search-clear"
                  aria-label={t.searchClear}
                  onClick={() => {
                    onSearchQuery('')
                    searchInputRef.current?.focus()
                  }}
                >
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
            {searchQuery.trim() && (
              matches.length > 0 ? (
                <ul className="search-results" aria-label={t.searchResultsAria}>
                  {matches.slice(0, 20).map(task => {
                    const listName = lists.find(l => l.id === task.list_id)?.name ?? m.row.unknownList
                    const badge = task.deleted_at ? t.trash : task.status === 'done' ? t.completed : listName
                    return (
                      <li key={task.id}>
                        <button
                          type="button"
                          className="search-result-item"
                          onClick={() => {
                            onSelectSearchResult(task)
                          }}
                        >
                          <span className="search-result-main">
                            <span className="search-result-title">{task.title}</span>
                            {task.description && (
                              <span className="search-result-desc">{task.description}</span>
                            )}
                          </span>
                          <span className="search-result-meta">{badge}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="search-empty">{t.searchEmpty}</p>
              )
            )}
          </div>
        )}

        {moreOpen && (
          <div className="popover-menu topbar-menu" role="menu" aria-label={t.moreOptions}>
            <button
              type="button"
              role="menuitem"
              className="popover-menu-item"
              disabled={busy}
              onClick={() => {
                onCloseMenus()
                onRefresh()
              }}
            >
              <Icon name="restore" size={15} />
              <span>{t.moreRefresh}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="popover-menu-item"
              disabled={busy}
              onClick={() => {
                onCloseMenus()
                onOpenSettings()
              }}
            >
              <Icon name="settings" size={15} />
              <span>{t.moreSettings}</span>
            </button>
          </div>
        )}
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
