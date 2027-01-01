import { useRef, type RefObject } from 'react'
import { fileTypes, type ActionMode } from './api'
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
  fileCount,
  onAttach,
  onSendHint,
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
  fileCount: number
  onAttach: (files: File[]) => void
  onSendHint: () => void
  onSend: () => void
  onStartVoice: () => void
  onStopVoice: () => void
  onCancelVoice: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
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
      if (fileCount) onSendHint()
      else if (!busy && !voiceActive && listName && text.trim()) onSend()
    }}>
      <Icon name="waveform" size={20} className={voiceState === 'recording' ? 'island-wave-active' : undefined} />
      <input ref={inputRef} value={text} disabled={!listName} readOnly={busy} hidden={voiceActive}
        aria-label={`Task command in ${listName ?? 'current list'}`}
        placeholder={`Type a task in ${listName ?? 'Inbox'}`}
        title={fileCount ? 'Review files and use Send.' : 'Enter one command, such as “Add tea tomorrow at 11:00”. Press Enter to send.'}
        maxLength={500} autoComplete="off" enterKeyHint="send"
        onChange={event => onEdit(event.target.value)} />
      <input hidden type="file" multiple ref={picker} accept={fileTypes} disabled={busy || voiceActive}
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (files.length) onAttach(files)
        }} />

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
          <button type="button" disabled={busy || fileCount >= 3} aria-label="Attach" title="Choose files · up to 3, 5 MiB each"
            onClick={() => picker.current?.click()}>
            <Icon name="plus" size={16} />
          </button>
          {text.trim() ? (
            <button type={fileCount ? 'button' : 'submit'} onClick={fileCount ? onSend : undefined}
              disabled={busy || !listName || (fileCount > 0 && mode !== 'live')} aria-label="Send command"
              aria-describedby={fileCount ? 'attachment-disclosure' : undefined}
              className={fileCount ? 'file-send' : undefined}>
              {fileCount ? 'Send' : <Icon name="chevronRight" size={16} />}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !listName}
              aria-label="Dictate command"
              aria-disabled={mode !== 'live' || !sttReady}
              title={dictateTitle}
              onClick={onStartVoice}
            >
              <Icon name="mic" size={16} />
            </button>
          )}
        </>
      )}

      {mode === 'mock' && <span className="demo-badge">Demo</span>}
    </form>
  )
}
