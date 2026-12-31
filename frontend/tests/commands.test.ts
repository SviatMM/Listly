import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { applyTaskAction, resolveDelete, sendCommand } from '../src/api.ts'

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
