import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { applyTaskAction, createList, createTask, resolveDelete, sendCommand, fileSelectionError, sendFileCommand } from '../src/api.ts'

const originalFetch = globalThis.fetch
const originalFileReader = globalThis.FileReader
afterEach(() => {
  globalThis.fetch = originalFetch
  globalThis.FileReader = originalFileReader
})

const candidate = { id: 8, version: 2, title: 'Report' }
const clarify = { kind: 'clarify', action: 'complete_todo', candidates: [candidate] }

it('sends only the scoped text and preserves the candidate version', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/commands')
    assert.equal(options?.method, 'POST')
    assert.deepEqual(JSON.parse(String(options?.body)), { list_id: 2, text: 'complete report' })
    return Response.json(clarify)
  }
  assert.deepEqual(await sendCommand(2, 'complete report'), clarify)
})

it('forwards local_time, local_timezone, and multi-turn clarify fragments when provided', async () => {
  let captured: Record<string, unknown> | undefined
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/commands')
    captured = JSON.parse(String(options?.body))
    return Response.json({ kind: 'draft', list_id: 1, title: 'піти в зал', due_date: '2027-01-01', due_time: '00:45' })
  }
  const res = await sendCommand(
    1,
    'за півтори години',
    undefined,
    '2026-12-31',
    { previous_command: 'піти в зал', question: 'На котру годину?', fragments: ['піти в зал', 'сьогодні'] },
    'limited',
    '23:15',
    'Europe/Kyiv',
  )
  assert.deepEqual(res, { kind: 'draft', list_id: 1, title: 'піти в зал', due_date: '2027-01-01', due_time: '00:45' })
  assert.deepEqual(captured, {
    list_id: 1,
    text: 'за півтори години',
    local_date: '2026-12-31',
    local_time: '23:15',
    local_timezone: 'Europe/Kyiv',
    clarify_context: {
      previous_command: 'піти в зал',
      question: 'На котру годину?',
      fragments: ['піти в зал', 'сьогодні'],
    },
  })
})

it('enforces client-side permission gates on command responses, previews, and recovery actions', async () => {
  const deletePreview = { kind: 'preview', action: 'delete_todo', list_id: 2, id: 8, title: 'Report', token: 'preview-token' }
  const completePreview = { kind: 'preview', action: 'complete_todo', list_id: 2, id: 8, title: 'Report', token: 'complete-token' }
  globalThis.fetch = async () => Response.json(deletePreview)
  assert.deepEqual(await sendCommand(2, 'delete report'), deletePreview)
  globalThis.fetch = async () => Response.json(completePreview)
  assert.deepEqual(await sendCommand(2, 'complete report'), completePreview)

  // Default (limited) rejects ANY direct applied mutation from /api/commands
  for (const applied of [
    { kind: 'applied', action: 'create_todo', id: 8, list_id: 2 },
    { kind: 'applied', action: 'complete_todo', id: 8, list_id: 2 },
    { kind: 'applied', action: 'delete_todo', id: 8, list_id: 2 },
  ]) {
    globalThis.fetch = async () => Response.json(applied)
    await assert.rejects(sendCommand(2, 'command'), TypeError)
    await assert.rejects(sendCommand(2, 'command', undefined, undefined, undefined, 'limited'), TypeError)
  }

  // Standard accepts create_todo and complete_todo, but rejects immediate delete_todo
  for (const action of ['create_todo', 'complete_todo'] as const) {
    const ok = { kind: 'applied', action, id: 8, list_id: 2 }
    globalThis.fetch = async () => Response.json(ok)
    assert.deepEqual(await sendCommand(2, 'command', undefined, undefined, undefined, 'standard'), ok)
  }
  globalThis.fetch = async () => Response.json({ kind: 'applied', action: 'delete_todo', id: 8, list_id: 2 })
  await assert.rejects(sendCommand(2, 'delete report', undefined, undefined, undefined, 'standard'), TypeError)

  // Full accepts direct delete_todo too, but NEVER accepts non-command actions
  const fullDelete = { kind: 'applied', action: 'delete_todo', id: 8, list_id: 2 }
  globalThis.fetch = async () => Response.json(fullDelete)
  assert.deepEqual(await sendCommand(2, 'delete report', undefined, undefined, undefined, 'full'), fullDelete)
  for (const badAction of ['reopen_todo', 'restore_todo', 'trash_todo', 'hard_delete', 'set_permissions']) {
    globalThis.fetch = async () => Response.json({ kind: 'applied', action: badAction, id: 8, list_id: 2 })
    await assert.rejects(sendCommand(2, 'command', undefined, undefined, undefined, 'full'), TypeError)
  }

  for (const result of [
    { ...deletePreview, token: '' }, { ...deletePreview, token: '   ' }, { ...deletePreview, title: '   ' },
    { ...deletePreview, list_id: 1 }, { ...deletePreview, action: 'restore_todo' },
    { ...deletePreview, action: 'create_todo' },
    { kind: 'applied', action: 'create_todo', id: true, list_id: 2 },
    { ...clarify, candidates: [{ ...candidate, version: '1' }] },
    { ...clarify, candidates: [candidate, { ...candidate, version: 3 }] },
    { ...clarify, action: 'clear_all' },
    { kind: 'clarify', action: 'drop_all', candidates: [] },
    { kind: 'unchanged', id: 8, action: 'delete_todo' },
    { kind: 'unchanged', id: 8, list_id: 99 },
  ]) {
    globalThis.fetch = async () => Response.json(result)
    await assert.rejects(sendCommand(2, 'delete report', undefined, undefined, undefined, 'full'), TypeError)
  }

  // Recovery & manual row actions (reopen_todo, restore_todo, trash_todo) validate exact action/id/list_id
  for (const action of ['reopen_todo', 'restore_todo', 'trash_todo'] as const) {
    const applied = { kind: 'applied', action, list_id: 2, id: 8 }
    globalThis.fetch = async () => Response.json(applied)
    assert.deepEqual(await applyTaskAction(2, 3, action, 8), applied)
    const unchanged = { kind: 'unchanged', id: 8 }
    globalThis.fetch = async () => Response.json(unchanged)
    assert.deepEqual(await applyTaskAction(2, 3, action, 8), unchanged)
    globalThis.fetch = async () => Response.json({ kind: 'applied', action: 'delete_todo', list_id: 2, id: 8 })
    await assert.rejects(applyTaskAction(2, 3, action, 8), TypeError)
  }

  // Confirmation resolution enforces expectedAction parity (cannot swap complete <-> delete)
  globalThis.fetch = async () => Response.json({ kind: 'applied', action: 'complete_todo', list_id: 2, id: 8 })
  assert.deepEqual(
    await resolveDelete('tok', true, undefined, 'complete_todo'),
    { kind: 'applied', action: 'complete_todo', list_id: 2, id: 8 },
  )
  await assert.rejects(resolveDelete('tok', true, undefined, 'delete_todo'), TypeError)
})

