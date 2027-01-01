import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactEventHandler } from 'react'
import {
  applyTaskAction,
  createTask,
  readSettings,
  readTasks,
  resolveDelete,
  sendCommand,
  fileSelectionError,
  sendFileCommand,
  transcribeAudio,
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
import { TaskRow } from './TaskRow'
import { timeError } from './timeInput'
import { TaskNavigation, TopBar, type Page } from './TaskNavigation'
import { Icon, type IconName } from './icons'
import { CreateTaskDialog, DeleteConfirmDialog, type TaskDraft } from './TaskDialogs'
import {
  MAX_AUDIO_BYTES,
  MAX_RECORDING_SECONDS,
  describeMicError,
  isVoiceSupported,
  appendTranscript,
  pickAudioMimeType,
  type VoiceState,
} from './voice'
import {
  computeSidebarCounts,
  describeCandidate,
  formatHeaderDate,
  getListViewId,
  getLocalIsoDate,
  selectTaskStream,
  viewIncludesTask,
  type NavView,
} from './taskViews'
import {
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

type NoticeAction = {
  label: string
  targetView: NavView
  highlightId: number
}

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

function EmptyState({
  icon,
  title,
}: {
  icon: IconName
  title: string
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} size={22} /></div>
      <h2>{title}</h2>
    </div>
  )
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
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const commandInput = useRef<HTMLInputElement>(null)
  const cancelVoiceButton = useRef<HTMLButtonElement>(null)
  const stopVoiceButton = useRef<HTMLButtonElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>()
  const [notice, setNotice] = useState('')
  const [noticeAction, setNoticeAction] = useState<NoticeAction | null>(null)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [recent, setRecent] = useState<number>()
  const [collapsed, setCollapsed] = useState(false)
  const [view, setView] = useState<NavView>('all')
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
  const voiceGuard = useRef(createLatestRequestGuard())
  const voiceStateRef = useRef<VoiceState>('idle')
  const voiceActiveRef = useRef(false)
  const commandRef = useRef(command)
  commandRef.current = command
  const commandInFlightRef = useRef(false)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const voiceAbortRef = useRef<AbortController | null>(null)
  const voiceTimerRef = useRef<number | null>(null)
  const voiceListIdRef = useRef<number | null>(null)
  const confirmDialog = useRef<HTMLDialogElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const completeTrigger = useRef<HTMLInputElement | null>(null)
  const addTaskButton = useRef<HTMLButtonElement>(null)
  const statusActionRef = useRef<HTMLButtonElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const workspace = useRef<HTMLElement>(null)
  const pendingFocus = useRef<'delete' | 'form' | 'complete' | 'command' | null>(null)
  const pendingCreation = useRef<number | null>(null)
  const commandDeletePending = useRef(false)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const formDialog = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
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
    setNotice('')
    setCompletion('')
    setNoticeAction(null)
    setChoices(undefined)
    setPendingClarify(null)
  }

  function stopStreamTracks(stream: MediaStream | null) {
    if (!stream) return
    for (const track of stream.getTracks()) {
      try {
        track.onended = null
        track.stop()
      } catch {
        // Ignore browser errors when stopping already-ended tracks.
      }
    }
  }

  function clearVoiceTimer() {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current)
      voiceTimerRef.current = null
    }
  }

  function stopVoiceHardware() {
    clearVoiceTimer()
    const recorder = mediaRecorderRef.current
    mediaRecorderRef.current = null
    if (recorder) {
      recorder.ondataavailable = null
      recorder.onstop = null
      recorder.onerror = null
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          // Ignore stop errors if the recorder already stopped.
        }
      }
    }
    stopStreamTracks(mediaStreamRef.current)
    mediaStreamRef.current = null
  }

  function focusCommandLater() {
    pendingFocus.current = 'command'
    window.requestAnimationFrame(() => {
      if (
        pendingFocus.current === 'command' &&
        commandInput.current &&
        !commandInput.current.hidden &&
        !formDialog.current?.open &&
        !confirmDialog.current?.open
      ) {
        pendingFocus.current = null
        commandInput.current.focus()
      }
    })
  }

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = preferences.theme
    document.documentElement.dataset.preset = preferences.preset
    document.documentElement.lang = preferences.language
    document.title = getMessages(preferences.language).appTitle
  }, [preferences.theme, preferences.preset, preferences.language])

  function setVoicePhase(next: VoiceState) {
    voiceStateRef.current = next
    setVoiceState(next)
  }

  function cancelVoice(silent = false) {
    const previousState = voiceStateRef.current
    voiceActiveRef.current = false
    voiceGuard.current.start()
    voiceListIdRef.current = null
    voiceAbortRef.current?.abort()
    voiceAbortRef.current = null
    stopVoiceHardware()
    setVoicePhase('idle')
    setRecordingSeconds(0)
    if (!silent && previousState !== 'idle') {
      focusCommandLater()
    }
  }

  function selectView(nextView: NavView, highlightId?: number) {
    if (voiceState !== 'idle') cancelVoice(true)
    else voiceListIdRef.current = null
    setPage('Tasks')
    setView(nextView)
    clearNotice()
    setRecent(highlightId)
  }

  async function refresh(
    expected?: { id: number; listId: number; state: 'open' | 'done' | 'trash' },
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
    const cleanup = () => {
      voiceActiveRef.current = false
      voiceGuard.current.start()
      voiceAbortRef.current?.abort()
      voiceAbortRef.current = null
      stopVoiceHardware()
    }
    window.addEventListener('pagehide', cleanup)
    return () => {
      window.removeEventListener('pagehide', cleanup)
      cleanup()
    }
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
    if (voiceState === 'recording') {
      stopVoiceButton.current?.focus()
    } else if (voiceState === 'requesting' || voiceState === 'transcribing') {
      cancelVoiceButton.current?.focus()
    }
  }, [voiceState])

  useEffect(() => {
    if (voiceState === 'idle') return
    function onWindowKeyDown(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        formDialog.current?.open ||
        confirmDialog.current?.open
      ) {
        return
      }
      event.preventDefault()
      cancelVoice()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [voiceState])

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
      voiceState !== 'idle' ||
      formDialog.current?.open ||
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
          : target === 'command' ? commandInput.current : addTaskButton.current
    deleteTrigger.current = null
    completeTrigger.current = null
    restoreFocus(trigger, statusActionRef.current ?? headingRef.current)
  }, [pendingDelete, saving, loading, view, voiceState])

  function navigate(next: Page) {
    if (busy || pendingDelete) return
    if (voiceState !== 'idle') cancelVoice(true)
    voiceListIdRef.current = null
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
      const message = synced ? baseMessage : m.settings.savedReloadHint(baseMessage)
      setSettingsNotice(message)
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

  function openForm() {
    if (voiceState !== 'idle') cancelVoice(true)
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
        if (reviewTitle && page === 'Tasks') setCompletion(m.status.taskCreated)
        else if (settingsOpen || reviewTitle) hint(m.status.taskCreated)
        else setNotice(m.status.taskCreated)
        setNoticeAction(reviewTitle || settingsOpen || page === 'Tasks' ? null : {
          label: m.status.viewInTasks, targetView: `list:${result.list_id}`, highlightId: result.id,
        })
      }
    } catch (err) {
      if (err instanceof TypeError || err instanceof SyntaxError) {
        setHasUnconfirmedDraft(true)
        pendingFocus.current = 'form'
        formDialog.current?.close('unconfirmed')
        setNotice(m.dialog.saveUncertain)
        setNoticeAction(null)
        await refresh()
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
    // A local microphone error must not discard the question being answered.
    hint(message, true, true)
  }

  async function startVoice() {
    if (busy || voiceActiveRef.current || voiceState !== 'idle' || !commandList || pendingDelete) return
    if (!pendingClarify) clearNotice()
    if (mode === 'mock') {
      hint(m.status.dictationOffDemo)
      return
    }
    if (mode !== 'live' || !settings?.stt_ready) {
      hint(m.status.configureStt)
      return
    }
    if (!isVoiceSupported()) {
      islandError(m.status.voiceUnsupported)
      focusCommandLater()
      return
    }

    voiceActiveRef.current = true
    const requestId = voiceGuard.current.start()
    const capturedListId = commandList.id
    voiceListIdRef.current = capturedListId
    setVoicePhase('requesting')
    setRecordingSeconds(0)

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      if (!voiceGuard.current.isLatest(requestId)) return
      voiceActiveRef.current = false
      voiceListIdRef.current = null
      setVoicePhase('idle')
      islandError(describeMicError(err, lang))
      focusCommandLater()
      return
    }

    if (!voiceGuard.current.isLatest(requestId)) {
      stopStreamTracks(stream)
      return
    }

    mediaStreamRef.current = stream
    const preferredMime = pickAudioMimeType(
      typeof MediaRecorder.isTypeSupported === 'function'
        ? mime => MediaRecorder.isTypeSupported(mime)
        : undefined,
    )

    let recorder: MediaRecorder
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream)
    } catch (err) {
      stopStreamTracks(stream)
      mediaStreamRef.current = null
      voiceActiveRef.current = false
      voiceListIdRef.current = null
      setVoicePhase('idle')
      islandError(describeMicError(err, lang))
      focusCommandLater()
      return
    }

    const chunks: Blob[] = []
    mediaRecorderRef.current = recorder

    recorder.ondataavailable = event => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data)
      }
    }

    recorder.onerror = () => {
      if (!voiceGuard.current.isLatest(requestId)) return
      stopVoiceHardware()
      voiceActiveRef.current = false
      voiceListIdRef.current = null
      setVoicePhase('idle')
      setRecordingSeconds(0)
      islandError(m.status.recordingFailed)
      focusCommandLater()
    }

    recorder.onstop = () => {
      if (!voiceGuard.current.isLatest(requestId) || mediaRecorderRef.current !== recorder) return
      clearVoiceTimer()
      stopStreamTracks(mediaStreamRef.current)
      mediaStreamRef.current = null
      mediaRecorderRef.current = null

      const blobType = recorder.mimeType || preferredMime || 'audio/webm'
      const audioBlob = new Blob(chunks, { type: blobType })
      setRecordingSeconds(0)
      if (audioBlob.size === 0) {
        voiceActiveRef.current = false
        voiceListIdRef.current = null
        setVoicePhase('idle')
        islandError(m.status.noSpeech)
        focusCommandLater()
        return
      }
      if (audioBlob.size > MAX_AUDIO_BYTES) {
        voiceActiveRef.current = false
        voiceListIdRef.current = null
        setVoicePhase('idle')
        islandError(m.status.audioTooLarge)
        focusCommandLater()
        return
      }

      const abortController = new AbortController()
      voiceAbortRef.current = abortController
      setVoicePhase('transcribing')

      const speechLang = settings?.speech_language && settings.speech_language !== 'auto'
        ? settings.speech_language
        : undefined

      void (async () => {
        try {
          const transcript = await transcribeAudio(audioBlob, {
            language: speechLang,
            signal: abortController.signal,
          })
          if (!voiceGuard.current.isLatest(requestId)) return
          if (!transcript.trim()) throw new Error(m.status.noSpeech)
          const combined = appendTranscript(commandRef.current, transcript)
          if (combined === null) throw new Error(m.status.transcriptTooLong)
          setCommand(combined)
          setCompletion(m.status.transcriptReady)
          setNoticeAction(null)
        } catch (err) {
          if (!voiceGuard.current.isLatest(requestId)) return
          voiceListIdRef.current = null
          if (err instanceof DOMException && err.name === 'AbortError') return
          islandError(
            err instanceof TypeError && err.message === 'Request timed out.'
              ? m.status.sttTimedOut
              : localizeClientError(err, m.status.sttFailed, lang),
          )
        } finally {
          if (voiceAbortRef.current === abortController) {
            voiceAbortRef.current = null
          }
          if (voiceGuard.current.isLatest(requestId)) {
            voiceActiveRef.current = false
            setVoicePhase('idle')
            focusCommandLater()
          }
        }
      })()
    }

    try {
      recorder.start()
    } catch (err) {
      stopVoiceHardware()
      voiceActiveRef.current = false
      voiceListIdRef.current = null
      setVoicePhase('idle')
      islandError(describeMicError(err, lang))
      focusCommandLater()
      return
    }

    for (const track of stream.getTracks()) {
      const handleUnexpectedEnd = () => {
        if (!voiceGuard.current.isLatest(requestId) || mediaRecorderRef.current !== recorder) return
        stopVoiceHardware()
        voiceActiveRef.current = false
        voiceListIdRef.current = null
        setVoicePhase('idle')
        setRecordingSeconds(0)
        islandError(m.status.micDisconnected)
        focusCommandLater()
      }
      if (track.readyState === 'ended') {
        handleUnexpectedEnd()
        return
      }
      track.onended = handleUnexpectedEnd
    }

    setVoicePhase('recording')
    setRecordingSeconds(0)
    const startedAt = Date.now()
    voiceTimerRef.current = window.setInterval(() => {
      if (!voiceGuard.current.isLatest(requestId)) {
        clearVoiceTimer()
        return
      }
      const elapsed = Math.floor((Date.now() - startedAt) / 1000)
      setRecordingSeconds(elapsed)
      if (elapsed >= MAX_RECORDING_SECONDS) {
        stopVoice()
      }
    }, 500)
  }

  function stopVoice() {
    clearVoiceTimer()
    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop()
      } catch {
        cancelVoice()
      }
    }
  }

  async function runCommand(choice?: Candidate) {
    if (busy || commandInFlightRef.current || voiceState !== 'idle' || !commandList || pendingDelete) return
    if (!command.trim() && (!files.length || pendingClarify)) return
    commandInFlightRef.current = true
    const capturedId = voiceListIdRef.current
    const targetList = (capturedId !== null ? lists.find(item => item.id === capturedId) : undefined) ?? commandList
    const listId = targetList.id
    const submittedText = command.trim()
    const activeClarify = !choice && mode === 'live' && pendingClarify && pendingClarify.listId === listId
      ? { previous_command: pendingClarify.previousCommand, question: pendingClarify.question }
      : undefined
    voiceListIdRef.current = null
    setSending(true)
    clearNotice()
    setError('')
    pendingFocus.current = 'command'
    try {
      if (files.length && mode !== 'live') {
        hint(m.status.switchLiveFiles)
        return
      }
      if (files.length && hasUnconfirmedDraft) {
        hint(m.status.finishOpenDraft)
        return
      }
      if (!choice && mode === 'live' && settings && !settings.llm_ready) {
        hint(m.status.configureLlm)
        return
      }
      if (choice && (!choices?.action || !currentCandidate(choice))) {
        throw new Error(m.status.listChangedRetry)
      }
      const localDate = getLocalIsoDate()
      const result = choice && choices?.action
        ? await applyTaskAction(listId, choice.version, choices.action, choice.id)
        : files.length ? await sendFileCommand(listId, submittedText, files, localDate, activeClarify, lang)
        : await sendCommand(listId, submittedText, undefined, localDate, activeClarify)
      if (result.kind === 'draft') {
        if (hasUnconfirmedDraft) {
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
          hadActiveClarify: Boolean(activeClarify),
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
        if (!target || target.deleted_at || target.title !== result.title) {
          throw new TypeError('Unverified delete preview.')
        }
        commandDeletePending.current = true
        setPendingDelete(result)
      } else if (result.kind === 'applied' && result.action === 'create_todo') {
        if (mode === 'live') {
          throw new TypeError('Unverified task creation.')
        }
        if (await refresh({ id: result.id, listId, state: 'open' })) {
          setRecent(result.id)
          hint(m.status.taskCreated)
          setCommand('')
        }
      } else if (await showCompletion(result.id, listId, result.kind === 'unchanged')) {
        setCommand('')
      }
    } catch (err) {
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

  async function complete(task: Todo, checkbox: HTMLInputElement) {
    if (saving || task.status !== 'open' || task.deleted_at) return
    if (voiceState !== 'idle') cancelVoice(true)
    completeTrigger.current = checkbox
    pendingFocus.current = 'complete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'complete_todo', task.id)
      if ('action' in result && result.action !== 'complete_todo') {
        throw new TypeError('Unexpected action response.')
      }
      await showCompletion(task.id, task.list_id, result.kind === 'unchanged')
    } catch (err) {
      await recover(err, m.status.completeUncertain)
    } finally {
      setSaving(false)
    }
  }

  async function startDelete(task: Todo, button: HTMLButtonElement) {
    if (saving || task.deleted_at) return
    if (voiceState !== 'idle') cancelVoice(true)
    commandDeletePending.current = false
    deleteTrigger.current = button
    pendingFocus.current = 'delete'
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await applyTaskAction(task.list_id, task.version, 'delete_todo', task.id)
      if (result.kind !== 'preview' || result.title !== task.title) {
        throw new TypeError('Preview did not match the selected task.')
      }
      setPendingDelete(result)
    } catch (err) {
      await recover(err, m.status.deleteVerifyFailed)
    } finally {
      setSaving(false)
    }
  }

  async function finishDelete(accept: boolean) {
    const preview = pendingDelete
    if (!preview || saving) return
    const fromCommand = commandDeletePending.current
    commandDeletePending.current = false
    setSaving(true)
    clearNotice()
    setError('')
    try {
      const result = await resolveDelete(preview.token, accept)
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      if (!accept) {
        setNotice(m.status.deleteCancelled)
        return
      }
      if (
        !('action' in result) ||
        result.action !== 'delete_todo' ||
        result.id !== preview.id ||
        result.list_id !== preview.list_id
      ) {
        throw new TypeError('Delete result did not match the preview.')
      }
      deleteTrigger.current = null
      const verified = await refresh({ id: preview.id, listId: preview.list_id, state: 'trash' })
      if (verified) {
        if (fromCommand) setCommand('')
        setRecent(preview.id)
        setNotice(m.status.taskMovedToTrash)
        setNoticeAction({
          label: m.status.viewInTrash,
          targetView: 'trash',
          highlightId: preview.id,
        })
      }
    } catch (err) {
      confirmDialog.current?.close()
      setPendingDelete(undefined)
      await recover(err, m.status.deleteUncertain)
    } finally {
      setSaving(false)
    }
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
  const busy = saving || loading || settingsSaving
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

  function taskRows(tasks: Todo[]) {
    return tasks.map(task => (
      <TaskRow
        key={task.id}
        task={task}
        list={lists.find(list => list.id === task.list_id)}
        view={view}
        todayIso={todayIso}
        use24={preferences.use24}
        busy={busy}
        recent={recent === task.id}
        lang={lang}
        onComplete={complete}
        onDelete={startDelete}
      />
    ))
  }

  return (
    <div data-theme={preferences.theme} data-preset={preferences.preset} className={collapsed ? 'app collapsed' : 'app'} onKeyDown={event => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        formDialog.current?.open ||
        confirmDialog.current?.open
      ) {
        return
      }
      if (choices?.candidates.length) {
        event.preventDefault()
        cancelChoices()
      } else if (voiceState !== 'idle') {
        event.preventDefault()
        cancelVoice()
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
      <TopBar collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} lang={lang}>
        <TaskIsland inputRef={commandInput} cancelButtonRef={cancelVoiceButton} stopButtonRef={stopVoiceButton} text={command} listName={commandList?.name}
          busy={busy} mode={mode} sttReady={settings?.stt_ready}
          voiceState={voiceState}
          recordingSeconds={recordingSeconds}
          lang={lang}
          onEdit={text => {
            setCommand(text)
            if (!text.trim()) {
              voiceListIdRef.current = null
              if (pendingClarify && feedback?.text !== pendingClarify.question) {
                hint(pendingClarify.question, false, true)
              }
            }
            if (!pendingClarify) clearNotice()
          }}
          fileCount={files.length}
          clarifying={Boolean(pendingClarify)}
          sending={sending}
          details={(files.length > 0 || (feedback && voiceState === 'idle')) ? (
            <>
              {files.length > 0 && (
                <Attachments files={files} live={mode === 'live'} busy={busy || voiceState !== 'idle'} lang={lang}
                  remove={index => {
                    setFiles(files.filter((_, i) => i !== index))
                    clearNotice()
                    commandInput.current?.focus()
                  }} />
              )}
              {feedback && voiceState === 'idle' && (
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
                    return <button type="button" key={candidate.id} className="status-action" disabled={busy}
                      onClick={() => void runCommand(candidate)}>
                      {choices.action === 'delete_todo' ? m.workspace.moveToTrash : m.workspace.complete} · {describeCandidate(task, commandList.name, todayIso, preferences.use24, lang)}
                    </button>
                  })}
                  <button type="button" className="status-action" onClick={cancelChoices}>{m.workspace.cancel}</button>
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
          onStartVoice={() => void startVoice()}
          onStopVoice={stopVoice}
          onCancelVoice={() => cancelVoice()} />
      </TopBar>
      <div className="shell-body">
        <TaskNavigation lists={lists} counts={counts} busy={busy} view={view}
          selectView={selectView} page={page} navigate={navigate} settingsTrigger={settingsTrigger}
          calendarList={calendarTarget?.id ?? null} lang={lang} filterCalendar={id => {
            if (voiceState !== 'idle') cancelVoice(true)
            voiceListIdRef.current = null
            clearNotice()
            setCalendarList(id)
          }} />

        <main ref={workspace} className="workspace" data-view={page === 'Tasks' ? view : page}>
          <span className="sr-only" role="status">{loading && !sending ? m.workspace.loadingTasks : completion}</span>
          <div className="workspace-inner">
            {page === 'Tasks' && <header className="workspace-header">
              <div className="workspace-title-block">
                <h1 ref={headingRef} tabIndex={-1}>
                  {heading}
                </h1>
                <p className="workspace-subtitle">{subtitle}</p>
              </div>
              {!inTrash && (
                <button disabled aria-label={m.workspace.filter} title={m.workspace.filterUnavailable} className="filter">
                  <Icon name="filter" size={19} />
                </button>
              )}
              {!inTrash && (
                <button
                  ref={addTaskButton}
                  type="button"
                  className="primary-button add-task-button"
                  onClick={openForm}
                  disabled={!lists.length || busy}
                >
                  <Icon name="plus" size={16} />
                  {m.workspace.addTask}
                </button>
              )}
            </header>}

            <div className="status-bar" role="status" aria-live="polite">
              <span>{settingsOpen || feedback ? '' : notice}</span>
              {noticeAction && !settingsOpen && (
                <button
                  type="button"
                  ref={statusActionRef}
                  className="status-action"
                  disabled={busy}
                  onClick={() => {
                    const action = noticeAction
                    selectView(action.targetView, action.highlightId)
                    headingRef.current?.focus()
                  }}
                >
                  {noticeAction.label}
                  <Icon name="chevronRight" size={13} />
                </button>
              )}
            </div>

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
            {settingsOpen && <Settings tab={page} settings={settings} busy={busy || voiceState !== 'idle'}
              loading={settingsLoading} error={settingsError} notice={settingsNotice}
              lists={lists} defaultList={defaultList ?? lists[0]} preferences={preferences}
              onPreference={changePreference} onSave={saveServerSettings}
              onRetry={() => void loadServerSettings(true)} />}

            {data && stream && (
              <>
                <section className="task-section dated" aria-label={m.workspace.today}>
                  <div className="columns">
                    <h2 className="columns-title">{m.workspace.today} <span className="section-count">{stream.today.length}</span></h2>
                    <span className="columns-col">{m.workspace.listCol}</span>
                    <span className="columns-col">{m.workspace.dueTimeCol}</span>
                  </div>
                  {stream.today.length
                    ? <ul className="task-list">{taskRows(stream.today)}</ul>
                    : <p className="workspace-subtitle">
                        {stream.completedToday.length ? m.workspace.noOpenToday : m.workspace.nothingToday}
                      </p>}
                </section>

                {stream.upcoming.map(group => (
                  <section key={group.date} className="task-section dated future" aria-label={group.label}>
                    <h2 className="group-header">{group.label}</h2>
                    <ul className="task-list">{taskRows(group.tasks)}</ul>
                  </section>
                ))}

                {stream.overdue.length > 0 && (
                  <section className="task-section" aria-label={m.workspace.overdue}>
                    <h2 className="group-header">{m.workspace.overdue}</h2>
                    <ul className="task-list">{taskRows(stream.overdue)}</ul>
                  </section>
                )}
                {stream.undated.length > 0 && (
                  <section className="task-section" aria-label={m.workspace.noDueDate}>
                    <h2 className="group-header">{m.workspace.noDueDate}</h2>
                    <ul className="task-list">{taskRows(stream.undated)}</ul>
                  </section>
                )}
                {stream.completedToday.length > 0 && (
                  <section className="task-section dated" aria-label={m.workspace.completedTodayAria}>
                    <button type="button" className="section-toggle group-header"
                      aria-expanded={todayCompletedOpen} aria-controls="today-completed-list"
                      onClick={() => setTodayCompletedOpen(prev => !prev)}>
                      <Icon name={todayCompletedOpen ? 'chevronDown' : 'chevronRight'} size={15} />
                      {m.workspace.completedToday}
                      <span className="section-count">{stream.completedToday.length}</span>
                    </button>
                    <ul id="today-completed-list" className="task-list" hidden={!todayCompletedOpen}>
                      {taskRows(stream.completedToday)}
                    </ul>
                  </section>
                )}
              </>
            )}

            {data && flatTasks && (
              <section className="task-section" aria-label={heading}>
                <div className={`columns${inTrash ? ' is-trash' : ''}`}>
                  <div className="columns-title">
                    <span>{heading}</span>
                    <span className="section-count">{flatTasks.length}</span>
                  </div>
                  <span className="columns-col">{m.workspace.listCol}</span>
                  <span className="columns-col">{m.workspace.dueCol}</span>
                  {!inTrash && <span aria-hidden="true" />}
                </div>
                {flatTasks.length > 0 ? (
                  <ul className="task-list">
                    {taskRows(flatTasks)}
                  </ul>
                ) : (
                  <EmptyState
                    icon={inTrash ? 'trash' : 'checkCircle'}
                    title={inTrash ? m.workspace.trashEmpty : m.workspace.noCompleted}
                  />
                )}
              </section>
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
