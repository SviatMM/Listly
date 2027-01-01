import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, describe, it } from 'node:test'
import { fileSelectionError, sendFileCommand, type Todo } from '../src/api.ts'
import { getMessages, pluralTasks } from '../src/i18n.ts'
import {
  DEFAULT_PREFERENCES,
  PRESET_IDS,
  THEME_PRESETS,
  readPreferences,
  savePreferences,
  type ThemePreset,
} from '../src/preferences.ts'
import { instructionsError, validateSettingsDraft } from '../src/settingsDraft.ts'
import {
  describeCandidate,
  formatHeaderDate,
  formatShortDate,
  formatUpcomingHeading,
  selectWeek,
} from '../src/taskViews.ts'
import { timeError } from '../src/timeInput.ts'
import { formatRecoveryError, localizeClientError } from '../src/uiGuards.ts'
import { describeMicError } from '../src/voice.ts'

const originalStorage = globalThis.localStorage

afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: originalStorage,
    configurable: true,
    writable: true,
  })
})

function installMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial))
  const mock = {
    getItem(k: string) { return store.has(k) ? store.get(k)! : null },
    setItem(k: string, v: string) { store.set(k, String(v)) },
    removeItem(k: string) { store.delete(k) },
    clear() { store.clear() },
    get length() { return store.size },
    key(index: number) { return Array.from(store.keys())[index] ?? null },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  })
  return store
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '')
  const channels = [0, 2, 4].map(i => {
    const s = parseInt(clean.slice(i, i + 2), 16) / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

describe('preferences persistence and migration', () => {
  it('returns English NovaStory Dark defaults and migrates legacy stored preferences safely', () => {
    installMemoryStorage()
    assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES)

    // Legacy v0.4/early-v0.5 payload lacking preset and language
    installMemoryStorage({
      'listly.preferences': JSON.stringify({ theme: 'Light', use24: true, defaultList: 2 }),
    })
    assert.deepEqual(readPreferences(), {
      theme: 'Light',
      preset: 'novastory',
      language: 'en',
      use24: true,
      defaultList: 2,
    })

    // Unknown or invalid field values fall back safely without throwing
    installMemoryStorage({
      'listly.preferences': JSON.stringify({
        theme: 'Neon',
        preset: 'rainbow',
        language: 'de',
        use24: 'yes',
        defaultList: 0,
      }),
    })
    assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES)

    // Corrupt JSON and non-object JSON fall back safely
    for (const bad of ['{broken', '[]', '"str"', 'null']) {
      installMemoryStorage({ 'listly.preferences': bad })
      assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES)
    }
  })

  it('persists all palettes, color modes, and interface languages cleanly and survives storage errors', () => {
    installMemoryStorage()
    for (const preset of PRESET_IDS) {
      for (const theme of ['Dark', 'Light', 'System'] as const) {
        for (const language of ['en', 'uk'] as const) {
          const prefs = { theme, preset, language, use24: theme === 'Light', defaultList: 1 }
          assert.equal(savePreferences(prefs), true)
          assert.deepEqual(readPreferences(), prefs)
        }
      }
    }

    // Throwing localStorage degrades cleanly
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem() { throw new Error('blocked') },
        setItem() { throw new Error('blocked') },
      },
      configurable: true,
      writable: true,
    })
    assert.deepEqual(readPreferences(), DEFAULT_PREFERENCES)
    assert.equal(savePreferences(DEFAULT_PREFERENCES), false)
  })
})