it('passes on a server conflict without automatically retrying the command', async () => {
  let requests = 0
  globalThis.fetch = async () => {
    requests++
    return Response.json({ code: 'conflict', message: 'Task changed.' }, { status: 409 })
  }
  await assert.rejects(sendCommand(2, 'complete #8'), /Task changed/)
  assert.equal(requests, 1)
})

it('surfaces non-empty status errors on empty 429 JSON and non-JSON 502/504 responses', async () => {
  globalThis.fetch = async () => Response.json({ code: 'rate_limit', message: '' }, { status: 429 })
  await assert.rejects(sendCommand(1, 'add Tea'), { name: 'Error', message: 'Request failed (429).' })

  globalThis.fetch = async () => new Response('<html>502 Bad Gateway</html>', {
    status: 502,
    headers: { 'Content-Type': 'text/html' },
  })
  await assert.rejects(sendCommand(1, 'add Tea'), { name: 'TypeError', message: 'Request failed (502).' })

  globalThis.fetch = async () => new Response('', { status: 504 })
  await assert.rejects(sendCommand(1, 'add Tea'), { name: 'TypeError', message: 'Request failed (504).' })
})

it('aborts hung command requests after timeout without auto-retrying', async () => {
  let requests = 0
  globalThis.fetch = async (_url, init) => {
    requests++
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  }
  await assert.rejects(sendCommand(1, 'add Tea', 20), { name: 'TypeError', message: 'Request timed out.' })
  assert.equal(requests, 1)
})

function stalledBodyFetch(status: number, state: { requests: number; aborted: boolean }) {
  return async (_url: string | URL | Request, init?: RequestInit) => {
    state.requests += 1
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'))
        init?.signal?.addEventListener('abort', () => {
          state.aborted = true
          controller.error(new DOMException('Aborted', 'AbortError'))
        })
      },
    }), { status, headers: { 'Content-Type': 'application/json' } })
  }
}

