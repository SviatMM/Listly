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

export function describeMicError(err: unknown): string {
  const name = err instanceof Error || (typeof err === 'object' && err !== null && 'name' in err)
    ? String((err as { name?: unknown }).name ?? '')
    : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone access was denied. Allow microphone access or type your command.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found. Connect one or type your command.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is busy in another app. Close it or type your command.'
  }
  if (name === 'SecurityError') {
    return 'Microphone requires HTTPS or localhost. Type your command instead.'
  }
  if (name === 'AbortError') {
    return 'Recording cancelled.'
  }
  return 'Could not start voice recording. Type your command instead.'
}

export function normalizeTranscriptForDraft(text: string, maxLength = 500): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}
