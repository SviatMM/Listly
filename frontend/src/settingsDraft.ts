import type { SettingsUpdate, SpeechLanguage } from './api'

export const commandModels = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
]
export const speechModels = [{ id: 'gpt-transcribe', label: 'GPT-Transcribe' }]

export function modelChoice(voice: boolean, saved: string | null) {
  const options = voice ? speechModels : commandModels
  const initial = saved ?? options[0].id
  const legacy = !!saved && !options.some(option => option.id === saved)
  return { options, initial, legacy }
}

export const MAX_INSTRUCTIONS = 500
export function instructionsError(text: string): string | null {
  if (Array.from(text).length > MAX_INSTRUCTIONS) return 'Use up to 500 characters for instructions.'
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x85\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ud800-\udfff]/u.test(text)) {
    return 'Remove hidden control characters from instructions.'
  }
  return null
}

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
  if (model && !commandModels.some(option => option.id === model)) {
    return 'Choose a command model from the list.'
  }
  const stt = draft.sttModel.trim()
  if (stt && !speechModels.some(option => option.id === stt)) {
    return 'Choose a speech-to-text model from the list.'
  }
  return null
}

export function buildSettingsPatch(draft: { voice: true; model: string; language: SpeechLanguage } |
  { voice: false; model: string; apiKey: string; instructions?: string }): SettingsUpdate {
  const id = draft.model.trim() || null
  if (draft.voice) return { stt_model: id, speech_language: draft.language }
  const key = draft.apiKey.trim()
  const patch: SettingsUpdate = { model_name: id }
  if (key) patch.api_key = key
  if (draft.instructions !== undefined) patch.instructions = draft.instructions.trim()
  return patch
}