describe('theme presets swatches and contrast', () => {
  it('defines NovaStory default plus 2 restrained presets with WCAG AA contrast and CSS token parity', () => {
    assert.deepEqual(PRESET_IDS, ['novastory', 'paper', 'sage'])
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8').toLowerCase()

    for (const id of PRESET_IDS) {
      const preset = THEME_PRESETS[id]
      for (const mode of ['dark', 'light'] as const) {
        const p = preset[mode]
        for (const hex of [p.accent, p.canvas, p.ink, p.shell, p.sidebar]) {
          assert.match(hex, /^#[0-9A-F]{6}$/, `${id}.${mode} hex ${hex}`)
        }
        assert.ok(
          contrastRatio(p.ink, p.canvas) >= 12,
          `${id}.${mode} ink/canvas contrast must be >= 12:1`,
        )
        assert.ok(
          contrastRatio('#FFFFFF', p.accent) >= 4.5,
          `${id}.${mode} white text on accent contrast must be >= 4.5:1 (got ${contrastRatio('#FFFFFF', p.accent).toFixed(2)})`,
        )
      }
    }

    // Verify preset swatch hexes match style.css custom properties (zero drift)
    for (const id of ['paper', 'sage'] as ThemePreset[]) {
      const p = THEME_PRESETS[id]
      assert.ok(css.includes(`[data-preset="${id}"]`), `CSS missing preset block for ${id}`)
      assert.ok(
        css.includes(`--accent: light-dark(${p.light.accent.toLowerCase()}, ${p.dark.accent.toLowerCase()})`),
        `CSS --accent mismatch for ${id}`,
      )
      assert.ok(
        css.includes(`--bg-canvas: light-dark(${p.light.canvas.toLowerCase()}, ${p.dark.canvas.toLowerCase()})`),
        `CSS --bg-canvas mismatch for ${id}`,
      )
      assert.ok(
        css.includes(`--ink: light-dark(${p.light.ink.toLowerCase()}, ${p.dark.ink.toLowerCase()})`),
        `CSS --ink mismatch for ${id}`,
      )
      const hoverMatch = new RegExp(
        `\\[data-preset="${id}"\\][\\s\\S]*?--accent-hover:\\s*light-dark\\((#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)`,
      ).exec(css)
      assert.ok(hoverMatch, `CSS --accent-hover missing for ${id}`)
      assert.ok(contrastRatio('#FFFFFF', hoverMatch[1]) >= 4.5, `${id}.light --accent-hover contrast < 4.5`)
      assert.ok(contrastRatio('#FFFFFF', hoverMatch[2]) >= 4.5, `${id}.dark --accent-hover contrast < 4.5`)
    }
  })
})

describe('English and Ukrainian interface localization', () => {
  it('keeps mobile views visible without using translated navigation labels as CSS selectors', () => {
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
    const mobile = css.slice(css.indexOf('@media (max-width: 820px)'))
    assert.doesNotMatch(css, /#sidebar\s*\[aria-label/i)
    assert.match(mobile, /#sidebar svg[^{}]*\{[^}]*display:\s*none/)
    assert.match(mobile, /#sidebar\s*\{[^}]*flex-wrap:\s*wrap/)
    assert.match(mobile, /\.mobile-label\s*\{[^}]*display:\s*inline/)
    assert.equal(getMessages('en').nav.all, 'All')
    assert.equal(getMessages('uk').nav.all, 'Усі')
  })

  it('maintains complete key parity between en and uk message catalogs', () => {
    const en = getMessages('en')
    const uk = getMessages('uk')

    function checkTree(a: Record<string, unknown>, b: Record<string, unknown>, path = '') {
      assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), `Key mismatch at ${path || 'root'}`)
      for (const k of Object.keys(a)) {
        const va = a[k]
        const vb = b[k]
        const next = path ? `${path}.${k}` : k
        assert.equal(typeof vb, typeof va, `Type mismatch at ${next}`)
        if (typeof va === 'string') {
          assert.ok(va.trim().length > 0, `Empty en string at ${next}`)
          assert.ok((vb as string).trim().length > 0, `Empty uk string at ${next}`)
        } else if (Array.isArray(va)) {
          assert.ok(Array.isArray(vb) && vb.length === va.length, `Array mismatch at ${next}`)
        } else if (va && typeof va === 'object') {
          checkTree(va as Record<string, unknown>, vb as Record<string, unknown>, next)
        }
      }
    }
    checkTree(en as unknown as Record<string, unknown>, uk as unknown as Record<string, unknown>)
  })

  it('pluralizes tasks and formats Ukrainian dates without altering user-written task or list names', () => {
    assert.equal(pluralTasks(0, 'en'), '0 tasks')
    assert.equal(pluralTasks(1, 'en'), '1 task')
    assert.equal(pluralTasks(2, 'en'), '2 tasks')
    assert.equal(pluralTasks(0, 'uk'), '0 задач')
    assert.equal(pluralTasks(1, 'uk'), '1 задача')
    assert.equal(pluralTasks(2, 'uk'), '2 задачі')
    assert.equal(pluralTasks(4, 'uk'), '4 задачі')
    assert.equal(pluralTasks(5, 'uk'), '5 задач')
    assert.equal(pluralTasks(11, 'uk'), '11 задач')
    assert.equal(pluralTasks(21, 'uk'), '21 задача')
    assert.equal(pluralTasks(22, 'uk'), '22 задачі')
    assert.equal(pluralTasks(25, 'uk'), '25 задач')

    assert.match(formatHeaderDate('2027-01-01', 'uk'), /січня/i)
    assert.ok(formatShortDate('2027-01-01', '2027-01-01', 'uk').startsWith('Сьогодні,'))
    assert.ok(formatShortDate('2027-01-02', '2027-01-01', 'uk').startsWith('Завтра,'))
    assert.ok(formatUpcomingHeading('2027-01-02', '2027-01-01', 'uk').startsWith('Завтра · '))

    const sameMonthWeek = selectWeek([], '2026-06-10', null, 'uk')
    assert.equal(sameMonthWeek.title, '8 – 14 червня')
    const crossMonthWeek = selectWeek([], '2027-01-01', null, 'uk')
    assert.match(crossMonthWeek.title, /28 грудня – 3 січня/)

    const task: Todo = {
      id: 7,
      list_id: 1,
      title: 'Buy coffee beans',
      description: 'Keep exact user note',
      due_date: '2027-01-02',
      due_time: '14:30',
      status: 'open',
      deleted_at: null,
      version: 1,
    }
    const candidate = describeCandidate(task, 'Inbox', '2027-01-01', true, 'uk')
    assert.ok(candidate.includes('Buy coffee beans'))
    assert.ok(candidate.includes('Keep exact user note'))
    assert.ok(candidate.includes('Inbox'))
    assert.ok(candidate.includes('Завтра,'))
    assert.ok(candidate.includes('Відкрито'))
  })

  it('localizes validation, mic, file, and recovery messages in Ukrainian while keeping English defaults', async () => {
    assert.match(timeError('99:99', true, 'uk'), /ГГ:ХХ/)
    assert.match(timeError('10:00', false, 'uk'), /дату/)
    assert.match(describeMicError(new DOMException('Denied', 'NotAllowedError'), 'uk'), /мікрофона/)
    assert.match(instructionsError('a'.repeat(501), 'uk') ?? '', /500/)
    assert.match(validateSettingsDraft({ apiKey: 'bad key', modelName: '', sttModel: '' }, 'uk') ?? '', /ASCII/)
    assert.match(fileSelectionError([{ name: 'a.svg', size: 10 } as File], 'uk') ?? '', /JPG/)
    await assert.rejects(sendFileCommand(1, '', [], undefined, undefined, 'uk'), /Оберіть файли/)
    await assert.rejects(
      sendFileCommand(1, '', [{ name: 'a.svg', size: 10 } as File], undefined, undefined, 'uk'),
      /JPG/,
    )
    assert.equal(
      formatRecoveryError(new TypeError('Request timed out.'), 'fallback', 'uk'),
      'Час очікування запиту вичерпано. Перевірте список перед повтором.',
    )
    assert.equal(
      formatRecoveryError(new TypeError('Request failed (502).'), 'fallback', 'uk'),
      'Помилка запиту (502). Перевірте список перед повтором.',
    )
    assert.equal(
      localizeClientError(new TypeError('Unconfirmed settings response.'), 'Не вдалося зберегти налаштування.', 'uk'),
      'Не вдалося зберегти налаштування.',
    )
    assert.equal(
      localizeClientError(new Error('Could not load settings.'), 'Не вдалося завантажити налаштування.', 'uk'),
      'Не вдалося завантажити налаштування.',
    )
    assert.equal(
      localizeClientError(new Error('Request failed (429).'), 'fallback', 'uk'),
      'Помилка запиту (429).',
    )
    assert.deepEqual(getMessages('en').settings.permissionLevels, {
      limited: 'Limited',
      standard: 'Standard',
      full: 'Full',
    })
    assert.deepEqual(getMessages('uk').settings.permissionLevels, {
      limited: 'Обмежені',
      standard: 'Стандартні',
      full: 'Повні',
    })
    assert.match(getMessages('en').row.reopenAria('Milk'), /active/i)
    assert.match(getMessages('uk').row.reopenAria('Молоко'), /активн/i)
    assert.match(getMessages('en').row.restoreAria('Milk'), /Restore/i)
    assert.match(getMessages('uk').row.restoreAria('Молоко'), /Відновити/i)
    const appShell = readFileSync(new URL('../src/AppShell.tsx', import.meta.url), 'utf8')
    assert.doesNotMatch(appShell, /hint\(m\.status\.taskCreated\)/)
    assert.doesNotMatch(appShell, /status-bar|setNotice\(|noticeAction/)
    assert.match(appShell, /className="sr-only" role="status"/)
    assert.match(appShell, /className="error-banner" role="alert"/)
    const island = readFileSync(new URL('../src/TaskIsland.tsx', import.meta.url), 'utf8')
    assert.match(island, /className="island-spinner"/)
    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8')
    assert.doesNotMatch(css, /\.window-tools(?::(?:first|last)-child)?\s+button/)
    assert.match(css, /\.filter-menu\s*\{\s*left:\s*0;\s*right:\s*auto;\s*\}/)
  })
})
