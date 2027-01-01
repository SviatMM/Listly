import { getMessages } from './i18n.ts'
import type { InterfaceLanguage } from './preferences'

export type VoiceState = 'idle' | 'requesting' | 'recording' | 'transcribing'

export const MAX_RECORDING_SECONDS = 60
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024

export const PREFERRED_AUDIO_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/mpeg',
] as const

const MIME_EXTENSIONS: Record<string, string> = {
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mp4': '.m4a',
  'audio/m4a': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/flac': '.flac',
}

export function normalizeAudioMime(mime: string | undefined | null): string {
  if (!mime) return ''
  return mime.split(';', 1)[0].trim().toLowerCase()
}

export function pickAudioMimeType(isTypeSupported?: (mime: string) => boolean): string {
  if (typeof isTypeSupported !== 'function') return ''
  for (const mime of PREFERRED_AUDIO_MIMES) {
    try {
      if (isTypeSupported(mime)) return mime
    } catch {
      // Ignore browser-specific support probe errors and try next container.
    }
  }
  return ''
}

export function filenameForAudioMime(mime: string | undefined | null): string {
  const ext = MIME_EXTENSIONS[normalizeAudioMime(mime)] ?? '.webm'
  return `recording${ext}`
}

export function formatRecordingTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`
}

export function isVoiceSupported(
  nav: { mediaDevices?: { getUserMedia?: unknown } } | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
  hasMediaRecorder: boolean = typeof MediaRecorder !== 'undefined',
): boolean {
  return typeof nav?.mediaDevices?.getUserMedia === 'function' && hasMediaRecorder
}

export function describeMicError(err: unknown, lang: InterfaceLanguage = 'en'): string {
  const t = getMessages(lang).mic
  const name = err instanceof Error || (typeof err === 'object' && err !== null && 'name' in err)
    ? String((err as { name?: unknown }).name ?? '')
    : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return t.denied
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return t.notFound
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return t.busy
  }
  if (name === 'SecurityError') {
    return t.insecure
  }
  if (name === 'AbortError') {
    return t.aborted
  }
  return t.fallback
}

export function normalizeTranscriptForDraft(text: string, maxLength = 500): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

/** Keep the typed draft intact if the whole transcript cannot fit. */
export function appendTranscript(draft: string, transcript: string): string | null {
  const speech = normalizeTranscriptForDraft(transcript, transcript.length)
  if (!speech) return draft
  const base = draft.trimEnd()
  const separator = !base || /[(«“]$/.test(base) || /^[,.;:!?…)»”]/.test(speech) ? '' : ' '
  const combined = base + separator + speech
  return combined.length <= 500 ? combined : null
}
