import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactEventHandler } from 'react'
import {
  applyTaskAction,
  createList,
  createTask,
  readSettings,
  readTasks,
  resolveDelete,
  sendCommand,
  fileSelectionError,
  sendFileCommand,
  updateSettings,
  type Clarification,
  type Candidate,
  type DeletePreview,
  type ServerSettings,
  type SettingsUpdate,
  type Snapshot,
  type TaskList,
  type Todo,
} from './api'
import { Settings } from './Settings'
import { Calendar } from './Calendar'
import { readPreferences, savePreferences, type Preferences } from './preferences.ts'
import { getMessages } from './i18n.ts'
import { Attachments } from './Attachments'
import { TaskIsland } from './TaskIsland'
import { TaskWorkspaceBody, TaskWorkspaceHeader } from './TaskWorkspace'
import { timeError } from './timeInput'
import { TaskNavigation, TopBar, type Page } from './TaskNavigation'
import { Icon } from './icons'
import { CreateListDialog, CreateTaskDialog, DeleteConfirmDialog, type TaskDraft } from './TaskDialogs'
import { useVoiceDictation } from './useVoiceDictation'
import {
  computeSidebarCounts,
  describeCandidate,
  formatHeaderDate,
  getListViewId,
  getLocalIsoDate,
  getLocalIsoTime,
  getLocalTimezone,
  selectTaskStream,
  viewIncludesTask,
  type NavView,
  type TaskFilter,
} from './taskViews'
import {
  buildClarifyContext,
  createLatestRequestGuard,
  formatRecoveryError,
  isReloadDisabled,
  localizeClientError,
  nextPendingClarify,
  restoreFocus,
  runLatestRefresh,
  shouldRestoreCommandFocus,
  type FocusableElement,
  type PendingClarify,
} from './uiGuards'

function findInboxList(lists: TaskList[]): TaskList | undefined {
  return (
    lists.find(list => list.id === 1 && list.name.trim().toLowerCase() === 'inbox') ??
    lists.find(list => list.name.trim().toLowerCase() === 'inbox')
  )
}

function makeEmptyDraft(listId: number, dueDate: string): TaskDraft {
  return {
    title: '',
    description: '',
    listId,
    dueDate,
    dueTime: '',
  }
}

