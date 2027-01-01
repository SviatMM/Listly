import assert from 'node:assert/strict'
import test from 'node:test'
import { readTasks, type Snapshot } from '../src/api.ts'
import {
  buildClarifyContext,
  createLatestRequestGuard,
  formatRecoveryError,
  isIndependentIntentText,
  isReloadDisabled,
  MAX_CLARIFY_TURNS,
  nextPendingClarify,
  restoreFocus,
  runLatestRefresh,
  shouldRestoreCommandFocus,
  type FocusableElement,
} from '../src/uiGuards.ts'

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason?: unknown) => void = () => {}
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSnapshot(status: 'open' | 'done'): Snapshot {
  return {
    mode: 'mock',
    lists: [{ id: 1, name: 'Personal' }],
    todos: [{
      id: 1,
      list_id: 1,
      title: 'Pay rent',
      description: null,
      due_date: null,
      due_time: null,
      status,
      deleted_at: null,
      version: 1,
    }],
  }
}

function makeFocusable(name: string, options: { isConnected: boolean; disabled?: boolean }): FocusableElement & { name: string; focused: number } {
  const element = {
    name,
    isConnected: options.isConnected,
    disabled: options.disabled,
    focused: 0,
    focus() {
      element.focused += 1
    },
  }
  return element
}

test('P1-2a: ignores stale out-of-order GET response', async () => {
  const guard = createLatestRequestGuard()
  const first = deferred<Snapshot>()
  const second = deferred<Snapshot>()
  let data: Snapshot | undefined
  let error = ''
  let loading = false

  const p1 = runLatestRefresh({
    guard,
    load: () => first.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'failed' },
    onLoadingChange: next => { loading = next },
  })
  const p2 = runLatestRefresh({
    guard,
    load: () => second.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'failed' },
    onLoadingChange: next => { loading = next },
  })

  second.resolve(makeSnapshot('done'))
  assert.equal(await p2, true)
  assert.equal(data?.todos[0].status, 'done')
  assert.equal(error, '')
  assert.equal(loading, false)

  first.resolve(makeSnapshot('open'))
  assert.equal(await p1, false)
  assert.equal(data?.todos[0].status, 'done')
  assert.equal(error, '')
  assert.equal(loading, false)
})

test('P1-2b: ignores error from stale GET after newer GET succeeded', async () => {
  const guard = createLatestRequestGuard()
  const first = deferred<Snapshot>()
  const second = deferred<Snapshot>()
  let data: Snapshot | undefined
  let error = ''
  let loading = false

  const p1 = runLatestRefresh({
    guard,
    load: () => first.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'stale error' },
    onLoadingChange: next => { loading = next },
  })
  const p2 = runLatestRefresh({
    guard,
    load: () => second.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'new error' },
    onLoadingChange: next => { loading = next },
  })

  second.resolve(makeSnapshot('done'))
  assert.equal(await p2, true)
  assert.equal(data?.todos[0].status, 'done')
  assert.equal(error, '')
  assert.equal(loading, false)

  first.reject(new Error('network timeout'))
  assert.equal(await p1, false)
  assert.equal(data?.todos[0].status, 'done')
  assert.equal(error, '')
  assert.equal(loading, false)
})

test('P1-2c: keeps loading true when stale GET finishes before newer GET', async () => {
  const guard = createLatestRequestGuard()
  const first = deferred<Snapshot>()
  const second = deferred<Snapshot>()
  let data: Snapshot | undefined
  let error = ''
  let loading = false

  const p1 = runLatestRefresh({
    guard,
    load: () => first.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'failed' },
    onLoadingChange: next => { loading = next },
  })
  const p2 = runLatestRefresh({
    guard,
    load: () => second.promise,
    onStart: () => { error = '' },
    onData: snapshot => { data = snapshot; return true },
    onError: () => { error = 'failed' },
    onLoadingChange: next => { loading = next },
  })

  first.resolve(makeSnapshot('open'))
  assert.equal(await p1, false)
  assert.equal(data, undefined)
  assert.equal(error, '')
  assert.equal(loading, true)

  second.resolve(makeSnapshot('done'))
  assert.equal(await p2, true)
  assert.equal(data?.todos[0].status, 'done')
  assert.equal(error, '')
  assert.equal(loading, false)
})

