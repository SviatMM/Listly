import { useEffect, useRef, useState, type FormEvent, type ReactEventHandler, type RefObject } from 'react'
import type { ActionMode, ServerSettings, SettingsUpdate, SpeechLanguage } from './api'
import { Icon } from './icons'
import { buildSettingsPatch, validateSettingsDraft } from './settingsDraft'

export function SettingsDialog({
  dialogRef,
  closeButtonRef,
  open,
  settings,
  loading,
  saving,
  error,
  notice,
  onSave,
  onClose,
  onNativeClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>
  closeButtonRef: RefObject<HTMLButtonElement | null>
  open: boolean
  settings: ServerSettings | undefined
  loading: boolean
  saving: boolean
  error: string
  notice: string
  onSave: (patch: SettingsUpdate) => Promise<boolean>
  onClose: () => void
  onNativeClose: ReactEventHandler<HTMLDialogElement>
}) {
  const [mode, setMode] = useState<ActionMode>('mock')
  const [apiKey, setApiKey] = useState('')
  const [modelName, setModelName] = useState('')
  const [sttModel, setSttModel] = useState('')
  const [speechLanguage, setSpeechLanguage] = useState<SpeechLanguage>('auto')
  const [validationError, setValidationError] = useState('')
  const syncedOnOpen = useRef(false)

  useEffect(() => {
    if (!open) {
      // Never retain typed API key in memory once the dialog closes.
      syncedOnOpen.current = false
      setApiKey('')
      setValidationError('')
      return
    }
    if (!settings || loading || syncedOnOpen.current) return
    syncedOnOpen.current = true
    setMode(settings.action_mode)
    setModelName(settings.model_name ?? '')
    setSttModel(settings.stt_model ?? '')
    setSpeechLanguage(settings.speech_language)
  }, [open, settings, loading])

  const hasSavedKey = Boolean(settings?.has_model_api_key || settings?.has_stt_api_key)
  const missingItems: string[] = []
  if (settings?.action_mode === 'live') {
    if (!settings.has_model_api_key) missingItems.push('LLM API key')
    if (!settings.has_stt_api_key && settings.has_model_api_key) missingItems.push('STT API key')
    if (!settings.model_name) missingItems.push('command model')
    if (!settings.stt_model) missingItems.push('STT model')
  }

  const summaryText = !settings
    ? (loading ? 'Loading local server settings…' : 'Settings unavailable.')
    : settings.action_mode === 'mock'
      ? 'Demo mode active — local mock only, zero external requests.'
      : settings.llm_ready && settings.stt_ready
        ? 'Live mode configured on the local server.'
        : `Live mode selected — still needed: ${missingItems.join(', ')}.`

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || loading) return
    const draftError = validateSettingsDraft({ apiKey, modelName, sttModel })
    if (draftError) {
      setValidationError(draftError)
      return
    }
    setValidationError('')
    const patch = buildSettingsPatch({
      actionMode: mode,
      apiKey,
      modelName,
      sttModel,
      speechLanguage,
    })
    const ok = await onSave(patch)
    if (ok) {
      setApiKey('')
    }
  }

  async function handleClearKey() {
    if (saving || loading || !hasSavedKey) return
    setValidationError('')
    const ok = await onSave({ clear_api_key: true })
    if (ok) {
      setApiKey('')
    }
  }

  const displayError = validationError || error

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog settings-dialog"
      aria-labelledby="settings-heading"
      onCancel={event => {
        if (saving) event.preventDefault()
      }}
      onClose={event => {
        setApiKey('')
        setValidationError('')
        onNativeClose(event)
      }}
    >
      <form onSubmit={event => void handleSubmit(event)} noValidate>
        <div className="dialog-header">
          <h2 id="settings-heading">Settings</h2>
          <button
            ref={closeButtonRef}
            type="button"
            className="dialog-close"
            aria-label="Close settings"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        <fieldset className="dialog-fieldset" disabled={saving || loading}>
          <div className="dialog-body settings-body">
            <div className="settings-status-card" role="status" aria-live="polite">
              <p className="settings-status-summary">{summaryText}</p>
              {settings && (
                <div className="settings-status-grid">
                  <span className="settings-chip">
                    Key: {settings.has_model_api_key ? 'Saved on server' : settings.has_stt_api_key ? 'STT key only' : 'Not set'}
                  </span>
                  <span className="settings-chip">
                    LLM: {settings.action_mode === 'mock' ? 'Demo mock' : settings.llm_ready ? 'Ready' : 'Not ready'}
                  </span>
                  <span className="settings-chip">
                    STT: {settings.action_mode === 'mock' ? 'Off in Demo' : settings.stt_ready ? 'Ready' : 'Not ready'}
                  </span>
                </div>
              )}
              {settings && settings.env_overrides.length > 0 && (
                <p className="settings-env-warning">
                  Process env overrides ({settings.env_overrides.join(', ')}) apply again on server restart unless unset.
                </p>
              )}
            </div>

            <div className="settings-field">
              <span className="settings-label" id="settings-mode-label">Action mode</span>
              <div className="settings-segmented" role="group" aria-labelledby="settings-mode-label">
                <button
                  type="button"
                  className={mode === 'mock' ? 'is-active' : undefined}
                  aria-pressed={mode === 'mock'}
                  onClick={() => setMode('mock')}
                >
                  Demo (Mock)
                </button>
                <button
                  type="button"
                  className={mode === 'live' ? 'is-active' : undefined}
                  aria-pressed={mode === 'live'}
                  onClick={() => setMode('live')}
                >
                  Live (OpenAI)
                </button>
              </div>
              <p className="settings-hint">
                {mode === 'mock'
                  ? 'Local mock runs without keys and never sends commands or audio externally.'
                  : 'Live mode sends command text (with bounded current-list titles) and recorded audio to OpenAI only when triggered.'}
              </p>
            </div>

            <div className="settings-field">
              <div className="settings-label-row">
                <label className="settings-label" htmlFor="settings-api-key">OpenAI API key</label>
                {hasSavedKey && (
                  <button
                    type="button"
                    className="settings-inline-action"
                    onClick={() => void handleClearKey()}
                  >
                    Remove saved key
                  </button>
                )}
              </div>
              <input
                id="settings-api-key"
                className="settings-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={256}
                value={apiKey}
                placeholder={hasSavedKey ? 'Saved on server · enter new key to replace' : 'Enter OpenAI API key'}
                onChange={event => setApiKey(event.target.value)}
              />
              <p className="settings-hint">
                Saved only on the local backend ({settings?.storage ?? 'backend/.env'}, 0600). Never returned to the browser, localStorage, or logs.
              </p>
            </div>

            <div className="settings-models-row">
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-model-name">Command model</label>
                <input
                  id="settings-model-name"
                  className="settings-input"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={128}
                  value={modelName}
                  placeholder="MODEL_NAME"
                  onChange={event => setModelName(event.target.value)}
                />
              </div>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-stt-model">Speech-to-text model</label>
                <input
                  id="settings-stt-model"
                  className="settings-input"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={128}
                  value={sttModel}
                  placeholder="STT_MODEL"
                  onChange={event => setSttModel(event.target.value)}
                />
              </div>
            </div>

            <div className="settings-field">
              <span className="settings-label" id="settings-lang-label">Speech language</span>
              <div className="settings-segmented" role="group" aria-labelledby="settings-lang-label">
                {([
                  ['auto', 'Auto'],
                  ['uk', 'Ukrainian'],
                  ['en', 'English'],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={speechLanguage === value ? 'is-active' : undefined}
                    aria-pressed={speechLanguage === value}
                    onClick={() => setSpeechLanguage(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {notice && !displayError && (
              <div role="status" className="dialog-draft-notice">
                {notice}
              </div>
            )}
            {displayError && (
              <div role="alert" className="dialog-error">
                {displayError}
              </div>
            )}
          </div>

          <div className="dialog-footer">
            <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>
              Close
            </button>
            <button type="submit" className="primary-button" disabled={saving || loading || !settings}>
              {saving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  )
}
