import type { ActionMode, SettingsUpdate, SpeechLanguage } from './api'

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const PRINTABLE_ASCII_PATTERN = /^[\x21-\x7e]{1,256}$/

export type SettingsDraft = {
  actionMode: ActionMode
  apiKey: string
  modelName: string
  sttModel: string
  speechLanguage: SpeechLanguage
}

export function validateSettingsDraft(draft: Pick<SettingsDraft, 'apiKey' | 'modelName' | 'sttModel'>): string | null {
  const key = draft.apiKey.trim()
  if (key && !PRINTABLE_ASCII_PATTERN.test(key)) {
    return 'API key must use printable ASCII characters without spaces.'
  }
  const model = draft.modelName.trim()
  if (model && !MODEL_ID_PATTERN.test(model)) {
    return 'Command model ID contains unsupported characters.'
  }
  const stt = draft.sttModel.trim()
  if (stt && !MODEL_ID_PATTERN.test(stt)) {
    return 'Speech-to-text model ID contains unsupported characters.'
  }
  return null
}

export function buildSettingsPatch(draft: SettingsDraft): SettingsUpdate {
  const patch: SettingsUpdate = {
    action_mode: draft.actionMode,
    model_name: draft.modelName.trim() || null,
    stt_model: draft.sttModel.trim() || null,
    speech_language: draft.speechLanguage,
  }
  const trimmedKey = draft.apiKey.trim()
  if (trimmedKey) {
    patch.api_key = trimmedKey
  }
  return patch
}
