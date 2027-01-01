import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { transcribeAudio } from '../src/api.ts'
import {
  appendTranscript,
  describeMicError,
  filenameForAudioMime,
  formatRecordingTime,
  isVoiceSupported,
  normalizeTranscriptForDraft,
  pickAudioMimeType,
} from '../src/voice.ts'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

it('picks the first supported audio container and maps extensions cleanly', () => {
  assert.equal(pickAudioMimeType(mime => mime === 'audio/mp4'), 'audio/mp4')
  assert.equal(pickAudioMimeType(() => false), '')
  assert.equal(pickAudioMimeType(undefined), '')
  assert.equal(filenameForAudioMime('audio/webm;codecs=opus'), 'recording.webm')
  assert.equal(filenameForAudioMime('audio/mp4;codecs=mp4a.40.2'), 'recording.m4a')
  assert.equal(filenameForAudioMime('audio/wav'), 'recording.wav')
  assert.equal(filenameForAudioMime('audio/ogg;codecs=opus'), 'recording.ogg')
  assert.equal(filenameForAudioMime('audio/mpeg'), 'recording.mp3')
  assert.equal(filenameForAudioMime(''), 'recording.webm')
})

it('formats recording timer, checks browser capability and describes mic fallback errors', () => {
  assert.equal(formatRecordingTime(0), '0:00')
  assert.equal(formatRecordingTime(9.8), '0:09')
  assert.equal(formatRecordingTime(60), '1:00')
  assert.equal(formatRecordingTime(-5), '0:00')

  assert.equal(isVoiceSupported({ mediaDevices: { getUserMedia: () => {} } }, true), true)
  assert.equal(isVoiceSupported({ mediaDevices: { getUserMedia: () => {} } }, false), false)
  assert.equal(isVoiceSupported({}, true), false)

  assert.match(describeMicError(new DOMException('Denied', 'NotAllowedError')), /denied/i)
  assert.match(describeMicError(new DOMException('Missing', 'NotFoundError')), /no microphone/i)
  assert.match(describeMicError(new DOMException('Busy', 'NotReadableError')), /busy/i)
  assert.match(describeMicError(new DOMException('Insecure', 'SecurityError')), /HTTPS or localhost/i)
  assert.match(describeMicError(new DOMException('Aborted', 'AbortError')), /cancelled/i)
  assert.match(describeMicError(new Error('unexpected')), /type your command/i)

  assert.equal(normalizeTranscriptForDraft('  Додай   чай \n '), 'Додай чай')
  assert.equal(normalizeTranscriptForDraft('a'.repeat(600)).length, 500)
})

it('appends dictation without discarding the typed prefix or splitting punctuation', () => {
  assert.equal(appendTranscript('Додай  ', '  купити   чай  '), 'Додай купити чай')
  assert.equal(appendTranscript('Bring milk', ', bread and tea.'), 'Bring milk, bread and tea.')
  assert.equal(appendTranscript('План «', 'Запуск»'), 'План «Запуск»')
  assert.equal(appendTranscript('', '  Bring  milk. '), 'Bring milk.')
  assert.equal(appendTranscript('Keep this', '   '), 'Keep this')
  assert.equal(appendTranscript('a'.repeat(498), 'b')?.length, 500)
  assert.equal(appendTranscript('a'.repeat(499), 'b'), null)
  assert.equal(appendTranscript('a'.repeat(498), '🕓'), null)
})

it('posts multipart audio to /api/transcribe and returns trimmed transcript text', async () => {
  let requests = 0
  globalThis.fetch = async (url, init) => {
    requests += 1
    assert.equal(url, '/api/transcribe')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.headers, undefined)
    assert.ok(init?.body instanceof FormData)
    const audio = init.body.get('audio') as File
    assert.equal(audio.name, 'recording.webm')
    assert.equal(init.body.get('language'), 'uk')
    return Response.json({ text: '  Додай Купити хліб  ' })
  }
  const clip = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm;codecs=opus' })
  assert.equal(await transcribeAudio(clip, { language: 'uk' }), 'Додай Купити хліб')
  assert.equal(requests, 1)
})

it('rejects blank, oversize, or control-char transcription responses and surfaces server STT errors without retrying', async () => {
  const clip = new Blob([new Uint8Array(64)], { type: 'audio/wav' })
  for (const badText of ['   ', 'a'.repeat(501), 'Add\u200b tea', 'Bad\u202etext']) {
    let requests = 0
    globalThis.fetch = async () => {
      requests += 1
      return Response.json({ text: badText })
    }
    await assert.rejects(transcribeAudio(clip), TypeError)
    assert.equal(requests, 1)
  }

  for (const [status, body, pattern] of [
    [422, { code: 'no_speech', message: 'No speech detected. Try again or type your command.' }, /No speech detected/],
    [429, { code: 'rate_limit', message: 'Speech-to-text rate limit reached. Wait and try again.' }, /rate limit/],
    [503, { code: 'stt_unavailable', message: 'Speech-to-text is unavailable in Demo mode. Type your command instead.' }, /Demo mode/],
    [504, { code: 'timeout', message: 'Speech transcription timed out. Try again or type your command.' }, /timed out/],
  ] as const) {
    let count = 0
    globalThis.fetch = async () => {
      count += 1
      return Response.json(body, { status })
    }
    await assert.rejects(transcribeAudio(clip), pattern)
    assert.equal(count, 1)
  }
})

it('distinguishes user cancel AbortSignal from request timeout including stalled bodies', async () => {
  const clip = new Blob([new Uint8Array(64)], { type: 'audio/wav' })

  // Pre-aborted signal never sends a network request
  let preCalls = 0
  globalThis.fetch = async () => { preCalls += 1; return Response.json({ text: 'late' }) }
  const preAbort = new AbortController()
  preAbort.abort()
  await assert.rejects(transcribeAudio(clip, { signal: preAbort.signal }), { name: 'AbortError' })
  assert.equal(preCalls, 0)

  // Mid-flight cancel rejects as AbortError (not timeout)
  let cancelCalls = 0
  let signalAborted = false
  const userAbort = new AbortController()
  globalThis.fetch = async (_url, init) => {
    cancelCalls += 1
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        signalAborted = true
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })
  }
  const pending = transcribeAudio(clip, { signal: userAbort.signal, timeoutMs: 500 })
  userAbort.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(signalAborted, true)
  assert.equal(cancelCalls, 1)

  // Stalled body after 200 headers triggers timeout without auto-retry
  let stallCalls = 0
  let stallAborted = false
  globalThis.fetch = async (_url, init) => {
    stallCalls += 1
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'))
        init?.signal?.addEventListener('abort', () => {
          stallAborted = true
          controller.error(new DOMException('Aborted', 'AbortError'))
        })
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  await assert.rejects(transcribeAudio(clip, { timeoutMs: 20 }), {
    name: 'TypeError',
    message: 'Request timed out.',
  })
  assert.equal(stallAborted, true)
  assert.equal(stallCalls, 1)
})