export function AppShell() {
  const [data, setData] = useState<Snapshot>()
  const [todayIso, setTodayIso] = useState(() => getLocalIsoDate())
  const [loading, setLoading] = useState(true)
  const [savingTask, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const saving = savingTask || sending
  const [command, setCommand] = useState('')
  const [choices, setChoices] = useState<Clarification>()
  const commandInput = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [listName, setListName] = useState('')
  const [listError, setListError] = useState('')
  const [recent, setRecent] = useState<number>()
  const [collapsed, setCollapsed] = useState(false)
  const [view, setView] = useState<NavView>('all')
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all')
  const [openPopover, setOpenPopover] = useState<'search' | 'more' | 'filter' | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [todayCompletedOpen, setTodayCompletedOpen] = useState(true)
  const [pendingDelete, setPendingDelete] = useState<DeletePreview>()
  const [reviewTitle, setReviewTitle] = useState(false)
  const [hasUnconfirmedDraft, setHasUnconfirmedDraft] = useState(false)
  const [draft, setDraft] = useState<TaskDraft>(() => makeEmptyDraft(1, ''))
  const [settings, setSettings] = useState<ServerSettings>()
  const [page, setPage] = useState<Page>('Tasks')
  const [calendarWeek, setCalendarWeek] = useState<string>()
  const [calendarList, setCalendarList] = useState<number | null>(null)
  const [preferences, setPreferences] = useState(readPreferences)
  const lang = preferences.language
  const m = getMessages(lang)
  const [completion, setCompletion] = useState('')
  const settingsOpen = page !== 'Tasks' && page !== 'Calendar'
  const [settingsLoading, setSettingsLoading] = useState(false)
  const [settingsSaving, setSettingsSaving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [settingsNotice, setSettingsNotice] = useState('')

  const initializedView = useRef(false)
  const refreshGuard = useRef(createLatestRequestGuard())
  const settingsGuard = useRef(createLatestRequestGuard())
  const commandRef = useRef(command)
  commandRef.current = command
  const commandInFlightRef = useRef(false)
  const confirmDialog = useRef<HTMLDialogElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const completeTrigger = useRef<HTMLElement | null>(null)
  const addTaskButton = useRef<HTMLButtonElement>(null)
  const addListTrigger = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const workspace = useRef<HTMLElement>(null)
  const pendingFocus = useRef<'delete' | 'form' | 'complete' | 'command' | 'list' | 'heading' | null>(null)
  const pendingCreation = useRef<number | null>(null)
  const commandDeletePending = useRef(false)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const listDialog = useRef<HTMLDialogElement>(null)
  const listNameRef = useRef<HTMLInputElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const [previousPage, setPreviousPage] = useState<'Tasks' | 'Calendar'>('Tasks')
  const [pendingClarify, setPendingClarify] = useState<PendingClarify | null>(null)

  function preferredList(lists: TaskList[]) {
    return lists.find(list => list.id === preferences.defaultList) ?? findInboxList(lists)
  }

  function getDefaultListId(lists: TaskList[]): number {
    const activeListId = getListViewId(view)
    if (activeListId !== null && lists.some(list => list.id === activeListId)) {
      return activeListId
    }
    return preferredList(lists)?.id ?? lists[0]?.id ?? 1
  }

  function resetDraft(lists: TaskList[]) {
    setDraft(makeEmptyDraft(getDefaultListId(lists), ''))
    setHasUnconfirmedDraft(false)
    setFormError('')
  }

  function hint(text: string, error = false, keepClarify = false) {
    setFeedback(text ? { text, error } : undefined)
    if (!keepClarify) setPendingClarify(null)
  }

  function clearNotice() {
    setFeedback(undefined)
    setCompletion('')
    setChoices(undefined)
    setPendingClarify(null)
  }

  function focusCommandLater() {
    pendingFocus.current = 'command'
    window.requestAnimationFrame(() => {
      if (
        pendingFocus.current === 'command' &&
        commandInput.current &&
        !commandInput.current.hidden &&
        !formDialog.current?.open &&
        !listDialog.current?.open &&
        !confirmDialog.current?.open
      ) {
        pendingFocus.current = null
        commandInput.current.focus()
      }
    })
  }

  const lists = data?.lists ?? []
  const todos = data?.todos ?? []
  const counts = computeSidebarCounts(todos, lists)
  const defaultList = preferredList(lists)
  const defaultTasksView: NavView = defaultList ? `list:${defaultList.id}` : 'all'
  const activeListId = getListViewId(view)
  const activeList = activeListId !== null ? lists.find(list => list.id === activeListId) : undefined
  const calendarTarget = lists.find(list => list.id === calendarList)
  const inCalendar = page === 'Calendar' || (settingsOpen && previousPage === 'Calendar')
  const commandList = (inCalendar ? calendarTarget : activeList) ?? defaultList ?? lists[0]
  const mode = data?.mode ?? settings?.action_mode
  const aiPermissions = settings?.ai_permissions ?? 'limited'
  const busy = saving || loading || settingsSaving

  const voice = useVoiceDictation({
    busy,
    mode,
    sttReady: Boolean(settings?.stt_ready),
    speechLanguage: settings?.speech_language,
    commandListId: commandList?.id,
    lang,
    commandRef,
    hasPendingClarify: Boolean(pendingClarify),
    hasPendingDelete: Boolean(pendingDelete),
    isDialogOpen: () => Boolean(formDialog.current?.open || listDialog.current?.open || confirmDialog.current?.open),
    onStartClearNotice: clearNotice,
    onHint: hint,
    onTranscript: (combined, readyMessage) => {
      setCommand(combined)
      setCompletion(readyMessage)
    },
    onFocusCommand: focusCommandLater,
  })

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = preferences.theme
    document.documentElement.dataset.preset = preferences.preset
    document.documentElement.lang = preferences.language
    document.title = getMessages(preferences.language).appTitle
  }, [preferences.theme, preferences.preset, preferences.language])

  function selectView(nextView: NavView, highlightId?: number) {
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    else voice.clearCapturedListId()
    setOpenPopover(null)
    setTaskFilter('all')
    setPage('Tasks')
    setView(nextView)
    clearNotice()
    setRecent(highlightId)
  }

  function selectSearchResult(task: Todo) {
    const targetView: NavView = task.deleted_at
      ? 'trash'
      : task.status === 'done'
        ? 'completed'
        : `list:${task.list_id}`
    setSearchQuery('')
    selectView(targetView, task.id)
    window.requestAnimationFrame(() => headingRef.current?.focus())
  }

  async function refresh(
    expected?:
      | { id: number; listId: number; state: 'open' | 'done' | 'trash' }
      | { listId: number; listName: string },
  ): Promise<boolean> {
    return runLatestRefresh({
      guard: refreshGuard.current,
      load: readTasks,
      onStart: () => setError(''),
      onLoadingChange: setLoading,
      onData: snapshot => {
        setData(snapshot)
        if (!initializedView.current) {
          initializedView.current = true
          const initial = preferredList(snapshot.lists)
          if (initial) {
            setView(`list:${initial.id}`)
          }
        }
        if (pendingCreation.current && snapshot.todos.some(task => task.id === pendingCreation.current)) {
          pendingCreation.current = null
          if (formDialog.current) {
            formDialog.current.returnValue = ''
          }
          setHasUnconfirmedDraft(false)
          setFormError('')
          setDraft(makeEmptyDraft(getDefaultListId(snapshot.lists), ''))
        }
        if (expected) {
          if ('listName' in expected) {
            const verified = snapshot.lists.some(
              item => item.id === expected.listId && item.name === expected.listName,
            )
            if (!verified) {
              setError(m.status.snapshotMismatch)
              return false
            }
          } else {
            const task = snapshot.todos.find(item => item.id === expected.id)
            const verified =
              task?.list_id === expected.listId &&
              (expected.state === 'trash'
                ? task.deleted_at !== null
                : task.deleted_at === null && task.status === expected.state)
            if (!verified) {
              setError(m.status.snapshotMismatch)
              return false
            }
          }
        }
        return true
      },
      onError: () => {
        setError(m.status.snapshotUnverified)
      },
    })
  }

  async function loadServerSettings(surfaceError: boolean): Promise<void> {
    const requestId = settingsGuard.current.start()
    setSettingsLoading(true)
    if (surfaceError) setSettingsError('')
    try {
      const next = await readSettings()
      if (!settingsGuard.current.isLatest(requestId)) return
      setSettings(next)
      setSettingsError('')
    } catch (err) {
      if (!settingsGuard.current.isLatest(requestId)) return
      if (surfaceError) {
        setSettingsError(localizeClientError(err, m.settings.couldNotLoad, lang))
      }
    } finally {
      if (settingsGuard.current.isLatest(requestId)) {
        setSettingsLoading(false)
      }
    }
  }

  useEffect(() => {
    void refresh()
    void loadServerSettings(false)
  }, [])

  useEffect(() => {
    let timerId: number | undefined

    function syncDate() {
      const next = getLocalIsoDate()
      setTodayIso(prev => (prev === next ? prev : next))
    }

    function scheduleMidnight() {
      const now = new Date()
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1)
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime())
      timerId = window.setTimeout(() => {
        syncDate()
        scheduleMidnight()
      }, delay)
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        syncDate()
        window.clearTimeout(timerId)
        scheduleMidnight()
      }
    }

    scheduleMidnight()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (!pendingDelete || !confirmDialog.current) return
    confirmDialog.current.showModal()
    cancelButton.current?.focus()
  }, [pendingDelete])

  useEffect(() => {
    if (
      saving ||
      loading ||
      pendingDelete ||
      voice.voiceState !== 'idle' ||
      formDialog.current?.open ||
      listDialog.current?.open ||
      confirmDialog.current?.open
    ) {
      return
    }
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    if (target === 'command') {
      const active = document.activeElement
      const insideForm = Boolean(active && commandInput.current?.closest('form')?.contains(active))
      const isRoot = active === document.body || active === document.documentElement
      if (!shouldRestoreCommandFocus(active as FocusableElement | null, insideForm, isRoot)) {
        deleteTrigger.current = null
        completeTrigger.current = null
        return
      }
    }
    const trigger =
      target === 'delete'
        ? deleteTrigger.current
        : target === 'complete'
          ? completeTrigger.current
          : target === 'command'
            ? commandInput.current
            : target === 'list'
              ? addListTrigger.current
              : target === 'heading'
                ? headingRef.current
                : addTaskButton.current
    deleteTrigger.current = null
    completeTrigger.current = null
    restoreFocus(trigger, headingRef.current)
  }, [pendingDelete, saving, loading, view, voice.voiceState])

  function navigate(next: Page) {
    if (busy || pendingDelete) return
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    voice.clearCapturedListId()
    setOpenPopover(null)
    clearNotice()
    setSettingsError('')
    setSettingsNotice('')
    if (next !== 'Tasks' && next !== 'Calendar' && !settingsOpen) {
      setPreviousPage(page)
      void loadServerSettings(true)
    }
    if (page !== next) setCollapsed(false)
    if (next === 'Tasks' && page === 'Tasks') setView(defaultTasksView)
    workspace.current?.scrollTo(0, 0)
    setPage(next)
  }

  function changePreference(patch: Partial<Preferences>) {
    const next = { ...preferences, ...patch }
    setPreferences(next)
    if (patch.language && patch.language !== preferences.language) {
      clearNotice()
      setError('')
      setSettingsError('')
    }
    setSettingsNotice(savePreferences(next) ? '' : getMessages(next.language).settings.storageUnavailable)
  }

  async function saveServerSettings(patch: SettingsUpdate): Promise<boolean> {
    if (settingsSaving) return false
    const trigger = document.activeElement
    const requestId = settingsGuard.current.start()
    setFeedback(undefined)
    setPendingClarify(null)
    setSettingsLoading(false)
    setSettingsSaving(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      const updated = await updateSettings(patch)
      if (!settingsGuard.current.isLatest(requestId)) return false
      setSettings(updated)
      setData(current => current && { ...current, mode: updated.action_mode })
      const synced = await refresh()
      if (!settingsGuard.current.isLatest(requestId)) return false
      const baseMessage = patch.clear_api_key ? m.settings.keyRemoved : m.settings.savedOnServer
      setCompletion(baseMessage)
      setSettingsNotice(synced ? '' : m.settings.savedReloadHint(baseMessage))
      return true
    } catch (err) {
      if (!settingsGuard.current.isLatest(requestId)) return false
      setSettingsError(localizeClientError(err, m.settings.couldNotSave, lang))
      return false
    } finally {
      setSettingsSaving(false)
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
        else settingsTrigger.current?.focus()
      })
    }
  }

  useEffect(() => {
    if (!reviewTitle || !formDialog.current || formDialog.current.open) return
    formDialog.current.returnValue = ''
    formDialog.current.showModal()
    titleRef.current?.focus()
  }, [reviewTitle])

  function openListForm() {
    if (busy || pendingDelete) return
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    setOpenPopover(null)
    clearNotice()
    if (!listDialog.current) return
    setListName('')
    setListError('')
    listDialog.current.returnValue = ''
    listDialog.current.showModal()
    listNameRef.current?.focus()
  }

  function closeListForm() {
    if (saving) return
    listDialog.current?.close('')
  }

  const handleListNativeClose: ReactEventHandler<HTMLDialogElement> = event => {
    const created = event.currentTarget.returnValue === 'created'
    setListName('')
    setListError('')
    if (saving || loading) {
      pendingFocus.current = created ? 'heading' : 'list'
    } else {
      restoreFocus(created ? headingRef.current : addListTrigger.current, headingRef.current)
    }
  }

  async function submitList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const cleaned = listName.replace(/\s+/g, ' ').trim()
    if (!cleaned) {
      setListError(m.dialog.enterListName)
      listNameRef.current?.focus()
      return
    }
    if (Array.from(cleaned).length > 80) {
      setListError(m.dialog.listNameTooLong)
      listNameRef.current?.focus()
      return
    }
    const normalized = cleaned.normalize('NFC').toLocaleLowerCase()
    if (lists.some(item => item.name.normalize('NFC').toLocaleLowerCase() === normalized)) {
      setListError(m.dialog.duplicateListName)
      listNameRef.current?.focus()
      return
    }
    setSaving(true)
    setListError('')
    let refocusListInput = false
    try {
      const created = await createList(cleaned)
      const verified = await refresh({ listId: created.id, listName: created.name })
      pendingFocus.current = 'heading'
      listDialog.current?.close('created')
      if (verified) {
        setPage('Tasks')
        setView(`list:${created.id}`)
        setCompletion(m.status.listCreated)
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        pendingFocus.current = 'list'
        listDialog.current?.close('')
        const refreshed = await refresh()
        const message = formatRecoveryError(err, m.dialog.listSaveUncertain, lang)
        setError(refreshed ? message : m.status.reloadBeforeRetry(message))
      } else {
        const message = err instanceof Error && err.message === 'A list with this name already exists.'
          ? m.dialog.duplicateListName
          : err instanceof Error && err.message === 'Enter a single-line list name (up to 80 characters).'
            ? m.dialog.invalidListName
            : localizeClientError(err, m.dialog.couldNotCreateList, lang)
        setListError(message)
        refocusListInput = true
      }
    } finally {
      setSaving(false)
      if (refocusListInput) {
        window.requestAnimationFrame(() => listNameRef.current?.focus())
      }
    }
  }

  function openForm() {
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    setOpenPopover(null)
    clearNotice()
    if (!formDialog.current) return
    const currentLists = data?.lists ?? []
    pendingCreation.current = null
    if (hasUnconfirmedDraft) {
      setFormError(m.dialog.draftRestored)
    } else {
      setFormError('')
      setDraft(makeEmptyDraft(getDefaultListId(currentLists), ''))
    }
    formDialog.current.returnValue = ''
    formDialog.current.showModal()
    titleRef.current?.focus()
  }

  function closeForm() {
    if (saving) return
    formDialog.current?.close('')
  }

  const handleFormNativeClose: ReactEventHandler<HTMLDialogElement> = event => {
    setReviewTitle(false)
    if (event.currentTarget.returnValue !== 'unconfirmed') {
      resetDraft(data?.lists ?? [])
    }
    if (saving || loading) {
      pendingFocus.current = reviewTitle ? 'command' : 'form'
    } else {
      restoreFocus(reviewTitle ? commandInput.current : addTaskButton.current, headingRef.current)
    }
  }

  function updateDraft(patch: Partial<TaskDraft>) {
    setDraft(prev => ({ ...prev, ...patch }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const trimmedTitle = draft.title.trim()
    const trimmedDescription = draft.description.trim()
    const trimmedDate = draft.dueDate.trim()
    const time = draft.dueTime

    if (!trimmedTitle) {
      setFormError(m.dialog.enterTitle)
      titleRef.current?.focus()
      return
    }
    const invalidTime = timeError(time, Boolean(trimmedDate), lang)
    if (invalidTime) {
      setFormError(invalidTime)
      return
    }

    const currentLists = data?.lists ?? []
    const targetListId = currentLists.some(list => list.id === draft.listId)
      ? draft.listId
      : getDefaultListId(currentLists)

    setSaving(true)
    setFormError('')
    try {
      const result = await createTask(targetListId, {
        title: trimmedTitle,
        description: trimmedDescription || null,
        due_date: trimmedDate || null,
        due_time: time || null,
      })
      const verified = await refresh({ id: result.id, listId: result.list_id, state: 'open' })
      if (!verified) {
        pendingCreation.current = result.id
        setHasUnconfirmedDraft(true)
      } else {
        setHasUnconfirmedDraft(false)
      }
      if (reviewTitle) {
        setFiles([])
        setCommand('')
      }
      pendingFocus.current = reviewTitle ? 'command' : 'form'
      formDialog.current?.close(verified ? '' : 'unconfirmed')
      if (verified) {
        const createdTask: Todo = {
          id: result.id,
          list_id: result.list_id,
          title: trimmedTitle,
          description: trimmedDescription || null,
          due_date: trimmedDate || null,
          due_time: time || null,
          status: 'open',
          deleted_at: null,
          version: 1,
        }
        if (!viewIncludesTask(createdTask, view)) {
          setView(`list:${result.list_id}`)
        }
        setRecent(result.id)
        setCompletion(m.status.taskCreated)
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        setHasUnconfirmedDraft(true)
        pendingFocus.current = 'form'
        formDialog.current?.close('unconfirmed')
        await refresh()
        setError(m.dialog.saveUncertain)
      } else {
        setFormError(localizeClientError(err, m.dialog.couldNotSave, lang))
      }
    } finally {
      setSaving(false)
    }
  }

  async function recover(err: unknown, fallback: string) {
    const refreshed = await refresh()
    const message = formatRecoveryError(err, fallback, lang)
    setError(refreshed ? message : m.status.reloadBeforeRetry(message))
  }

  async function showCompletion(id: number, listId: number, unchanged: boolean): Promise<boolean> {
    if (!await refresh({ id, listId, state: 'done' })) return false
    setTodayCompletedOpen(true)
    setCompletion(unchanged ? m.status.taskAlreadyCompleted : m.status.taskCompleted)
    return true
  }

  function currentCandidate(choice: Candidate) {
    return todos.find(task => task.id === choice.id && task.list_id === commandList?.id &&
      task.version === choice.version && task.title === choice.title && !task.deleted_at)
  }

  function cancelChoices() {
    clearNotice()
    commandInput.current?.focus()
  }

  function islandError(message: string) {
    // A local error must not discard the question being answered.
    hint(message, true, true)
  }

  async function runCommand(choice?: Candidate) {
    if (busy || commandInFlightRef.current || voice.voiceState !== 'idle' || !commandList || pendingDelete) return
    if (!command.trim() && (!files.length || pendingClarify)) return
    commandInFlightRef.current = true
    const capturedId = voice.takeCapturedListId()
    const targetList = (capturedId !== null ? lists.find(item => item.id === capturedId) : undefined) ?? commandList
    const listId = targetList.id
    const submittedText = command.trim()
    const priorClarify = !choice ? pendingClarify : null
    const activeClarify = !choice ? buildClarifyContext(priorClarify, listId, submittedText) : undefined
    pendingFocus.current = 'command'
    try {
      if (files.length && mode !== 'live') {
        hint(m.status.switchLiveFiles, false, Boolean(priorClarify))
        return
      }
      if (files.length && hasUnconfirmedDraft) {
        hint(m.status.finishOpenDraft, false, Boolean(priorClarify))
        return
      }
      if (!choice && mode === 'live' && settings && !settings.llm_ready) {
        hint(m.status.configureLlm, false, Boolean(priorClarify))
        return
      }
      setSending(true)
      clearNotice()
      setError('')
      if (choice && (!choices?.action || !currentCandidate(choice))) {
        throw new Error(m.status.listChangedRetry)
      }
      const now = new Date()
      const localDate = getLocalIsoDate(now)
      const localTime = getLocalIsoTime(now)
      const localTimezone = getLocalTimezone()
      const result = choice && choices?.action
        ? await applyTaskAction(listId, choice.version, choices.action, choice.id)
        : files.length
          ? await sendFileCommand(listId, submittedText, files, localDate, activeClarify, lang, localTime, localTimezone)
          : await sendCommand(listId, submittedText, undefined, localDate, activeClarify, aiPermissions, localTime, localTimezone)
      if (result.kind === 'draft') {
        if (hasUnconfirmedDraft) {
          if (activeClarify && priorClarify) setPendingClarify(priorClarify)
          islandError(m.status.finishOpenDraft)
          return
        }
        setFormError('')
        setDraft({ ...makeEmptyDraft(listId, result.due_date ?? ''), title: result.title, dueTime: result.due_time ?? '' })
        setReviewTitle(true)
        return
      }
      if (result.kind === 'clarify') {
        setChoices(result)
        const uk = lang === 'uk' ||
          /[\u0400-\u04ff]/.test(submittedText) ||
          /[\u0400-\u04ff]/.test(activeClarify?.previous_command ?? '') ||
          (!submittedText && settings?.speech_language === 'uk')
        const clarifyMessages = getMessages(uk ? 'uk' : 'en').status
        const fallback = result.candidates.length
          ? clarifyMessages.clarifyCandidates
          : files.length
            ? clarifyMessages.clarifyFiles
            : clarifyMessages.clarifyGeneral
        const question = result.question ?? fallback
        const nextClarify = nextPendingClarify({
          mode,
          candidateCount: result.candidates.length,
          previous: activeClarify ? priorClarify : null,
          listId,
          submittedText,
          question,
        })
        if (nextClarify) {
          hint(question, false, true)
          setPendingClarify(nextClarify)
          setCommand('')
        } else {
          hint(question)
          if (activeClarify) setCommand('')
        }
        return
      }
      if (result.kind === 'preview') {
        const target = todos.find(task => task.id === result.id && task.list_id === listId)
        if (!target || target.deleted_at || target.title !== result.title ||
            (result.action === 'complete_todo' && target.status !== 'open')) {
          throw new TypeError('Unverified task preview.')
        }
        commandDeletePending.current = true
        setPendingDelete(result)
      } else if (result.kind === 'applied' && result.action === 'create_todo') {
        if (aiPermissions === 'limited') {
          throw new TypeError('Unverified task creation.')
        }
        if (await refresh({ id: result.id, listId, state: 'open' })) {
          setRecent(result.id)
          setCompletion(m.status.taskCreated)
          setCommand('')
        }
      } else if (result.kind === 'applied' && result.action === 'delete_todo') {
        if (aiPermissions !== 'full') {
          throw new TypeError('Unverified task deletion.')
        }
        if (await refresh({ id: result.id, listId, state: 'trash' })) {
          setRecent(result.id)
          setCommand('')
          setCompletion(m.status.taskMovedToTrash)
        }
      } else if (await showCompletion(result.id, listId, result.kind === 'unchanged')) {
        setRecent(result.id)
        setCommand('')
      }
    } catch (err) {
      if (activeClarify && priorClarify) setPendingClarify(priorClarify)
      if (files.length) {
        islandError(err instanceof TypeError
          ? m.status.fileUnverified
          : localizeClientError(err, m.status.fileFailed, lang))
        return
      }
      await refresh()
      islandError(formatRecoveryError(err, m.status.commandUncertain, lang))
    } finally {
      commandInFlightRef.current = false
      setSending(false)
    }
  }

  async function toggleComplete(task: Todo, trigger: HTMLElement) {
    if (saving || task.deleted_at) return
    const reopening = task.status === 'done'
    const action = reopening ? 'reopen_todo' : 'complete_todo'
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    completeTrigger.current = trigger
    pendingFocus.current = 'complete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, action, task.id)
      if ('action' in result && result.action !== action) {
        throw new TypeError('Unexpected action response.')
      }
      if (reopening) {
        if (await refresh({ id: task.id, listId: task.list_id, state: 'open' })) {
          const message = result.kind === 'unchanged' ? m.status.taskAlreadyActive : m.status.taskReopened
          setRecent(task.id)
          setCompletion(message)
        }
      } else {
        await showCompletion(task.id, task.list_id, result.kind === 'unchanged')
      }
    } catch (err) {
      await recover(err, reopening ? m.status.reopenUncertain : m.status.completeUncertain)
    } finally {
      setSaving(false)
    }
  }

  async function restoreTask(task: Todo, button: HTMLButtonElement) {
    if (saving || !task.deleted_at) return
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    deleteTrigger.current = button
    pendingFocus.current = 'delete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'restore_todo', task.id)
      if ('action' in result && result.action !== 'restore_todo') {
        throw new TypeError('Unexpected action response.')
      }
      deleteTrigger.current = null
      const expectedState = task.status === 'done' ? 'done' : 'open'
      if (await refresh({ id: task.id, listId: task.list_id, state: expectedState })) {
        const message = result.kind === 'unchanged' ? m.status.taskAlreadyRestored : m.status.taskRestored
        setRecent(task.id)
        setCompletion(message)
      }
    } catch (err) {
      await recover(err, m.status.restoreUncertain)
    } finally {
      setSaving(false)
    }
  }

  async function trashTask(task: Todo, button: HTMLButtonElement) {
    if (saving || task.deleted_at) return
    if (voice.voiceState !== 'idle') voice.cancelVoice(true)
    commandDeletePending.current = false
    deleteTrigger.current = button
    pendingFocus.current = 'delete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'trash_todo', task.id)
      if ('action' in result && result.action !== 'trash_todo') {
        throw new TypeError('Unexpected action response.')
      }
      deleteTrigger.current = null
      if (await refresh({ id: task.id, listId: task.list_id, state: 'trash' })) {
        setRecent(task.id)
        setCompletion(m.status.taskMovedToTrash)
      }
    } catch (err) {
      await recover(err, m.status.deleteUncertain)
    } finally {
      setSaving(false)
    }
  }

  async function finishDelete(accept: boolean) {
    const preview = pendingDelete
    if (!preview || saving) return
    const expectedAction = preview.action ?? 'delete_todo'
    const fromCommand = commandDeletePending.current
    commandDeletePending.current = false
    if (fromCommand) pendingFocus.current = 'command'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await resolveDelete(preview.token, accept, undefined, expectedAction)
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      if (!accept) {
        setCompletion(expectedAction === 'complete_todo' ? m.status.completeCancelled : m.status.deleteCancelled)
        return
      }
      if (
        !('action' in result) ||
        result.action !== expectedAction ||
        result.id !== preview.id ||
        result.list_id !== preview.list_id
      ) {
        throw new TypeError('Confirmation result did not match the preview.')
      }
      if (expectedAction === 'complete_todo') {
        const verified = await showCompletion(preview.id, preview.list_id, false)
        if (verified) {
          if (fromCommand) setCommand('')
          setRecent(preview.id)
        }
        return
      }
      deleteTrigger.current = null
      const verified = await refresh({ id: preview.id, listId: preview.list_id, state: 'trash' })
      if (verified) {
        if (fromCommand) setCommand('')
        setRecent(preview.id)
        setCompletion(m.status.taskMovedToTrash)
      }
    } catch (err) {
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      await recover(err, expectedAction === 'complete_todo' ? m.status.completeUncertain : m.status.deleteUncertain)
    } finally {
      setSaving(false)
    }
  }

  const inTrash = view === 'trash'
  const pendingDeleteTask = pendingDelete ? todos.find(task => task.id === pendingDelete.id) : undefined

  const archive = inTrash || view === 'completed'
  const heading = inTrash ? m.nav.trash : view === 'completed' ? m.nav.completed : activeList?.name ?? m.nav.myList
  const count = inTrash ? counts.trash : counts.completed
  const subtitle = archive
    ? (inTrash ? m.workspace.trashSubtitle(count) : m.workspace.completedSubtitle(count))
    : formatHeaderDate(todayIso, lang)
  const stream = page !== 'Tasks' || archive ? null : selectTaskStream(todos, view, todayIso, lang)
  const flatTasks = page === 'Tasks' && archive ? todos.filter(task => viewIncludesTask(task, view)) : null

  return (
    <div className={collapsed ? 'app collapsed' : 'app'} onKeyDown={event => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        formDialog.current?.open ||
        listDialog.current?.open ||
        confirmDialog.current?.open
      ) {
        return
      }
      if (openPopover) {
        event.preventDefault()
        setOpenPopover(null)
      } else if (choices?.candidates.length) {
        event.preventDefault()
        cancelChoices()
      } else if (voice.voiceState !== 'idle') {
        event.preventDefault()
        voice.cancelVoice()
      } else if (feedback) {
        event.preventDefault()
        clearNotice()
        commandInput.current?.focus()
      } else if (settingsOpen && !busy) {
        event.preventDefault()
        navigate(previousPage)
        settingsTrigger.current?.focus()
      }
    }}>
      <TopBar
        collapsed={collapsed}
        toggle={() => setCollapsed(!collapsed)}
        busy={busy}
        lists={lists}
        todos={todos}
        searchOpen={openPopover === 'search'}
        moreOpen={openPopover === 'more'}
        searchQuery={searchQuery}
        onSearchQuery={setSearchQuery}
        onToggleSearch={() => setOpenPopover(prev => (prev === 'search' ? null : 'search'))}
        onToggleMore={() => setOpenPopover(prev => (prev === 'more' ? null : 'more'))}
        onCloseMenus={() => setOpenPopover(null)}
        onSelectSearchResult={selectSearchResult}
        onRefresh={() => void refresh()}
        onOpenSettings={() => navigate('General')}
        lang={lang}
      >
        <TaskIsland inputRef={commandInput} cancelButtonRef={voice.cancelVoiceButton} stopButtonRef={voice.stopVoiceButton} text={command} listName={commandList?.name}
          busy={busy} mode={mode} sttReady={settings?.stt_ready}
          voiceState={voice.voiceState}
          recordingSeconds={voice.recordingSeconds}
          lang={lang}
          onEdit={text => {
            setCommand(text)
            if (!text.trim()) {
              voice.clearCapturedListId()
              if (pendingClarify && feedback?.text !== pendingClarify.question) {
                hint(pendingClarify.question, false, true)
              }
            }
            if (!pendingClarify) clearNotice()
          }}
          fileCount={files.length}
          clarifying={Boolean(pendingClarify)}
          sending={sending}
          details={(files.length > 0 || (feedback && voice.voiceState === 'idle')) ? (
            <>
              {files.length > 0 && (
                <Attachments files={files} live={mode === 'live'} busy={busy || voice.voiceState !== 'idle'} lang={lang}
                  remove={index => {
                    setFiles(files.filter((_, i) => i !== index))
                    clearNotice()
                    commandInput.current?.focus()
                  }} />
              )}
              {feedback && voice.voiceState === 'idle' && (
                <div className="island-note" role={feedback.error ? 'alert' : 'status'}>
                  <span className="island-note-text">{feedback.text}</span>
                  <button
                    type="button"
                    className="island-note-close"
                    aria-label={m.workspace.dismissMessage}
                    onClick={() => {
                      clearNotice()
                      commandInput.current?.focus()
                    }}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              )}
              {choices && choices.candidates.length > 0 && (
                <div className="command-choices" role="group" aria-label={m.workspace.chooseTask}>
                  {choices.candidates.map(candidate => {
                    const task = currentCandidate(candidate)
                    if (!task || !commandList) return <span key={candidate.id}>{m.workspace.taskChangedReload}</span>
                    return <button type="button" key={candidate.id} className="choice-button" disabled={busy}
                      onClick={() => void runCommand(candidate)}>
                      {choices.action === 'delete_todo' ? m.workspace.moveToTrash : m.workspace.complete} · {describeCandidate(task, commandList.name, todayIso, preferences.use24, lang)}
                    </button>
                  })}
                  <button type="button" className="choice-button" onClick={cancelChoices}>{m.workspace.cancel}</button>
                </div>
              )}
            </>
          ) : undefined}
          onAttach={selection => {
            clearNotice()
            const next = [...files, ...selection]
            const problem = fileSelectionError(next, lang)
            if (problem) islandError(problem)
            else setFiles(next)
            commandInput.current?.focus()
          }}
          onSendHint={() => {
            if (pendingClarify) return
            if (mode === 'live') hint(m.status.clickSendFiles)
            else hint(m.status.switchLiveFiles)
          }}
          onSend={() => void runCommand()}
          onStartVoice={() => void voice.startVoice()}
          onStopVoice={voice.stopVoice}
          onCancelVoice={() => voice.cancelVoice()} />
      </TopBar>
      <div className="shell-body">
        <TaskNavigation lists={lists} counts={counts} busy={busy} view={view}
          selectView={selectView} page={page} navigate={navigate} settingsTrigger={settingsTrigger}
          addListTrigger={addListTrigger} onOpenAddList={openListForm}
          calendarList={calendarTarget?.id ?? null} lang={lang} filterCalendar={id => {
            if (voice.voiceState !== 'idle') voice.cancelVoice(true)
            voice.clearCapturedListId()
            clearNotice()
            setCalendarList(id)
          }} />

        <main ref={workspace} className="workspace" data-view={page === 'Tasks' ? view : page}>
          <span className="sr-only" role="status">{loading && !sending ? m.workspace.loadingTasks : completion}</span>
          <div className="workspace-inner">
            {page === 'Tasks' && (
              <TaskWorkspaceHeader
                heading={heading}
                subtitle={subtitle}
                inTrash={inTrash}
                showFilter={!archive}
                filter={taskFilter}
                filterOpen={openPopover === 'filter'}
                canCreate={Boolean(lists.length) && !busy}
                lang={lang}
                headingRef={headingRef}
                addTaskButton={addTaskButton}
                onToggleFilter={() => setOpenPopover(prev => (prev === 'filter' ? null : 'filter'))}
                onCloseFilter={() => setOpenPopover(prev => (prev === 'filter' ? null : prev))}
                onChangeFilter={setTaskFilter}
                onOpenForm={openForm}
              />
            )}

            {error && (
              <div className="error-banner" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={isReloadDisabled(loading, saving)}
                  onClick={() => void refresh()}
                >
                  {m.workspace.reload}
                </button>
              </div>
            )}

            {page === 'Calendar' && <Calendar todos={todos} today={todayIso} anchor={calendarWeek} setAnchor={setCalendarWeek}
              listId={calendarTarget?.id ?? null} use24={preferences.use24} lang={lang} />}
            {settingsOpen && <Settings tab={page} settings={settings} busy={busy || voice.voiceState !== 'idle'}
              loading={settingsLoading} error={settingsError} notice={settingsNotice}
              lists={lists} defaultList={defaultList ?? lists[0]} preferences={preferences}
              onPreference={changePreference} onSave={saveServerSettings}
              onRetry={() => void loadServerSettings(true)} />}

            {data && (
              <TaskWorkspaceBody
                heading={heading}
                inTrash={inTrash}
                lists={lists}
                view={view}
                filter={taskFilter}
                todayIso={todayIso}
                use24={preferences.use24}
                busy={busy}
                recent={recent}
                lang={lang}
                stream={stream}
                flatTasks={flatTasks}
                todayCompletedOpen={todayCompletedOpen}
                onClearFilter={() => setTaskFilter('all')}
                onToggleTodayCompleted={() => setTodayCompletedOpen(prev => !prev)}
                onToggleComplete={toggleComplete}
                onRestore={restoreTask}
                onDelete={trashTask}
              />
            )}
          </div>
        </main>
      </div>

      <CreateTaskDialog
        dialogRef={formDialog}
        titleRef={titleRef}
        lists={lists}
        draft={draft}
        reviewTitle={reviewTitle}
        todayIso={todayIso}
        use24={preferences.use24}
        saving={saving}
        formError={formError}
        lang={lang}
        onDraftChange={updateDraft}
        onSubmit={submit}
        onClose={closeForm}
        onNativeClose={handleFormNativeClose}
      />

      <CreateListDialog
        dialogRef={listDialog}
        nameRef={listNameRef}
        name={listName}
        saving={saving}
        error={listError}
        lang={lang}
        onNameChange={value => {
          setListName(value)
          if (listError) setListError('')
        }}
        onSubmit={submitList}
        onClose={closeListForm}
        onNativeClose={handleListNativeClose}
      />

      <DeleteConfirmDialog
        dialogRef={confirmDialog}
        cancelButtonRef={cancelButton}
        preview={pendingDelete}
        task={pendingDeleteTask}
        todayIso={todayIso}
        use24={preferences.use24}
        saving={saving}
        lang={lang}
        onResolve={accept => void finishDelete(accept)}
      />
    </div>
  )
}
