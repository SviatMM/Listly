import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { PermissionMode, ServerSettings, SettingsUpdate, SpeechLanguage, TaskList } from './api'
import { getMessages } from './i18n.ts'
import {
  PRESET_IDS,
  THEME_PRESETS,
  type InterfaceLanguage,
  type Preferences,
  type ThemePreset,
} from './preferences.ts'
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

function ThemePreview({ theme, preset }: { theme: Preferences['theme']; preset: ThemePreset }) {
  const colors = THEME_PRESETS[preset]
  const light = theme === 'Light'
  const base = light ? colors.light : colors.dark
  return (
    <svg viewBox="0 0 98 70" className="theme-preview" aria-hidden="true">
      <rect width="98" height="70" rx="11" fill={base.shell} />
      <rect x="8" y="9" width="82" height="52" rx="5" fill={base.canvas} />
      {theme === 'System' && <>
        <path d="M49 0H11Q0 0 0 11v48q0 11 11 11h38Z" fill={colors.light.shell} />
        <path d="M49 9H13q-5 0-5 5v42q0 5 5 5h36Z" fill={colors.light.canvas} />
      </>}
      <rect x="11" y="12" width="17" height="46" rx="3" fill={theme === 'Dark' ? colors.dark.sidebar : colors.light.sidebar} />
      <path d="M14 18h11" stroke={theme === 'Dark' ? colors.dark.accent : colors.light.accent} strokeWidth="2" />
      <path d="M73 18h11" stroke={base.accent} strokeWidth="2" />
      <path d="M14 24h11M14 30h11M34 17h22M42 30h31M42 40h39M42 50h24" stroke="#999" strokeWidth="2" />
      <path d="M34 30h4M34 40h4M34 50h4" stroke="#949494" strokeWidth="4" />
    </svg>
  )
}

function Appearance({ preferences, onPreference }: Pick<Props, 'preferences' | 'onPreference'>) {
  const t = getMessages(preferences.language).settings
  const palette = THEME_PRESETS[preferences.preset]
  const swatches = [
    { key: 'accent', label: t.accent, cssVar: 'var(--accent)', dark: palette.dark.accent, light: palette.light.accent },
    { key: 'canvas', label: t.background, cssVar: 'var(--bg-canvas)', dark: palette.dark.canvas, light: palette.light.canvas },
    { key: 'ink', label: t.foreground, cssVar: 'var(--ink)', dark: palette.dark.ink, light: palette.light.ink },
  ] as const

  return (
    <>
      <section className="setting-panel color-mode">
        <div>{t.colorMode}<p>{t.colorModeHint}</p></div>
        <div className="theme-options">
          {(['System', 'Light', 'Dark'] as const).map(theme => (
            <button type="button" key={theme} aria-pressed={preferences.theme === theme}
              onClick={() => onPreference({ theme })}>
              <ThemePreview theme={theme} preset={preferences.preset} />{t.colorModes[theme]}
            </button>
          ))}
        </div>
      </section>
      <section className="setting-panel">
        <Row label={t.themePreset}>
          <span className="model-select">
            <select
              aria-label={t.themePreset}
              value={preferences.preset}
              onChange={event => onPreference({ preset: event.target.value as ThemePreset })}
            >
              {PRESET_IDS.map(id => (
                <option key={id} value={id}>{t.presets[id]}</option>
              ))}
            </select>
            <Icon name="chevronDown" size={15} />
          </span>
        </Row>
        {swatches.map(({ key, label, cssVar, dark, light }) => (
          <Row key={key} label={label}>
            <span className="swatch">
              <i style={{ background: cssVar }} />
              <span className="dark-code">{dark}</span>
              <span className="light-code">{light}</span>
            </span>
          </Row>
        ))}
      </section>
    </>
  )
}

