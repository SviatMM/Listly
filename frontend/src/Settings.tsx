import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { ServerSettings, SettingsUpdate, SpeechLanguage, TaskList } from './api'
import type { Preferences } from './preferences'
import type { SettingsTab } from './TaskNavigation'
import { Icon } from './icons'
import { buildSettingsPatch, instructionsError, MAX_INSTRUCTIONS, modelChoice, validateSettingsDraft } from './settingsDraft'
import './settings.css'

type Props = {
  tab: SettingsTab
  settings?: ServerSettings
  busy: boolean
  loading: boolean
  error: string
  notice: string
  lists: TaskList[]
  preferences: Preferences
  defaultList?: TaskList
  onPreference: (patch: Partial<Preferences>) => void
  onSave: (patch: SettingsUpdate) => Promise<boolean>
  onRetry: () => void
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <span>{label}</span>
      {hint && <small>{hint}</small>}
      <div className="setting-value">{children}</div>
    </div>
  )
}

function ThemePreview({ theme }: { theme: Preferences['theme'] }) {
  const light = theme === 'Light'
  return (
    <svg viewBox="0 0 98 70" className="theme-preview" aria-hidden="true">
      <rect width="98" height="70" rx="11" fill={light ? '#ebebeb' : '#353535'} />
      <rect x="8" y="9" width="82" height="52" rx="5" fill={light ? '#fff' : '#111'} />
      {theme === 'System' && <>
        <path d="M49 0H11Q0 0 0 11v48q0 11 11 11h38Z" fill="#ebebeb" />
        <path d="M49 9H13q-5 0-5 5v42q0 5 5 5h36Z" fill="#fff" />
      </>}
      <rect x="11" y="12" width="17" height="46" rx="3" fill={theme === 'Dark' ? '#282828' : '#eee'} />
      <path d="M14 18h11M73 18h11" stroke="var(--accent)" strokeWidth="2" />
      <path d="M14 24h11M14 30h11M34 17h22M42 30h31M42 40h39M42 50h24" stroke="#999" strokeWidth="2" />
      <path d="M34 30h4M34 40h4M34 50h4" stroke="#949494" strokeWidth="4" />
    </svg>
  )
}

function Appearance({ preferences, onPreference }: Pick<Props, 'preferences' | 'onPreference'>) {
  return (
    <>
      <section className="setting-panel color-mode">
        <div>Color Mode<p>Match your system or choose a fixed mode.</p></div>
        <div className="theme-options">
          {(['System', 'Light', 'Dark'] as const).map(theme => (
            <button type="button" key={theme} aria-pressed={preferences.theme === theme}
              onClick={() => onPreference({ theme })}>
              <ThemePreview theme={theme} />{theme}
            </button>
          ))}
        </div>
      </section>
      <section className="setting-panel">
        <Row label="Theme preset">NovaStory</Row>
        {['Accent', 'Background', 'Foreground'].map((label, index) => (
          <Row key={label} label={label}>
            <span className="swatch">
              <i style={{ background: ['var(--accent)', 'var(--bg-canvas)', 'var(--ink)'][index] }} />
              {index === 0 ? '#0169CC' : <><span className="dark-code">{index === 1 ? '#111111' : '#F2F2F2'}</span>
                <span className="light-code">{index === 1 ? '#FFFFFF' : '#202020'}</span></>}
            </span>
          </Row>
        ))}
      </section>
    </>
  )
}

