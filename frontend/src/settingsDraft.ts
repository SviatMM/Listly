import type { SettingsUpdate, SpeechLanguage } from './api'

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const PRINTABLE_ASCII_PATTERN = /^[\x21-\x7e]{1,256}$/

export type SettingsDraft = {
  apiKey: string
  modelName: string
  sttModel: string
}

export function validateSettingsDraft(draft: SettingsDraft): string | null {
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

export function buildSettingsPatch(draft: { voice: true; model: string; language: SpeechLanguage } |
  { voice: false; model: string; apiKey: string }): SettingsUpdate {
  const id = draft.model.trim() || null
  if (draft.voice) return { stt_model: id, speech_language: draft.language }
  const key = draft.apiKey.trim()
  return key ? { model_name: id, api_key: key } : { model_name: id }
}