function ModelSettings({ settings, voice, lang, onSave }: {
  settings: ServerSettings
  voice: boolean
  lang: InterfaceLanguage
  onSave: Props['onSave']
}) {
  const t = getMessages(lang).settings
  const savedModel = voice ? settings.stt_model : settings.model_name
  const { options, initial, legacy } = modelChoice(voice, savedModel)
  const [model, setModel] = useState(initial)
  const [language, setLanguage] = useState(settings.speech_language)
  const [instructions, setInstructions] = useState(settings.instructions ?? '')
  const instructionIssue = instructionsError(instructions, lang)
  const [setup, setSetup] = useState(false)
  const [invalid, setInvalid] = useState('')
  const keyField = useRef<HTMLInputElement>(null)
  const setupButton = useRef<HTMLButtonElement>(null)
  const hasKey = settings.has_model_api_key || settings.has_stt_api_key
  const modelSelect = (
    <span className="model-select">
      <select aria-label={voice ? t.sttModel : t.commandModel} aria-describedby="model-help"
        value={model} onChange={event => { setModel(event.target.value); setInvalid('') }}>
        {legacy && <option disabled value={initial}>{t.legacyModelOption(initial)}</option>}
        {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        <option value="">{t.notConfigured}</option>
      </select>
      <Icon name="chevronDown" size={15} />
    </span>
  )
  const help = legacy && model === initial
    ? t.helpLegacy(initial)
    : !model ? savedModel ? t.helpClear
      : voice ? t.helpSelectStt : t.helpSelectLlm
    : model === 'gpt-6-luna' ? t.helpLuna
    : model === 'gpt-6.3-astra' ? t.helpAstra
    : t.helpGeneral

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
      setInvalid(t.restartToSaveInstructions)
      return
    }
    const apiKey = keyField.current?.value.trim() ?? ''
    const error = validateSettingsDraft({ apiKey, modelName: voice ? '' : model, sttModel: voice ? model : '' }, lang)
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
            <Row label={t.speechLanguage}>
              <span className="model-select">
                <select aria-label={t.speechLanguage} value={language}
                  onChange={event => setLanguage(event.target.value as SpeechLanguage)}>
                  <option value="auto">{t.speechAuto}</option>
                  <option value="uk">{t.speechUk}</option>
                  <option value="en">{t.speechEn}</option>
                </select>
                <Icon name="chevronDown" size={15} />
              </span>
            </Row>
            <Row label={t.microphone}>{t.systemDefault}</Row>
          </section>
          <section className="setting-panel">
            <Row label={t.sttModel}>{modelSelect}</Row>
            <Row label={t.spokenReplies}>{t.unavailable}</Row>
          </section>
        </>
      ) : (
        <>
          <section className="setting-panel">
            <Row label={t.provider}>OpenAI</Row>
            <Row label={t.model}>{modelSelect}</Row>
            <Row label={t.apiKey}>
              {settings.has_model_api_key ? t.savedOnServerKey : hasKey ? t.sttKeyOnly : t.notSet}
              <button className="secondary-button" type="button" aria-expanded={setup} ref={setupButton}
                onClick={() => { setSetup(!setup); setInvalid('') }}>{t.setup}</button>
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
              <Row label={t.openAiKey}>
                <input ref={keyField} type="password" maxLength={256} autoFocus autoComplete="off"
                  spellCheck={false} aria-label={t.openAiKey} placeholder={hasKey ? t.replaceKey : t.enterKey} />
              </Row>
              <p>{t.keyStorageNote}</p>
              {hasKey && <button className="secondary-button" type="button" onClick={async () => {
                if (await onSave({ clear_api_key: true })) setSetup(false)
              }}>{t.removeSavedKey}</button>}
            </section>
          )}
          <h2><label htmlFor="title-instructions">{t.instructions}</label></h2>
          <p id="instructions-help">{t.instructionsHelp}</p>
          <textarea className="instructions" id="title-instructions" value={instructions}
            placeholder={t.instructionsPlaceholder}
            aria-describedby="instructions-help instructions-count" aria-invalid={!!instructionIssue}
            onChange={event => { setInstructions(event.target.value); setInvalid('') }} />
          <p id="instructions-count">{Array.from(instructions).length} / {MAX_INSTRUCTIONS}</p>
          {instructionIssue && <p role="alert">{instructionIssue}</p>}
        </>
      )}
      <p id="model-help">{help}{model !== initial && model && t.saveToApply}</p>
      {invalid && <p role="alert">{invalid}</p>}
      <div className="settings-actions">
        <button className="secondary-button" type="button" onClick={reset}>{t.reset}</button>
        <button className="primary-button" type="submit">{t.save}</button>
      </div>
    </form>
  )
}

