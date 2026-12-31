import assert from 'node:assert/strict'
import { it } from 'node:test'
import { timeError, wheelIndex } from '../src/timeInput.ts'

it('accepts cleared time and exact minutes with a date', () => {
  assert.equal(timeError('', false), '')
  for (const time of ['00:00', '14:23', '15:37', '23:59']) {
    assert.equal(timeError(time, true), '')
    assert.match(timeError(time, false), /due date/)
  }
})

it('blocks incomplete and invalid manual edits before POST', () => {
  for (const time of ['1', '14:', '14:2', '24:00', '09:60', '99:99', '15:37:00', '  ']) {
    assert.match(timeError(time, true), /HH:MM/)
  }
})

it('ignores unmeasurable wheels instead of writing NaN to the draft', () => {
  assert.equal(wheelIndex(0, 0, 59), null)
  assert.equal(wheelIndex(99, 0, 23), null)
  assert.equal(wheelIndex(NaN, 26, 59), null)
})

it('maps fractional touch positions to the nearest row and clamps overscroll', () => {
  assert.equal(wheelIndex(-34, 26, 23), 0)
  assert.equal(wheelIndex(364.5, 26, 23), 14)
  assert.equal(wheelIndex(961.75, 26, 59), 37)
  assert.equal(wheelIndex(1600, 26, 59), 59)
})
