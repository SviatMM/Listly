export type ColorMode = 'Dark' | 'Light' | 'System'
export type ThemePreset = 'novastory' | 'paper' | 'sage'
export type InterfaceLanguage = 'en' | 'uk'

export type Preferences = {
  theme: ColorMode
  preset: ThemePreset
  language: InterfaceLanguage
  use24: boolean
  defaultList: number | null
}

export type PresetPalette = {
  accent: string
  canvas: string
  ink: string
  shell: string
  sidebar: string
}

export const THEME_PRESETS: Record<ThemePreset, { dark: PresetPalette; light: PresetPalette }> = {
  novastory: {
    dark: { accent: '#0169CC', canvas: '#111111', ink: '#F2F2F2', shell: '#353535', sidebar: '#282828' },
    light: { accent: '#0169CC', canvas: '#FFFFFF', ink: '#202020', shell: '#EBEBEB', sidebar: '#EEEEEE' },
  },
  paper: {
    dark: { accent: '#AD5B29', canvas: '#161412', ink: '#F2EDE6', shell: '#342F2A', sidebar: '#24211D' },
    light: { accent: '#9E5224', canvas: '#FAF8F4', ink: '#26211C', shell: '#EAE4D9', sidebar: '#EFEAE0' },
  },
  sage: {
    dark: { accent: '#257D64', canvas: '#101514', ink: '#EBF2EF', shell: '#283330', sidebar: '#1C2422' },
    light: { accent: '#1F6E58', canvas: '#F7FAF8', ink: '#18231F', shell: '#E2EAE6', sidebar: '#E8EFEA' },
  },
}

export const PRESET_IDS: readonly ThemePreset[] = ['novastory', 'paper', 'sage']

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'Dark',
  preset: 'novastory',
  language: 'en',
  use24: false,
  defaultList: null,
}

const key = 'listly.preferences'

function parseTheme(raw: unknown): ColorMode {
  return raw === 'Light' || raw === 'System' || raw === 'Dark' ? raw : DEFAULT_PREFERENCES.theme
}

function parsePreset(raw: unknown): ThemePreset {
  return raw === 'paper' || raw === 'sage' || raw === 'novastory' ? raw : DEFAULT_PREFERENCES.preset
}

function parseLanguage(raw: unknown): InterfaceLanguage {
  return raw === 'uk' || raw === 'en' ? raw : DEFAULT_PREFERENCES.language
}

export function readPreferences(): Preferences {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_PREFERENCES }
    }
    const value = parsed as Record<string, unknown>
    return {
      theme: parseTheme(value.theme),
      preset: parsePreset(value.preset),
      language: parseLanguage(value.language),
      use24: value.use24 === true,
      defaultList: Number.isSafeInteger(value.defaultList) && (value.defaultList as number) > 0
        ? (value.defaultList as number)
        : null,
    }
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

export function savePreferences({ theme, preset, language, use24, defaultList }: Preferences) {
  try {
    localStorage.setItem(key, JSON.stringify({ theme, preset, language, use24, defaultList }))
    return true
  } catch {
    return false
  }
}
