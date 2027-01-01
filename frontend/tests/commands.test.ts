import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { applyTaskAction, createTask, hasScheduledCreateCue, resolveDelete, sendCommand, fileSelectionError, sendFileCommand } from '../src/api.ts'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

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

it('accepts preview but never an immediate deletion from the command endpoint', async () => {
  const preview = { kind: 'preview', list_id: 2, id: 8, title: 'Report', token: 'preview-token' }
  globalThis.fetch = async () => Response.json(preview)
  assert.deepEqual(await sendCommand(2, 'delete report'), preview)
  for (const result of [
    { ...preview, token: '' }, { ...preview, token: '   ' }, { ...preview, title: '   ' },
    { ...preview, list_id: 1 }, { ...preview, action: 'complete_todo' },
    { kind: 'applied', action: 'delete_todo', id: 8, list_id: 2 },
    { kind: 'applied', action: 'create_todo', id: true, list_id: 2 },
    { ...clarify, candidates: [{ ...candidate, version: '1' }] },
    { ...clarify, candidates: [candidate, { ...candidate, version: 3 }] },
    { ...clarify, action: 'clear_all' },
    { kind: 'clarify', action: 'drop_all', candidates: [] },
    { kind: 'unchanged', id: 8, action: 'delete_todo' },
    { kind: 'unchanged', id: 8, list_id: 99 },
  ]) {
    globalThis.fetch = async () => Response.json(result)
    await assert.rejects(sendCommand(2, 'delete report'), TypeError)
  }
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


it('checks the exact next calendar day and clock before opening a scheduled draft', async () => {
  const draft = { kind: 'draft', list_id: 1, title: 'Run', due_date: '2028-02-29', due_time: '11:00' }
  const send = () => sendCommand(1, 'Tomorrow at 11:00 Run', undefined, '2028-02-28')
  globalThis.fetch = async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).local_date, '2028-02-28')
    return Response.json(draft)
  }
  assert.deepEqual(await send(), draft)
  for (const patch of [{ due_date: '2028-02-28' }, { due_date: '2028-02-30' }, { due_date: '2028-03-01' }, { due_time: '24:00' },
    { due_time: undefined }, { id: 1 }, { kind: 'applied', id: 1, action: 'create_todo' }]) {
    globalThis.fetch = async () => Response.json({ ...draft, ...patch })
    await assert.rejects(send(), TypeError)
  }
})

it('detects scheduled create cues and enforces exact local day on time-only and today drafts', async () => {
  for (const text of [
    'запиши, що мені на 23:00 спати',
    'додай на 23:00 спати',
    'Create task at 11 AM call Mom',
    'Today at 23:00 sleep',
    'Додай на одинадцяту ранку зал',
    'Додай чай сьогодні в 12 00',
    'Додай спати на 23.00',
    'Завтра о 11:00 піти в зал',
  ]) {
    assert.equal(hasScheduledCreateCue(text), true, text)
  }
  for (const text of [
    'Add Milk',
    'Add 2 apples',
    'Add I am busy',
    'Add sync with PM',
    'Додай план дня',
    'Додай квитки на 2 особи',
    'Complete Meeting at 11:00',
    'Delete Meeting at 11:00',
    'Будь ласка, видали Tea tomorrow at 11:00',
    'I want to complete Meeting at 11:00',
    'I need to delete Meeting at 11:00',
    'Мені треба видалити Meeting at 11:00',
    'Хочу завершити Meeting at 11:00',
    "Let's complete Meeting at 11:00",
    'Hi, listly, can you, please delete Meeting at 11:00',
  ]) {
    assert.equal(hasScheduledCreateCue(text), false, text)
  }

  const todayDraft = { kind: 'draft', list_id: 1, title: 'спати', due_date: '2026-12-31', due_time: '23:00' }
  const sendToday = () => sendCommand(1, 'запиши, що мені на 23:00 спати', undefined, '2026-12-31')
  globalThis.fetch = async (_, init) => {
    assert.equal(JSON.parse(String(init?.body)).local_date, '2026-12-31')
    return Response.json(todayDraft)
  }
  assert.deepEqual(await sendToday(), todayDraft)

  for (const patch of [
    { due_date: '2027-01-01' },
    { due_date: '2026-12-30' },
    { due_time: '24:00' },
    { due_time: undefined },
    { kind: 'applied', id: 1, action: 'create_todo' },
  ]) {
    globalThis.fetch = async () => Response.json({ ...todayDraft, ...patch })
    await assert.rejects(sendToday(), TypeError)
  }

  // Conflicting today + tomorrow in command text never accepts a draft.
  globalThis.fetch = async () => Response.json(todayDraft)
  await assert.rejects(sendCommand(1, 'Today or tomorrow at 23:00 sleep', undefined, '2026-12-31'), TypeError)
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
