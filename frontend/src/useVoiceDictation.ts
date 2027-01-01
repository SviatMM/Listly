import { useEffect, useRef, useState, type RefObject } from 'react'
import { transcribeAudio, type ActionMode, type SpeechLanguage } from './api'
import { getMessages } from './i18n.ts'
import type { InterfaceLanguage } from './preferences'
import { createLatestRequestGuard, localizeClientError } from './uiGuards'
import {
  MAX_AUDIO_BYTES,
  MAX_RECORDING_SECONDS,
  appendTranscript,
  describeMicError,
  isVoiceSupported,
  pickAudioMimeType,
  type VoiceState,
} from './voice'

type UseVoiceDictationOptions = {
  busy: boolean
  mode: ActionMode | undefined
  sttReady: boolean
  speechLanguage: SpeechLanguage | undefined
  commandListId: number | undefined
  lang: InterfaceLanguage
  commandRef: RefObject<string>
  hasPendingClarify: boolean
  hasPendingDelete: boolean
  isDialogOpen: () => boolean
  onStartClearNotice: () => void
  onHint: (text: string, error?: boolean, keepClarify?: boolean) => void
  onTranscript: (combined: string, readyMessage: string) => void
  onFocusCommand: () => void
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException || err instanceof Error || (typeof err === 'object' && err !== null && 'name' in err)) &&
    String((err as { name?: unknown }).name ?? '') === 'AbortError'
  )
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

export function useVoiceDictation(options: UseVoiceDictationOptions) {
  const [voiceState, setVoiceState] = useState<VoiceState>('idle')
  const [recordingSeconds, setRecordingSeconds] = useState(0)

  const optionsRef = useRef(options)
  optionsRef.current = options

  const voiceGuard = useRef(createLatestRequestGuard())
  const voiceStateRef = useRef<VoiceState>('idle')
  const voiceActiveRef = useRef(false)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const voiceAbortRef = useRef<AbortController | null>(null)
  const voiceTimerRef = useRef<number | null>(null)
  const voiceListIdRef = useRef<number | null>(null)
  const cancelVoiceButton = useRef<HTMLButtonElement>(null)
  const stopVoiceButton = useRef<HTMLButtonElement>(null)

  function setVoicePhase(next: VoiceState) {
    voiceStateRef.current = next
    setVoiceState(next)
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

  function islandError(message: string) {
    // A local microphone error must not discard the question being answered.
    optionsRef.current.onHint(message, true, true)
  }

  function failVoice(message: string) {
    stopVoiceHardware()
    voiceActiveRef.current = false
    voiceListIdRef.current = null
    setVoicePhase('idle')
    setRecordingSeconds(0)
    islandError(message)
    optionsRef.current.onFocusCommand()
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
      optionsRef.current.onFocusCommand()
    }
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

  async function startVoice() {
    const current = optionsRef.current
    const m = getMessages(current.lang)
    if (
      current.busy ||
      voiceActiveRef.current ||
      voiceStateRef.current !== 'idle' ||
      current.commandListId === undefined ||
      current.hasPendingDelete
    ) {
      return
    }
    if (!current.hasPendingClarify) current.onStartClearNotice()
    if (current.mode === 'mock') {
      current.onHint(m.status.dictationOffDemo)
      return
    }
    if (current.mode !== 'live' || !current.sttReady) {
      current.onHint(m.status.configureStt)
      return
    }
    if (!isVoiceSupported()) {
      islandError(m.status.voiceUnsupported)
      current.onFocusCommand()
      return
    }

    voiceActiveRef.current = true
    const requestId = voiceGuard.current.start()
    voiceListIdRef.current = current.commandListId
    setVoicePhase('requesting')
    setRecordingSeconds(0)

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      if (!voiceGuard.current.isLatest(requestId)) return
      if (isAbortError(err)) {
        cancelVoice()
        return
      }
      failVoice(describeMicError(err, optionsRef.current.lang))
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
      if (isAbortError(err)) {
        cancelVoice()
        return
      }
      failVoice(describeMicError(err, optionsRef.current.lang))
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
      failVoice(getMessages(optionsRef.current.lang).status.recordingFailed)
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
        failVoice(getMessages(optionsRef.current.lang).status.noSpeech)
        return
      }
      if (audioBlob.size > MAX_AUDIO_BYTES) {
        failVoice(getMessages(optionsRef.current.lang).status.audioTooLarge)
        return
      }

      const abortController = new AbortController()
      voiceAbortRef.current = abortController
      setVoicePhase('transcribing')

      const speechLang = optionsRef.current.speechLanguage && optionsRef.current.speechLanguage !== 'auto'
        ? optionsRef.current.speechLanguage
        : undefined

      void (async () => {
        try {
          const transcript = await transcribeAudio(audioBlob, {
            language: speechLang,
            signal: abortController.signal,
          })
          if (!voiceGuard.current.isLatest(requestId)) return
          const msgs = getMessages(optionsRef.current.lang)
          if (!transcript.trim()) throw new Error(msgs.status.noSpeech)
          const combined = appendTranscript(optionsRef.current.commandRef.current, transcript)
          if (combined === null) throw new Error(msgs.status.transcriptTooLong)
          optionsRef.current.onTranscript(combined, msgs.status.transcriptReady)
        } catch (err) {
          if (!voiceGuard.current.isLatest(requestId)) return
          voiceListIdRef.current = null
          if (err instanceof DOMException && err.name === 'AbortError') return
          const activeLang = optionsRef.current.lang
          const msgs = getMessages(activeLang)
          islandError(
            err instanceof TypeError && err.message === 'Request timed out.'
              ? msgs.status.sttTimedOut
              : localizeClientError(err, msgs.status.sttFailed, activeLang),
          )
        } finally {
          if (voiceAbortRef.current === abortController) {
            voiceAbortRef.current = null
          }
          if (voiceGuard.current.isLatest(requestId)) {
            voiceActiveRef.current = false
            setVoicePhase('idle')
            optionsRef.current.onFocusCommand()
          }
        }
      })()
    }

    try {
      recorder.start()
    } catch (err) {
      if (isAbortError(err)) {
        cancelVoice()
        return
      }
      failVoice(describeMicError(err, optionsRef.current.lang))
      return
    }

    for (const track of stream.getTracks()) {
      const handleUnexpectedEnd = () => {
        if (!voiceGuard.current.isLatest(requestId) || mediaRecorderRef.current !== recorder) return
        failVoice(getMessages(optionsRef.current.lang).status.micDisconnected)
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

  useEffect(() => {
    const release = () => {
      voiceActiveRef.current = false
      voiceStateRef.current = 'idle'
      voiceGuard.current.start()
      voiceAbortRef.current?.abort()
      voiceAbortRef.current = null
      stopVoiceHardware()
    }
    const onPageHide = () => {
      release()
      setVoiceState('idle')
      setRecordingSeconds(0)
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      release()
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
      if (event.key !== 'Escape' || event.defaultPrevented || optionsRef.current.isDialogOpen()) {
        return
      }
      event.preventDefault()
      cancelVoice()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [voiceState])

  return {
    voiceState,
    recordingSeconds,
    cancelVoiceButton,
    stopVoiceButton,
    startVoice,
    stopVoice,
    cancelVoice,
    takeCapturedListId() {
      const id = voiceListIdRef.current
      voiceListIdRef.current = null
      return id
    },
    clearCapturedListId() {
      voiceListIdRef.current = null
    },
  }
}
