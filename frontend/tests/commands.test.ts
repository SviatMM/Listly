import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { sendCommand } from '../src/api.ts'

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
    { ...preview, token: '' }, { ...preview, list_id: 1 },
    { kind: 'applied', action: 'delete_todo', id: 8, list_id: 2 },
    { kind: 'applied', action: 'create_todo', id: true, list_id: 2 },
    { ...clarify, candidates: [{ ...candidate, version: '1' }] },
    { ...clarify, action: 'clear_all' },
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