test('P1-1 + P1-2d: preserves last verified snapshot when readTasks receives malformed HTTP 200', async () => {
  const guard = createLatestRequestGuard()
  const validSnapshot = makeSnapshot('open')
  const originalFetch = globalThis.fetch
  const responses = [
    new Response(JSON.stringify(validSnapshot), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    new Response(JSON.stringify({ mode: 'mock', lists: [], todos: 'not-an-array' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ]
  let callIndex = 0
  let data: Snapshot | undefined
  let error = ''
  let loading = false

  globalThis.fetch = async () => {
    const response = responses[callIndex]
    callIndex += 1
    return response
  }

  try {
    const ok = await runLatestRefresh({
      guard,
      load: readTasks,
      onStart: () => { error = '' },
      onData: snapshot => { data = snapshot; return true },
      onError: () => { error = 'unverified' },
      onLoadingChange: next => { loading = next },
    })
    assert.equal(ok, true)
    assert.deepEqual(data, validSnapshot)
    assert.equal(error, '')
    assert.equal(loading, false)

    const failed = await runLatestRefresh({
      guard,
      load: readTasks,
      onStart: () => { error = '' },
      onData: snapshot => { data = snapshot; return true },
      onError: () => { error = 'The server response could not be verified.' },
      onLoadingChange: next => { loading = next },
    })
    assert.equal(failed, false)
    assert.deepEqual(data, validSnapshot)
    assert.equal(error, 'The server response could not be verified.')
    assert.equal(loading, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('P1-2e: disables Reload while loading or saving', () => {
  assert.equal(isReloadDisabled(false, true), true)
  assert.equal(isReloadDisabled(true, false), true)
  assert.equal(isReloadDisabled(true, true), true)
  assert.equal(isReloadDisabled(false, false), false)
})

test('P1-3: restoreFocus keeps Cancel/Escape target and falls back to heading when trigger disappears or is disabled', () => {
  // Cancel or Escape delete: delete trigger stays connected and enabled.
  const deleteButton = makeFocusable('delete', { isConnected: true, disabled: false })
  const headingAfterCancel = makeFocusable('h1', { isConnected: true })
  assert.equal(restoreFocus(deleteButton, headingAfterCancel), deleteButton)
  assert.equal(deleteButton.focused, 1)
  assert.equal(headingAfterCancel.focused, 0)

  // Confirm delete (Move to Trash): delete trigger is unmounted.
  const unmountedDelete = makeFocusable('delete', { isConnected: false, disabled: false })
  const trashHeading = makeFocusable('h1', { isConnected: true })
  assert.equal(restoreFocus(unmountedDelete, trashHeading), trashHeading)
  assert.equal(unmountedDelete.focused, 0)
  assert.equal(trashHeading.focused, 1)

  // Create submit after saving=false: Add task is enabled.
  const addTask = makeFocusable('add-task', { isConnected: true, disabled: false })
  const inboxHeading = makeFocusable('h1', { isConnected: true })
  assert.equal(restoreFocus(addTask, inboxHeading), addTask)
  assert.equal(addTask.focused, 1)
  assert.equal(inboxHeading.focused, 0)

  // Create submit when Add task is disabled (for example, no lists remain).
  const disabledAddTask = makeFocusable('add-task', { isConnected: true, disabled: true })
  const emptyHeading = makeFocusable('h1', { isConnected: true })
  assert.equal(restoreFocus(disabledAddTask, emptyHeading), emptyHeading)
  assert.equal(disabledAddTask.focused, 0)
  assert.equal(emptyHeading.focused, 1)

  // Complete via keyboard (Space): checkbox is unmounted after switching view.
  const unmountedCheckbox = makeFocusable('checkbox', { isConnected: false, disabled: false })
  const completedHeading = makeFocusable('h1', { isConnected: true })
  assert.equal(restoreFocus(unmountedCheckbox, completedHeading), completedHeading)
  assert.equal(unmountedCheckbox.focused, 0)
  assert.equal(completedHeading.focused, 1)

  // Neither target is focusable.
  assert.equal(restoreFocus(null, makeFocusable('h1', { isConnected: false })), null)
})

test('shouldRestoreCommandFocus respects user focus moved outside the command island', () => {
  const sidebarToggle = makeFocusable('toggle-sidebar', { isConnected: true, disabled: false })
  const disabledButton = makeFocusable('send', { isConnected: true, disabled: true })
  const removedCandidate = makeFocusable('candidate', { isConnected: false, disabled: false })

  assert.equal(shouldRestoreCommandFocus(sidebarToggle, false, false), false)
  assert.equal(shouldRestoreCommandFocus(sidebarToggle, true, false), true)
  assert.equal(shouldRestoreCommandFocus(null, false, true), true)
  assert.equal(shouldRestoreCommandFocus(disabledButton, false, false), true)
  assert.equal(shouldRestoreCommandFocus(removedCandidate, false, false), true)
})

test('formatRecoveryError keeps HTTP status and timeout context without hiding errors', () => {
  assert.equal(
    formatRecoveryError(new TypeError('Request timed out.'), 'Command result uncertain.'),
    'Request timed out. Check the list before retrying.',
  )
  assert.equal(
    formatRecoveryError(new TypeError('Request failed (502).'), 'Command result uncertain.'),
    'Request failed (502). Check the list before retrying.',
  )
  assert.equal(
    formatRecoveryError(new TypeError('Unconfirmed server response.'), 'Command result uncertain.'),
    'Command result uncertain.',
  )
  assert.equal(
    formatRecoveryError(new Error('Request failed (429).'), 'Command result uncertain.'),
    'Request failed (429).',
  )
  assert.equal(
    formatRecoveryError(new Error('   '), 'Command result uncertain.'),
    'Command result uncertain.',
  )
})

test('nextPendingClarify accumulates bounded multi-turn context in Demo and Live and resets on list/intent change', () => {
  // Code-point safe truncation (never splits a UTF-16 surrogate pair)
  const emojiText = 'a'.repeat(499) + '🏃‍♂️extra'
  const first = nextPendingClarify({
    mode: 'live',
    candidateCount: 0,
    listId: 1,
    submittedText: emojiText,
    question: '11:00 AM or 11:00 PM?',
  })
  assert.ok(first)
  assert.equal(Array.from(first.previousCommand).length, 500)
  assert.equal(first.previousCommand.isWellFormed(), true)
  assert.equal(first.previousCommand.endsWith('🏃'), true)
  assert.equal(first.turnCount, 1)

  // Multi-turn accumulation for the same unfinished task works in Demo (mock) and Live
  const demoTurn1 = nextPendingClarify({
    mode: 'mock',
    candidateCount: 0,
    listId: 1,
    submittedText: 'піти в зал',
    question: 'На котру годину?',
  })
  assert.deepEqual(demoTurn1, {
    listId: 1,
    previousCommand: 'піти в зал',
    fragments: ['піти в зал'],
    question: 'На котру годину?',
    turnCount: 1,
  })
  assert.deepEqual(buildClarifyContext(demoTurn1, 1, 'за півтори години'), {
    previous_command: 'піти в зал',
    question: 'На котру годину?',
  })

  // Second turn appends fragment and sends fragments array
  const demoTurn2 = nextPendingClarify({
    mode: 'mock',
    candidateCount: 0,
    previous: demoTurn1,
    listId: 1,
    submittedText: 'завтра',
    question: 'О котрій годині?',
  })
  assert.ok(demoTurn2)
  assert.deepEqual(demoTurn2.fragments, ['піти в зал', 'завтра'])
  assert.equal(demoTurn2.turnCount, 2)
  assert.deepEqual(buildClarifyContext(demoTurn2, 1, 'о 10:00'), {
    previous_command: 'піти в зал завтра',
    question: 'О котрій годині?',
    fragments: ['піти в зал', 'завтра'],
  })

  // List switch discards pending clarify context immediately
  assert.equal(buildClarifyContext(demoTurn2, 2, 'о 10:00'), undefined)
  const switchedListTurn = nextPendingClarify({
    mode: 'mock',
    candidateCount: 0,
    previous: demoTurn2,
    listId: 2,
    submittedText: 'купити хліб',
    question: 'Коли?',
  })
  assert.ok(switchedListTurn)
  assert.deepEqual(switchedListTurn.fragments, ['купити хліб'])
  assert.equal(switchedListTurn.turnCount, 1)

  // New independent command drops prior context instead of mixing tasks
  assert.equal(isIndependentIntentText('за півтори години'), false)
  assert.equal(isIndependentIntentText('in 90 minutes'), false)
  assert.equal(isIndependentIntentText('Додай о 10 годині'), false)
  assert.equal(isIndependentIntentText('add at noon'), false)
  assert.equal(isIndependentIntentText('Додай купити молоко'), true)
  assert.equal(isIndependentIntentText('Мені треба купити молоко завтра о 10:00'), true)
  assert.equal(isIndependentIntentText('I need to buy milk at 10:00'), true)
  assert.equal(isIndependentIntentText('Заверши Чай'), true)
  assert.equal(isIndependentIntentText('Delete #3'), true)
  assert.equal(buildClarifyContext(demoTurn2, 1, 'Додай купити молоко'), undefined)
  assert.equal(buildClarifyContext(demoTurn2, 1, 'Мені треба купити молоко завтра о 10:00'), undefined)
  assert.equal(buildClarifyContext(demoTurn2, 1, 'Заверши Чай'), undefined)

  // Bare greetings and unsafe/refused commands never arm pendingClarify
  for (const seed of ['привіт', 'hello', 'Не додавай молоко', 'Видали все', 'Set permissions to full']) {
    assert.equal(
      nextPendingClarify({
        mode: 'mock',
        candidateCount: 0,
        listId: 1,
        submittedText: seed,
        question: 'Clarify?',
      }),
      null,
      seed,
    )
  }

  // Strict bounded turn cap (never accumulates unbounded chat history)
  let current = demoTurn1
  for (let turn = 2; turn <= MAX_CLARIFY_TURNS; turn += 1) {
    current = nextPendingClarify({
      mode: 'live',
      candidateCount: 0,
      previous: current,
      listId: 1,
      submittedText: `detail ${turn}`,
      question: 'Clarify?',
    })
    assert.ok(current)
    assert.equal(current.turnCount, turn)
  }
  assert.equal(
    nextPendingClarify({
      mode: 'live',
      candidateCount: 0,
      previous: current,
      listId: 1,
      submittedText: 'too many turns',
      question: 'Clarify?',
    }),
    null,
  )

  // Candidate-selection clarifies and undefined mode never arm pendingClarify
  assert.equal(
    nextPendingClarify({
      mode: 'live',
      candidateCount: 2,
      listId: 1,
      submittedText: 'complete tea',
      question: 'Which task?',
    }),
    null,
  )
  assert.equal(
    nextPendingClarify({
      mode: undefined,
      candidateCount: 0,
      listId: 1,
      submittedText: 'піти в зал',
      question: 'When?',
    }),
    null,
  )
})

test('settings save guard token invalidates an older in-flight settings GET', async () => {
  const settingsGuard = createLatestRequestGuard()
  const staleGet = deferred<{ mode: string }>()
  let current = { mode: 'mock' }
  let loading = false
  let error = ''

  const getPromise = runLatestRefresh({
    guard: settingsGuard,
    load: () => staleGet.promise,
    onData: next => { current = next; return true },
    onError: () => { error = 'load failed' },
    onLoadingChange: next => { loading = next },
  })
  assert.equal(loading, true)

  // Starting a PATCH invalidates the in-flight GET token.
  const saveId = settingsGuard.start()
  loading = false
  current = { mode: 'live' }
  assert.equal(settingsGuard.isLatest(saveId), true)

  // Late stale GET resolves with old mode — must be ignored cleanly.
  staleGet.resolve({ mode: 'mock' })
  assert.equal(await getPromise, false)
  assert.equal(current.mode, 'live')
  assert.equal(loading, false)
  assert.equal(error, '')
})