function readiness(hasKey: boolean, model: string | null, lang: InterfaceLanguage, voice = false) {
  const t = getMessages(lang).settings
  if (!hasKey && !model) return t.readinessMissingBoth
  if (!hasKey) return t.readinessMissingKey
  if (!model) return t.readinessMissingModel
  return modelChoice(voice, model).legacy ? t.readinessLegacy : t.readinessReady(model)
}

export function Settings({ tab, settings, busy, loading, lists, defaultList, preferences, onPreference,
  onSave, error, notice, onRetry }: Props) {
  const lang = preferences.language
  const m = getMessages(lang)
  const t = m.settings
  const demo = settings?.action_mode === 'mock'
  return (
    <div className="settings">
      <h1 tabIndex={-1}>{m.nav.settingsTabs[tab]}</h1>
      {loading ? <p role="status">{t.loading}</p> : (
        <fieldset disabled={busy}>
          {tab === 'Appearance' ? <Appearance preferences={preferences} onPreference={onPreference} />
            : settings && (tab === 'General' ? (
              <section className="setting-panel">
                <Row label={t.demoMode} hint={demo ? t.demoHintOn : t.demoHintOff}>
                  <button className="demo-switch" type="button" role="switch" aria-checked={demo}
                    aria-label={t.demoMode} title={demo ? t.switchToLive : t.switchToDemo}
                    onClick={() => void onSave({ action_mode: demo ? 'live' : 'mock' })} />
                </Row>
                <Row label={t.permissions} hint={t.permissionHints[settings.ai_permissions]}>
                  <span className="model-select">
                    <select
                      aria-label={t.permissions}
                      value={settings.ai_permissions}
                      onChange={e => void onSave({ ai_permissions: e.target.value as PermissionMode })}
                    >
                      {(['limited', 'standard', 'full'] as const).map(level => (
                        <option key={level} value={level}>{t.permissionLevels[level]}</option>
                      ))}
                    </select>
                    <Icon name="chevronDown" size={15} />
                  </span>
                </Row>
                <Row label={t.interfaceLanguage}>
                  <span className="model-select">
                    <select
                      aria-label={t.interfaceLanguage}
                      value={preferences.language}
                      onChange={e => onPreference({ language: e.target.value as InterfaceLanguage })}
                    >
                      <option value="en">English</option>
                      <option value="uk">Українська</option>
                    </select>
                    <Icon name="chevronDown" size={15} />
                  </span>
                </Row>
                <Row label={t.defaultList}>
                  <span className="model-select">
                    <select aria-label={t.defaultList} value={defaultList?.id ?? ''} disabled={!lists.length}
                      onChange={e => onPreference({ defaultList: Number(e.target.value) })}>
                      {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
                    </select>
                    <Icon name="chevronDown" size={15} />
                  </span>
                </Row>
                <Row label={t.timeFormat}>
                  <div className="settings-segmented">
                    {[false, true].map(use24 => (
                      <button type="button" key={String(use24)} aria-pressed={preferences.use24 === use24}
                        onClick={() => onPreference({ use24 })}>{use24 ? t.time24 : t.time12}</button>
                    ))}
                  </div>
                </Row>
              </section>
            ) : <ModelSettings key={tab} voice={tab === 'Voice'} lang={lang} settings={settings} onSave={onSave} />)}
        </fieldset>
      )}
      {settings && !loading && tab === 'General' && (
        <div className="saved-config" aria-label={t.serverConfigAria} role="group">
          <p>{t.commandsLabel} {readiness(settings.has_model_api_key, settings.model_name, lang)}</p>
          <p>{t.speechLabel} {readiness(settings.has_stt_api_key, settings.stt_model, lang, true)}</p>
          <p>{t.savedConfigNote}</p>
        </div>
      )}
      {tab !== 'Appearance' && !!settings?.env_overrides.length && <p>{t.envOverrides(settings.env_overrides)}</p>}
      {error && <p role="alert">{error} <button type="button" className="secondary-button" disabled={busy} onClick={onRetry}>{t.reloadSettings}</button></p>}
      <p role="status">{notice}</p>
    </div>
  )
}