function ModelSettings({ settings, voice, onSave }: {
  settings: ServerSettings
  voice: boolean
  onSave: Props['onSave']
}) {
  const savedModel = voice ? settings.stt_model : settings.model_name
  const { options, initial, legacy } = modelChoice(voice, savedModel)
  const [model, setModel] = useState(initial)
  const [language, setLanguage] = useState(settings.speech_language)
  const [instructions, setInstructions] = useState(settings.instructions ?? '')
  const instructionIssue = instructionsError(instructions)
  const [setup, setSetup] = useState(false)
  const [invalid, setInvalid] = useState('')
  const keyField = useRef<HTMLInputElement>(null)
  const setupButton = useRef<HTMLButtonElement>(null)
  const hasKey = settings.has_model_api_key || settings.has_stt_api_key
  const modelSelect = (
    <span className="model-select">
      <select aria-label={voice ? 'Speech-to-text model' : 'Command model'} aria-describedby="model-help"
        value={model} onChange={event => { setModel(event.target.value); setInvalid('') }}>
        {legacy && <option disabled value={initial}>Legacy · {initial}</option>}
        {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        <option value="">Not configured</option>
      </select>
      <Icon name="chevronDown" size={15} />
    </span>
  )
  const help = legacy && model === initial
    ? 'Saved model outside this list: ' + initial + '. Choose a supported model to save changes.'
    : !model ? savedModel ? 'Save to clear the configured model.'
      : voice ? 'Select GPT-Transcribe and save to configure dictation.' : 'Select GPT-6 Luna and save for lower-cost commands.'
    : model === 'gpt-6-luna' ? 'Recommended for lower cost. Access depends on your OpenAI project.'
    : model === 'gpt-6.3-astra' ? 'Higher cost. Check model access and limits in your OpenAI project.'
    : 'Access and usage limits depend on your OpenAI project.'

  function reset() {
    if (setup) setupButton.current?.focus()
    setSetup(false)
    setModel(initial)
    setInstructions(settings.instructions ?? '')
    setLanguage(settings.speech_language)
    setInvalid('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!voice && instructionIssue) return
    const changed = !voice && instructions.trim() !== (settings.instructions ?? '')
    if (changed && settings.instructions === undefined) {
      setInvalid('Restart the local API and reopen Settings to save instructions.')
      return
    }
    const apiKey = keyField.current?.value.trim() ?? ''
    const error = validateSettingsDraft({ apiKey, modelName: voice ? '' : model, sttModel: voice ? model : '' })
    setInvalid(error ?? '')
    if (error) return
    const ok = await onSave(buildSettingsPatch(voice
      ? { voice, model, language }
      : { voice, model, apiKey, instructions: changed ? instructions : undefined }))
    if (ok) {
      setSetup(false)
      setModel(model.trim())
      setInstructions(instructions.trim())
    }
  }

  return (
    <form onSubmit={submit} autoComplete="off">
      {voice ? (
        <>
          <section className="setting-panel">
            <Row label="Speech recognition language">
              <select aria-label="Speech recognition language" value={language}
                onChange={event => setLanguage(event.target.value as SpeechLanguage)}>
                <option value="auto">Auto</option>
                <option value="uk">Ukrainian</option>
                <option value="en">English</option>
              </select>
            </Row>
            <Row label="Microphone">System default</Row>
          </section>
          <section className="setting-panel">
            <Row label="Speech-to-text model">{modelSelect}</Row>
            <Row label="Spoken replies">Unavailable</Row>
          </section>
        </>
      ) : (
        <>
          <section className="setting-panel">
            <Row label="Provider">OpenAI</Row>
            <Row label="Model">{modelSelect}</Row>
            <Row label="API Key">
              {settings.has_model_api_key ? 'Saved on server' : hasKey ? 'STT key only' : 'Not set'}
              <button className="secondary-button" type="button" aria-expanded={setup} ref={setupButton}
                onClick={() => { setSetup(!setup); setInvalid('') }}>Setup</button>
            </Row>
          </section>
          {setup && (
            <section className="setting-panel key-setup" onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                setSetup(false)
                setInvalid('')
                setupButton.current?.focus()
              }
            }}>
              <Row label="OpenAI API key">
                <input ref={keyField} type="password" maxLength={256} autoFocus autoComplete="off"
                  spellCheck={false} aria-label="OpenAI API key" placeholder={hasKey ? 'Replace saved key' : 'Enter key'} />
              </Row>
              <p>Saved only on the local server. The saved key is never sent back to this browser.</p>
              {hasKey && <button className="secondary-button" type="button" onClick={async () => {
                if (await onSave({ clear_api_key: true })) setSetup(false)
              }}>Remove saved key</button>}
            </section>
          )}
          <h2><label htmlFor="title-instructions">Instructions</label></h2>
          <p id="instructions-help">In Live, OpenAI uses these preferences for new task titles only. Review before creating.</p>
          <textarea className="instructions" id="title-instructions" value={instructions}
            placeholder="Write short task titles in English. Start with a verb."
            aria-describedby="instructions-help instructions-count" aria-invalid={!!instructionIssue}
            onChange={event => { setInstructions(event.target.value); setInvalid('') }} />
          <p id="instructions-count">{Array.from(instructions).length} / {MAX_INSTRUCTIONS}</p>
          {instructionIssue && <p role="alert">{instructionIssue}</p>}
        </>
      )}
      <p id="model-help">{help}{model !== initial && model && ' Save to apply.'}</p>
      {invalid && <p role="alert">{invalid}</p>}
      <div className="settings-actions">
        <button className="secondary-button" type="button" onClick={reset}>Reset</button>
        <button className="primary-button" type="submit">Save</button>
      </div>
    </form>
  )
}