it('aborts stalled POST response bodies after 200 and error headers without auto-retrying', async () => {
  const cases: Array<[string, number, () => Promise<unknown>]> = [
    ['sendCommand 200', 200, () => sendCommand(1, 'add Test', 20)],
    ['sendCommand 502', 502, () => sendCommand(1, 'add Test', 20)],
    ['createTask 200', 200, () => createTask(1, { title: 'Test', description: null, due_date: null, due_time: null }, 20)],
    ['applyTaskAction 200', 200, () => applyTaskAction(1, 1, 'complete_todo', 5, 20)],
    ['resolveDelete 200', 200, () => resolveDelete('tok', true, 20)],
  ]
  for (const [label, status, call] of cases) {
    const state = { requests: 0, aborted: false }
    globalThis.fetch = stalledBodyFetch(status, state)
    await assert.rejects(call, { name: 'TypeError', message: 'Request timed out.' }, label)
    assert.equal(state.aborted, true, `${label} must abort signal`)
    assert.equal(state.requests, 1, `${label} must not auto-retry`)
  }
})

it('rejects non-positive delete confirmation ids and whitespace action previews', async () => {
  for (const body of [
    { kind: 'applied', action: 'delete_todo', id: 0, list_id: 1 },
    { kind: 'applied', action: 'delete_todo', id: 1, list_id: -2 },
  ]) {
    globalThis.fetch = async () => Response.json(body)
    await assert.rejects(resolveDelete('tok', true), TypeError)
  }
  for (const body of [
    { kind: 'preview', token: '   ', list_id: 1, id: 5, title: 'Tea' },
    { kind: 'preview', token: 'tok', list_id: 1, id: 5, title: '   ' },
  ]) {
    globalThis.fetch = async () => Response.json(body)
    await assert.rejects(applyTaskAction(1, 1, 'delete_todo', 5), TypeError)
  }
})

it('accepts a scoped plain-text title draft without executing a second request', async () => {
  const draft = { kind: 'draft', list_id: 2, title: 'Buy tea' }
  let calls = 0
  globalThis.fetch = async () => { calls++; return Response.json(draft) }
  assert.deepEqual(await sendCommand(2, 'Додай Купити чай'), draft)
  assert.equal(calls, 1)
  for (const patch of [{ list_id: 3 }, { title: ' ' }, { title: 'X'.repeat(501) },
    { title: 'a\nb' }, { action: 'delete_todo' }, { id: 3 }]) {
    globalThis.fetch = async () => Response.json({ ...draft, ...patch })
    await assert.rejects(sendCommand(2, 'Додай Купити чай'), TypeError)
  }
})


it('validates undated, date-only, and date+time drafts and rejects past or malformed deadlines', async () => {
  const dated = { kind: 'draft', list_id: 1, title: 'Run', due_date: '2028-02-29', due_time: '11:00' }
  const send = () => sendCommand(1, 'Tomorrow at 11:00 Run', undefined, '2028-02-28')
  globalThis.fetch = async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).local_date, '2028-02-28')
    return Response.json(dated)
  }
  assert.deepEqual(await send(), dated)

  // Date-only draft (no due_time) and undated draft are valid alongside local_date.
  const dateOnly = { kind: 'draft', list_id: 1, title: 'Submit form', due_date: '2028-03-05' }
  globalThis.fetch = async () => Response.json(dateOnly)
  assert.deepEqual(await sendCommand(1, 'Submit form by March 5', undefined, '2028-02-28'), dateOnly)

  const undated = { kind: 'draft', list_id: 1, title: 'Buy tea' }
  globalThis.fetch = async () => Response.json(undated)
  assert.deepEqual(await sendCommand(1, 'Need to buy tea', undefined, '2028-02-28'), undated)

  // Reject past dates, impossible calendar dates, bad times, due_time without due_date, and extra keys.
  for (const bad of [
    { ...dated, due_date: '2028-02-27' },
    { ...dated, due_date: '2028-02-30' },
    { ...dated, due_time: '24:00' },
    { kind: 'draft', list_id: 1, title: 'Run', due_time: '11:00' },
    { ...dated, id: 1 },
    { ...dated, action: 'delete_todo' },
  ]) {
    globalThis.fetch = async () => Response.json(bad)
    await assert.rejects(send(), TypeError)
  }

  // Non-create actions (complete/delete preview) still work when local_date is sent with every command.
  globalThis.fetch = async () => Response.json({ kind: 'applied', action: 'complete_todo', list_id: 1, id: 7 })
  assert.deepEqual(
    await sendCommand(1, 'Complete Meeting at 11:00', undefined, '2028-02-28', undefined, 'standard'),
    { kind: 'applied', action: 'complete_todo', list_id: 1, id: 7 },
  )
})

