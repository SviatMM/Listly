import { useRef, type ReactNode, type RefObject } from 'react'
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
  clarifying,
  expanded,
  drawer,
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
  clarifying?: boolean
  expanded: boolean
  drawer?: ReactNode
  onAttach: (files: File[]) => void
  onSendHint: () => void
  onSend: () => void
  onStartVoice: () => void
  onStopVoice: () => void
  onCancelVoice: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const voiceActive = voiceState !== 'idle'
  const hasText = Boolean(text.trim())
  const islandClass = [
    'command-island',
    voiceState === 'recording' ? 'is-recording' : '',
    expanded ? 'is-expanded' : '',
  ].filter(Boolean).join(' ')
  const dictateTitle = mode === 'mock'
    ? 'Dictate command (Demo mode: speech-to-text unavailable)'
    : sttReady
      ? 'Dictate a task command (sends recorded audio to OpenAI)'
      : 'Dictate command (configure API key and STT model in Settings)'

  return (
    <form className={islandClass} aria-busy={busy || voiceState === 'requesting' || voiceState === 'transcribing'} onSubmit={event => {
      event.preventDefault()
      if (fileCount) onSendHint()
      else if (!busy && !voiceActive && listName && hasText) onSend()
    }}>
      <div className="island-bar">
        <Icon name="waveform" size={20} className={voiceState === 'recording' ? 'island-wave-active' : undefined} />
        <input ref={inputRef} value={text} disabled={!listName} readOnly={busy} hidden={voiceActive}
          aria-label={`Task command in ${listName ?? 'current list'}`}
          placeholder={clarifying ? 'Reply to clarify…' : fileCount ? 'Optional note…' : `Type a task in ${listName ?? 'Inbox'}`}
          title={fileCount ? 'Click Send to draft one task from attached files.' : 'Enter one task or command. Press Enter to send.'}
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
              className="island-btn"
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
                className="island-btn island-stop-button"
                aria-label="Stop and transcribe"
                title="Stop and transcribe"
                onClick={onStopVoice}
              >
                <Icon name="stop" size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="island-btn island-primary-btn"
                disabled
                aria-label={voiceState === 'requesting' ? 'Requesting microphone' : 'Transcribing'}
              >
                <Icon name="mic" size={16} />
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="island-btn" disabled={busy || fileCount >= 3} aria-label="Attach" title="Choose files · up to 3, 5 MiB each"
              onClick={() => picker.current?.click()}>
              <Icon name="plus" size={16} />
            </button>
            {!hasText && (
              <button
                type="button"
                className={fileCount ? 'island-btn' : 'island-btn island-primary-btn'}
                disabled={busy || !listName}
                aria-label="Dictate command"
                aria-disabled={mode !== 'live' || !sttReady}
                title={dictateTitle}
                onClick={onStartVoice}
              >
                <Icon name="mic" size={16} />
              </button>
            )}
            {(hasText || fileCount > 0) && (
              <button
                type={fileCount ? 'button' : 'submit'}
                onClick={fileCount ? onSend : undefined}
                disabled={busy || !listName || (fileCount > 0 && mode !== 'live')}
                aria-label={fileCount ? 'Send files' : 'Send command'}
                aria-describedby={fileCount ? 'attachment-disclosure' : undefined}
                className={fileCount ? 'island-btn island-primary-btn file-send' : 'island-btn island-primary-btn'}
              >
                {fileCount ? 'Send' : <Icon name="chevronRight" size={16} />}
              </button>
            )}
          </>
        )}
      </div>

      {expanded && drawer && (
        <div className="island-drawer">
          {drawer}
        </div>
      )}

      {mode === 'mock' && <span className="demo-badge">Demo</span>}
    </form>
  )
}
