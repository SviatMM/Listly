export type Preferences = {
  theme: 'Dark' | 'Light' | 'System'
  use24: boolean
  defaultList: number | null
}

const key = 'listly.preferences'

export function readPreferences(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    return {
      theme: value.theme === 'Light' || value.theme === 'System' ? value.theme : 'Dark',
      use24: value.use24 === true,
      defaultList: Number.isSafeInteger(value.defaultList) ? value.defaultList : null,
    }
  } catch {
    return { theme: 'Dark', use24: false, defaultList: null }
  }
}

export function savePreferences({ theme, use24, defaultList }: Preferences) {
  try {
    localStorage.setItem(key, JSON.stringify({ theme, use24, defaultList }))
    return true
  } catch {
    return false
  }
}
