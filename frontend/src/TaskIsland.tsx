import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { fileTypes, type ActionMode } from './api'
import { getMessages } from './i18n.ts'
import { Icon } from './icons'
import type { InterfaceLanguage } from './preferences'
import { formatRecordingTime, type VoiceState } from './voice'
import './island.css'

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
  sending,
  details,
  lang = 'en',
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
  sending: boolean
  details?: ReactNode
  lang?: InterfaceLanguage
  onAttach: (files: File[]) => void
  onSendHint: () => void
  onSend: () => void
  onStartVoice: () => void
  onStopVoice: () => void
  onCancelVoice: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  // Measure the natural content, never the animated wrapper. A new target can
  // interrupt an in-flight transition without timers or stale copies of files.
  useLayoutEffect(() => {
    const content = body.current!
    const clip = content.parentElement!
    const observer = new ResizeObserver(() => {
      clip.style.height = content.offsetHeight + 'px'
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  const t = getMessages(lang).island
  const voiceActive = voiceState !== 'idle'
  const hasText = Boolean(text.trim())
  const canSend = fileCount ? mode === 'live' && (hasText || !clarifying) : hasText
  const islandClass = [
    'command-island',
    voiceState === 'recording' ? 'is-recording' : '',
    details ? 'is-expanded' : '',
  ].filter(Boolean).join(' ')
  const dictateTitle = mode === 'mock'
    ? t.dictateDemo
    : sttReady
      ? t.dictateLive
      : t.dictateSetup

  return (
    <form className={islandClass} aria-busy={busy || voiceState === 'requesting' || voiceState === 'transcribing'} onSubmit={event => {
      event.preventDefault()
      if (busy || voiceActive || !listName) return
      if (fileCount) onSendHint()
      else if (hasText) onSend()
    }}>
      <div className="island-bar">
        <Icon name="waveform" size={20} className={voiceState === 'recording' ? 'island-wave-active' : undefined} />
        <input ref={inputRef} value={text} disabled={!listName} readOnly={busy} hidden={voiceActive}
          aria-label={t.commandAria(listName)}
          placeholder={clarifying ? t.placeholderClarify : fileCount ? t.placeholderNote : t.placeholderDefault(listName)}
          title={fileCount ? t.titleFiles : t.titleDefault}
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
            <span className="island-voice-status" role="status">
              {voiceState === 'recording' && <span className="island-rec-dot" aria-hidden="true" />}
              <span className="island-voice-label">
                {voiceState === 'requesting'
                  ? t.voiceRequesting
                  : voiceState === 'recording'
                    ? t.voiceListening
                    : t.voiceTranscribing}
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
              aria-label={voiceState === 'transcribing' ? t.cancelTranscription : t.cancelRecording}
              title={t.cancelShortcut}
              onClick={onCancelVoice}
            >
              <Icon name="close" size={14} />
            </button>
            {voiceState === 'recording' && (
              <button
                ref={stopButtonRef}
                type="button"
                className="island-btn island-stop-button"
                aria-label={t.stopAndTranscribe}
                title={t.stopAndTranscribe}
                onClick={onStopVoice}
              >
                <Icon name="stop" size={14} />
              </button>
            )}
          </>
        ) : (
          <>
            <button type="button" className="island-btn" disabled={busy || fileCount >= 3} aria-label={t.attach} title={t.attachTitle}
              onClick={() => picker.current?.click()}>
              <Icon name="plus" size={16} />
            </button>
            <button
              type="button"
              className="island-btn"
              disabled={busy || !listName}
              aria-label={t.dictateAria}
              aria-disabled={mode !== 'live' || !sttReady}
              title={dictateTitle}
              onClick={onStartVoice}
            >
              <Icon name="mic" size={16} />
            </button>
          </>
        )}
        <button
          type={fileCount ? 'button' : 'submit'}
          onClick={fileCount ? onSend : undefined}
          disabled={busy || voiceActive || !listName || !canSend}
          aria-label={sending ? t.sending : fileCount ? t.sendFilesAria : t.sendCommandAria}
          aria-describedby={fileCount ? 'attachment-disclosure' : undefined}
          title={fileCount ? mode === 'live' ? t.disclosureLive : t.disclosureDemo : t.sendCommandAria}
          className="island-btn island-send"
        >
          {sending ? <span className="island-spinner" aria-hidden="true" /> : <Icon name="chevronRight" size={16} />}
        </button>
      </div>
      <div className="island-clip">
        <div ref={body} className="island-content">{details}</div>
      </div>
      <span role="status" className="sr-only">{sending ? t.sending : ''}</span>

      {mode === 'mock' && <span className="demo-badge">{t.demoBadge}</span>}
    </form>
  )
}