it('sends files alone without mandatory text and passes local_date to /api/commands/attachments', async () => {
  class StubFileReader {
    result: string | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    readAsDataURL() {
      this.result = 'data:text/markdown;base64,YnJpZWY='
      this.onload?.()
    }
  }
  globalThis.FileReader = StubFileReader as unknown as typeof FileReader
  const file = new File(['brief'], 'brief.md', { type: 'text/markdown' })
  let captured: Record<string, unknown> | undefined
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/commands/attachments')
    captured = JSON.parse(String(init?.body))
    return Response.json({ kind: 'draft', list_id: 1, title: 'Review brief', due_date: '2026-12-31' })
  }
  const result = await sendFileCommand(1, '', [file], '2026-12-31')
  assert.deepEqual(result, { kind: 'draft', list_id: 1, title: 'Review brief', due_date: '2026-12-31' })
  assert.equal(captured?.text, '')
  assert.equal(captured?.local_date, '2026-12-31')
})

it('validates concise clarification questions and forwards 1-turn clarify_context', async () => {
  const ctx = { previous_command: 'Завтра об одинадцятій піти в зал', question: '11:00 ранку чи 23:00 вечора?' }
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.clarify_context, ctx)
    return Response.json({ kind: 'clarify', candidates: [], question: 'О котрій годині?' })
  }
  assert.deepEqual(
    await sendCommand(1, 'ранку', undefined, '2026-12-31', ctx),
    { kind: 'clarify', candidates: [], question: 'О котрій годині?' },
  )

  for (const badQ of ['', '   ', 'q'.repeat(161), 'line1\nline2', 'bad\u202ebidi', 123]) {
    globalThis.fetch = async () => Response.json({ kind: 'clarify', candidates: [], question: badQ })
    await assert.rejects(sendCommand(1, 'test', undefined, '2026-12-31'), TypeError)
  }
})


it('accepts only individual bounded attachments and never posts a rejected selection', async () => {
  const file = { name: 'brief.docx', size: 5 * 1024 * 1024 } as File
  assert.equal(fileSelectionError([file, file, file]), null)
  let sent = false
  globalThis.fetch = async () => { sent = true; throw new Error() }
  for (const files of [[file, file, file, file], [{ ...file, size: file.size + 1 }], [{ ...file, size: 0 }],
    [{ ...file, webkitRelativePath: 'folder/brief.docx' }], [{ ...file, name: '.env.txt' }],
    [{ ...file, name: 'credentials.json' }], [{ ...file, name: 'photo.svg' }]]) {
    assert.ok(fileSelectionError(files as File[]))
    await assert.rejects(sendFileCommand(1, 'Create a task', files as File[]))
  }
  assert.equal(sent, false)
})

it('creates a list via POST /api/lists, distinguishes 4xx from 5xx uncertain errors, and never auto-retries', async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/lists')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.cache, 'no-store')
    assert.deepEqual(JSON.parse(String(init?.body)), { name: 'Work' })
    return Response.json({ id: 2, name: 'Work' })
  }
  assert.deepEqual(await createList('Work'), { id: 2, name: 'Work' })

  let conflictCalls = 0
  globalThis.fetch = async () => {
    conflictCalls += 1
    return Response.json({ code: 'conflict', message: 'A list with this name already exists.' }, { status: 409 })
  }
  await assert.rejects(createList('Work'), /already exists/)
  assert.equal(conflictCalls, 1)

  // Non-JSON 405/404 from proxy/old backend is a definite Error (not TypeError uncertain write)
  for (const status of [404, 405]) {
    globalThis.fetch = async () => new Response('Method Not Allowed', { status })
    await assert.rejects(createList('Work'), err => {
      assert.equal(err instanceof Error, true)
      assert.equal(err instanceof TypeError, false)
      assert.equal((err as Error).message, `Request failed (${status}).`)
      return true
    })
  }

  // Non-JSON 502 from Vite proxy stays TypeError (uncertain outcome, zero blind retry)
  let badGwCalls = 0
  globalThis.fetch = async () => {
    badGwCalls += 1
    return new Response('', { status: 502 })
  }
  await assert.rejects(createList('Work'), { name: 'TypeError', message: 'Request failed (502).' })
  assert.equal(badGwCalls, 1)

  for (const bad of [{ id: 0, name: 'Work' }, { id: '2', name: 'Work' }, { id: 2, name: '   ' }, {}]) {
    globalThis.fetch = async () => Response.json(bad)
    await assert.rejects(createList('Work'), TypeError)
  }

  const stall = { requests: 0, aborted: false }
  globalThis.fetch = stalledBodyFetch(200, stall)
  await assert.rejects(createList('Work', 20), { name: 'TypeError', message: 'Request timed out.' })
  assert.equal(stall.aborted, true)
  assert.equal(stall.requests, 1)
})