function readiness(hasKey: boolean, model: string | null, voice = false) {
  if (!hasKey && !model) return '· key and model missing'
  if (!hasKey) return '· key missing'
  if (!model) return '· model missing'
  return modelChoice(voice, model).legacy ? '· legacy model' : '· ' + model + ' and key saved'
}

export function Settings({ tab, settings, busy, loading, lists, defaultList, preferences, onPreference,
  onSave, error, notice, onRetry }: Props) {
  const demo = settings?.action_mode === 'mock'
  return (
    <div className="settings">
      <h1 tabIndex={-1}>{tab}</h1>
      {loading ? <p role="status">Loading settings…</p> : (
        <fieldset disabled={busy}>
          {tab === 'Appearance' ? <Appearance preferences={preferences} onPreference={onPreference} />
            : settings && (tab === 'General' ? (
              <section className="setting-panel">
                <Row label="Demo mode" hint={demo ? 'Local mock · Turn off for Live (OpenAI)' : 'Live · Commands and recordings go to OpenAI'}>
                  <button className="demo-switch" type="button" role="switch" aria-checked={demo}
                    aria-label="Demo mode" title={demo ? 'Switch to Live (OpenAI)' : 'Switch to local Demo'}
                    onClick={() => void onSave({ action_mode: demo ? 'live' : 'mock' })} />
                </Row>
                <Row label="Interface language">English</Row>
                <Row label="Default task list">
                  <select aria-label="Default task list" value={defaultList?.id ?? ''} disabled={!lists.length}
                    onChange={e => onPreference({ defaultList: Number(e.target.value) })}>
                    {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
                  </select>
                </Row>
                <Row label="Time format">
                  <div className="settings-segmented">
                    {[false, true].map(use24 => (
                      <button type="button" key={String(use24)} aria-pressed={preferences.use24 === use24}
                        onClick={() => onPreference({ use24 })}>{use24 ? '24 h' : '12 h'}</button>
                    ))}
                  </div>
                </Row>
              </section>
            ) : <ModelSettings key={tab} voice={tab === 'Voice'} settings={settings} onSave={onSave} />)}
        </fieldset>
      )}
      {settings && !loading && tab === 'General' && (
        <div className="saved-config" aria-label="Server configuration" role="group">
          <p>Commands {readiness(settings.has_model_api_key, settings.model_name)}</p>
          <p>Speech {readiness(settings.has_stt_api_key, settings.stt_model, true)}</p>
          <p>Saved configuration only. API access has not been tested.</p>
        </div>
      )}
      {!!settings?.env_overrides.length && <p>Server environment overrides apply again on restart: {settings.env_overrides.join(', ')}.</p>}
      {error && <p role="alert">{error} <button type="button" className="secondary-button" disabled={busy} onClick={onRetry}>Reload settings</button></p>}
      <p role="status">{notice}</p>
    </div>
  )
}
