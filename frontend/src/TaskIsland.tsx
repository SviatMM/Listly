import type { RefObject } from 'react'
import type { ActionMode } from './api'
import { Icon } from './icons'
import { formatRecordingTime, type VoiceState } from './voice'

export function TaskIsland({
  inputRef,
  cancelButtonRef,
  stopButtonRef,
  text,
  listName,
  busy,
  mode,
  sttReady,
  voiceState,
  recordingSeconds,
  onEdit,
  onSend,
  onStartVoice,
  onStopVoice,
  onCancelVoice,
}: {
  inputRef: RefObject<HTMLInputElement | null>
  cancelButtonRef: RefObject<HTMLButtonElement | null>
  stopButtonRef: RefObject<HTMLButtonElement | null>
  text: string
  listName?: string
  busy: boolean
  mode?: ActionMode
  sttReady?: boolean
  voiceState: VoiceState
  recordingSeconds: number
  onEdit: (text: string) => void
  onSend: () => void
  onStartVoice: () => void
  onStopVoice: () => void
  onCancelVoice: () => void
}) {
  const voiceActive = voiceState !== 'idle'
  const islandClass = voiceState === 'recording' ? 'command-island is-recording' : 'command-island'
  const dictateTitle = mode === 'mock'
    ? 'Dictate command (Demo mode: speech-to-text unavailable)'
    : sttReady
      ? 'Dictate a task command (sends recorded audio to OpenAI)'
      : 'Dictate command (configure API key and STT model in Settings)'

  return (
    <form className={islandClass} aria-busy={busy || voiceState === 'requesting' || voiceState === 'transcribing'} onSubmit={event => {
      event.preventDefault()
      if (!busy && !voiceActive && listName && text.trim()) onSend()
    }}>
      <Icon name="waveform" size={20} className={voiceState === 'recording' ? 'island-wave-active' : undefined} />
      <input ref={inputRef} value={text} disabled={!listName} readOnly={busy} hidden={voiceActive}
        aria-label={`Task command in ${listName ?? 'current list'}`}
        placeholder={`Type a task in ${listName ?? 'Inbox'}`}
        title="Try Add tea, Complete tea or Delete tea. Press Enter to send."
        maxLength={500} autoComplete="off" enterKeyHint="send"
        onChange={event => onEdit(event.target.value)} />

      {voiceActive ? (
        <>
          <span className="island-voice-status">
            {voiceState === 'recording' && <span className="island-rec-dot" aria-hidden="true" />}
            <span className="island-voice-label">
              {voiceState === 'requesting'
                ? 'Microphone…'
                : voiceState === 'recording'
                  ? 'Listening'
                  : 'Transcribing…'}
            </span>
            {voiceState === 'recording' && (
              <span className="island-voice-timer" aria-hidden="true">
                {formatRecordingTime(recordingSeconds)}
              </span>
            )}
          </span>
          <button
            ref={cancelButtonRef}
            type="button"
            aria-label={voiceState === 'transcribing' ? 'Cancel transcription' : 'Cancel recording'}
            title="Cancel (Escape)"
            onClick={onCancelVoice}
          >
            <Icon name="close" size={14} />
          </button>
          {voiceState === 'recording' ? (
            <button
              ref={stopButtonRef}
              type="button"
              className="island-stop-button"
              aria-label="Stop and transcribe"
              title="Stop and transcribe"
              onClick={onStopVoice}
            >
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button
              type="button"
              disabled
              aria-label={voiceState === 'requesting' ? 'Requesting microphone' : 'Transcribing'}
            >
              <Icon name="mic" size={16} />
            </button>
          )}
        </>
      ) : (
        <>
          <button type="button" disabled aria-label="Attach" title="Attach unavailable">
            <Icon name="plus" size={16} />
          </button>
          {text.trim() ? (
            <button type="submit" disabled={busy || !listName} aria-label="Send command">
              <Icon name="chevronRight" size={16} />
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !listName}
              aria-label="Dictate command"
              title={dictateTitle}
              onClick={onStartVoice}
            >
              <Icon name="mic" size={16} />
            </button>
          )}
        </>
      )}

      {mode === 'mock' && <span className="demo-badge">Demo</span>}
      {mode === 'live' && <span className="demo-badge is-live">Live</span>}
    </form>
  )
}
