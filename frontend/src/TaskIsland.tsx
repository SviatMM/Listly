import type { RefObject } from 'react'
import { Icon } from './icons'

export function TaskIsland({ inputRef, text, listName, busy, demo, onEdit, onSend }: {
  inputRef: RefObject<HTMLInputElement | null>
  text: string
  listName?: string
  busy: boolean
  demo: boolean
  onEdit: (text: string) => void
  onSend: () => void
}) {
  return (
    <form className="command-island" aria-busy={busy} onSubmit={event => {
      event.preventDefault()
      if (!busy && listName && text.trim()) onSend()
    }}>
      <Icon name="waveform" size={20} />
      <input ref={inputRef} value={text} disabled={!listName} readOnly={busy}
        aria-label={`Task command in ${listName ?? 'current list'}`}
        placeholder={`Type a task in ${listName ?? 'Inbox'}`}
        title="Try Add tea, Complete tea or Delete tea. Press Enter to send."
        maxLength={500} autoComplete="off" enterKeyHint="send"
        onChange={event => onEdit(event.target.value)} />
      <button type="button" disabled aria-label="Attach" title="Attach unavailable">
        <Icon name="plus" size={16} />
      </button>
      {text.trim() ? (
        <button type="submit" disabled={busy || !listName} aria-label="Send command">
          <Icon name="chevronRight" size={16} />
        </button>
      ) : (
        <button type="button" disabled aria-label="Dictate" title="Dictate unavailable">
          <Icon name="mic" size={16} />
        </button>
      )}
      {demo && <span className="demo-badge">Demo</span>}
    </form>
  )
}
