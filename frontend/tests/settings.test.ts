import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { readSettings, updateSettings, type ServerSettings } from '../src/api.ts'
import { buildSettingsPatch, instructionsError, modelChoice, validateSettingsDraft } from '../src/settingsDraft.ts'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const validSettings: ServerSettings = {
  action_mode: 'mock',
  ai_permissions: 'limited',
  has_model_api_key: false,
  has_stt_api_key: false,
  model_name: null,
  stt_model: null,
  speech_language: 'auto',
  llm_ready: false,
  stt_ready: false,
  storage: 'backend/.env',
  env_overrides: [],
}

it('validates settings drafts and omits blank api keys when building patches', () => {
  assert.equal(validateSettingsDraft({ apiKey: '', modelName: '', sttModel: '' }), null)
  assert.equal(
    validateSettingsDraft({ apiKey: 'sk-dummy-123', modelName: 'gpt-6-luna', sttModel: 'gpt-transcribe' }),
    null,
  )
  assert.match(
    validateSettingsDraft({ apiKey: 'sk-bad key', modelName: '', sttModel: '' }) ?? '',
    /printable ASCII/i,
  )
  assert.match(
    validateSettingsDraft({ apiKey: 'sk-кир', modelName: '', sttModel: '' }) ?? '',
    /printable ASCII/i,
  )
  assert.match(
    validateSettingsDraft({ apiKey: '', modelName: 'bad model!', sttModel: '' }) ?? '',
    /Command model/i,
  )
  assert.match(
    validateSettingsDraft({ apiKey: '', modelName: '', sttModel: 'bad;stt' }) ?? '',
    /Speech-to-text model/i,
  )

  assert.deepEqual(buildSettingsPatch({ voice: false, apiKey: '  ', model: '  gpt-model  ' }),
    { model_name: 'gpt-model' })
  assert.deepEqual(buildSettingsPatch({ voice: false, apiKey: ' sk-dummy-999 ', model: 'm1' }),
    { api_key: 'sk-dummy-999', model_name: 'm1' })
})

it('saves only the selected settings category, without changing Demo/Live or other models', () => {
  assert.deepEqual(buildSettingsPatch({ voice: true, model: ' s1 ', language: 'uk' }),
    { speech_language: 'uk', stt_model: 's1' })
  assert.deepEqual(buildSettingsPatch({ voice: true, model: ' ', language: 'auto' }),
    { speech_language: 'auto', stt_model: null })
  assert.deepEqual(buildSettingsPatch({ voice: false, model: ' ', apiKey: '' }),
    { model_name: null })
})

it('shows an unset selection until a model is chosen, preserving legacy names until an explicit choice', () => {
  const commands = modelChoice(false, null)
  assert.equal(commands.initial, '')
  assert.deepEqual(commands.options.map(o => o.id), ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'])
  assert.equal(modelChoice(false, 'gpt-6.2-sol').initial, 'gpt-6.2-sol')
  assert.equal(modelChoice(true, null).initial, '')
  assert.equal(modelChoice(true, null).options[0].id, 'gpt-transcribe')
  for (const [voice, id] of [[true, 'whisper-1'], [true, 'gpt-4o-transcribe'], [false, 'older-model']] as const) {
    const choice = modelChoice(voice, id)
    assert.equal(choice.initial, id)
    assert.equal(choice.legacy, true)
    assert.ok(!choice.options.some(option => option.id === id))
    assert.ok(validateSettingsDraft({ apiKey: '', modelName: voice ? '' : id, sttModel: voice ? id : '' }))
  }
})

it('reads and updates local server settings with no-store cache and rejects leaked secret fields', async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/settings')
    assert.equal(init?.cache, 'no-store')
    return Response.json(validSettings)
  }
  assert.deepEqual(await readSettings(), validSettings)

  const liveSettings: ServerSettings = {
    ...validSettings,
    action_mode: 'live',
    has_model_api_key: true,
    has_stt_api_key: true,
    model_name: 'llm-1',
    stt_model: 'stt-1',
    speech_language: 'uk',
    llm_ready: true,
    stt_ready: true,
  }
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/settings')
    assert.equal(init?.method, 'PUT')
    assert.equal(init?.cache, 'no-store')
    assert.deepEqual(JSON.parse(String(init?.body)), { action_mode: 'live', api_key: 'sk-dummy' })
    return Response.json(liveSettings)
  }
  assert.deepEqual(await updateSettings({ action_mode: 'live', api_key: 'sk-dummy' }), liveSettings)

  // Fail closed if any server response unexpectedly contains a raw key field or invalid permission mode
  for (const bad of [
    { ...liveSettings, api_key: 'sk-leak' },
    { ...liveSettings, model_api_key: 'sk-leak' },
    { ...liveSettings, stt_api_key: 'sk-leak' },
    { ...liveSettings, ai_permissions: 'admin' },
    { ...liveSettings, ai_permissions: null },
  ]) {
    globalThis.fetch = async () => Response.json(bad)
    await assert.rejects(readSettings(), TypeError)
    await assert.rejects(updateSettings({ action_mode: 'mock' }), TypeError)
  }

  for (const level of ['limited', 'standard', 'full'] as const) {
    globalThis.fetch = async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { ai_permissions: level })
      return Response.json({ ...validSettings, ai_permissions: level })
    }
    assert.equal((await updateSettings({ ai_permissions: level })).ai_permissions, level)
  }
})

it('enforces body-stall timeout and surfaces server errors without auto-retrying PUT /api/settings', async () => {
  let errRequests = 0
  globalThis.fetch = async () => {
    errRequests += 1
    return Response.json({ code: 'forbidden_origin', message: 'Cross-site requests are not allowed.' }, { status: 403 })
  }
  await assert.rejects(updateSettings({ action_mode: 'live' }), /Cross-site requests/)
  assert.equal(errRequests, 1)

  let stallRequests = 0
  let aborted = false
  globalThis.fetch = async (_url, init) => {
    stallRequests += 1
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
  await assert.rejects(updateSettings({ action_mode: 'mock' }, 20), {
    name: 'TypeError',
    message: 'Request timed out.',
  })
  assert.equal(aborted, true)
  assert.equal(stallRequests, 1)
})

it('limits title preferences and includes them only when explicitly saved in AI', async () => {
  assert.equal(instructionsError('я'.repeat(500)), null)
  assert.ok(instructionsError('я'.repeat(501)))
  assert.ok(instructionsError('secret\u202e'))
  const patch = buildSettingsPatch({ voice: false, apiKey: '', model: 'gpt-6-luna', instructions: ' Use English. ' })
  assert.deepEqual(patch, { model_name: 'gpt-6-luna', instructions: 'Use English.' })
  globalThis.fetch = async () => Response.json({ ...validSettings, ...patch })
  assert.equal((await updateSettings(patch)).instructions, 'Use English.')
  globalThis.fetch = async () => Response.json({ ...validSettings, instructions: 'changed' })
  await assert.rejects(updateSettings(patch), TypeError)
  for (const instructions of [null, 42, {}, 'a'.repeat(501)]) {
    globalThis.fetch = async () => Response.json({ ...validSettings, instructions })
    await assert.rejects(readSettings(), TypeError)
  }
})
