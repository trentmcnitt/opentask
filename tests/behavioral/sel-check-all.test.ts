import { describe, expect, test } from 'vitest'
import { allChecked, checkAllNext, checkedCount } from '@/lib/check-all'

/** Check all on a select line (`src/lib/check-all.ts`). */
describe('SEL-CHECK-ALL: Check all picks every selectable row; once all are, Uncheck all', () => {
  test('Check all adds the rest and keeps what was picked', () => {
    const next = checkAllNext(new Set<number | string>([2]), [1, 2, 'q:5'])
    expect([...next].sort()).toEqual([1, 2, 'q:5'].sort())
    expect(allChecked(next, [1, 2, 'q:5'])).toBe(true)
  })

  test('Uncheck all takes the rows away, not picks elsewhere', () => {
    const next = checkAllNext(new Set([1, 2, 9]), [1, 2])
    expect([...next]).toEqual([9])
  })

  test('with `checkable` (a reminders period, RULE REM-BULK-SKIPS-HIGH): Check all takes only those; Uncheck all clears every row', () => {
    const ids = [1, 2, 3]
    const checkable = [2, 3] // 1 is a High reminder
    const next = checkAllNext(new Set<number>(), ids, checkable)
    expect([...next].sort()).toEqual([2, 3])
    expect(allChecked(next, checkable)).toBe(true)
    // A High picked by hand goes too on Uncheck all.
    expect([...checkAllNext(new Set([1, 2, 3, 9]), ids, checkable)]).toEqual([9])
  })

  test('the count is among the selectable rows; none to pick is never "all"', () => {
    expect(checkedCount(new Set([1, 9]), [1, 2, 3])).toBe(1)
    expect(allChecked(new Set(), [])).toBe(false)
  })
})
