import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { readTasks } from '../src/api.ts'
import type { Snapshot } from '../src/api.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const baseList = { id: 1, name: 'Inbox' }
const baseTodo = {
  id: 1,
  list_id: 1,
  title: 'Buy milk',
  description: null,
  status: 'open',
  due_date: null,
  due_time: null,
  deleted_at: null,
  version: 1,
}

const todoWithoutDeletedAt: Record<string, unknown> = { ...baseTodo }
delete todoWithoutDeletedAt.deleted_at

describe('readTasks', () => {
  it('returns a valid snapshot with open, done, and trashed tasks unchanged', async () => {
    const snapshot: Snapshot = {
      mode: 'mock',
      lists: [
        { id: 1, name: 'Inbox' },
        { id: 2, name: 'Work' },
      ],
      todos: [
        {
          id: 1,
          list_id: 1,
          title: 'Buy milk',
          description: 'Oat milk',
          status: 'open',
          due_date: '2026-12-31',
          due_time: '09:30',
          deleted_at: null,
          version: 1,
        },
        {
          id: 2,
          list_id: 2,
          title: 'Send report',
          description: null,
          status: 'done',
          due_date: null,
          due_time: null,
          deleted_at: null,
          version: 2,
        },
        {
          id: 3,
          list_id: 1,
          title: 'Old note',
          description: null,
          status: 'open',
          due_date: '2026-12-20',
          due_time: null,
          deleted_at: '2026-12-30T18:00:00Z',
          version: 3,
        },
      ],
    }
    globalThis.fetch = async () => jsonResponse(snapshot)
    assert.deepEqual(await readTasks(), snapshot)
  })

  it('returns a valid empty live snapshot', async () => {
    const snapshot: Snapshot = { mode: 'live', lists: [], todos: [] }
    globalThis.fetch = async () => jsonResponse(snapshot)
    assert.deepEqual(await readTasks(), snapshot)
  })

  for (const due_date of ['2026-02-31', '2026-02-29', '1900-02-29', '2026-04-31', '2026-00-10', '2026-13-01', '0000-01-01']) {
    it(`rejects impossible due_date ${due_date} in a successful response`, async () => {
      const todos = [baseTodo, { ...baseTodo, id: 2, due_date }]
      globalThis.fetch = async () => jsonResponse({ mode: 'mock', lists: [baseList], todos })
      await assert.rejects(readTasks, TypeError)
    })
  }

  it('keeps valid leap days and the backend calendar boundaries unchanged', async () => {
    const dates = ['0001-01-01', '2000-02-29', '2028-02-29', '9999-12-31']
    const todos = dates.map((due_date, i) => ({ ...baseTodo, id: i + 1, due_date }))
    globalThis.fetch = async () => jsonResponse({ mode: 'mock', lists: [baseList], todos })
    assert.deepEqual((await readTasks()).todos, todos)
  })

  const invalidPayloads: Array<[string, unknown]> = [
    ['empty object', {}],
    ['invalid mode', { mode: 'invalid', lists: [], todos: [] }],
    ['lists is null', { mode: 'mock', lists: null, todos: [] }],
    ['list id is zero', { mode: 'mock', lists: [{ id: 0, name: 'Inbox' }], todos: [] }],
    ['list name is blank', { mode: 'mock', lists: [{ id: 1, name: '   ' }], todos: [] }],
    ['todo missing deleted_at', { mode: 'mock', lists: [baseList], todos: [todoWithoutDeletedAt] }],
    ['todo deleted_at is blank', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, deleted_at: '   ' }] }],
    ['todo has invalid status', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, status: 'archived' }] }],
    ['todo id is a string', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, id: '1' }] }],
    ['todo version is zero', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, version: 0 }] }],
    ['todo list_id is not an integer', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, list_id: 1.5 }] }],
    ['todo has due_time without due_date', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, due_date: null, due_time: '09:00' }] }],
    ['todo has malformed due_date', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, due_date: 'not-a-date' }] }],
    ['todo has malformed due_time', { mode: 'mock', lists: [baseList], todos: [{ ...baseTodo, due_date: '2026-12-31', due_time: '25:00' }] }],
  ]

  for (const [label, payload] of invalidPayloads) {
    it(`rejects malformed HTTP 200 payload: ${label}`, async () => {
      globalThis.fetch = async () => jsonResponse(payload)
      await assert.rejects(() => readTasks(), TypeError)
    })
  }

  it('rejects non-JSON HTTP 200 body with TypeError', async () => {
    globalThis.fetch = async () => new Response('<html>oops</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    })
    await assert.rejects(() => readTasks(), TypeError)
  })

  it('preserves HTTP error message on HTTP 500', async () => {
    globalThis.fetch = async () => jsonResponse({ message: 'Internal error' }, 500)
    await assert.rejects(() => readTasks(), {
      name: 'Error',
      message: 'Could not load tasks.',
    })
  })

  it('aborts hung GET /api/tasks after bounded timeout', async () => {
    globalThis.fetch = async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
    await assert.rejects(() => readTasks(20), {
      name: 'TypeError',
      message: 'Request timed out.',
    })
  })

  it('aborts stalled GET /api/tasks response body after headers within the full deadline', async () => {
    let requests = 0
    let aborted = false
    globalThis.fetch = async (_url, init) => {
      requests += 1
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{'))
          init?.signal?.addEventListener('abort', () => {
            aborted = true
            controller.error(new DOMException('Aborted', 'AbortError'))
          })
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    await assert.rejects(() => readTasks(20), {
      name: 'TypeError',
      message: 'Request timed out.',
    })
    assert.equal(aborted, true)
    assert.equal(requests, 1)
  })
})
