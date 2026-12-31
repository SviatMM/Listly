export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
export const TIME_ERROR = 'Enter HH:MM from 00:00 to 23:59.'

export function timeError(time: string, hasDate: boolean) {
  if (!time) return ''
  if (!TIME_PATTERN.test(time)) return TIME_ERROR
  return hasDate ? '' : 'Choose a due date before setting a time.'
}

export function wheelIndex(offset: number, step: number, max: number) {
  if (step <= 0 || !Number.isFinite(offset / step)) return null
  return Math.min(max, Math.max(0, Math.round(offset / step)))
}
