/**
 * RULE SEL-CHECK-ALL: While a card or a /reminders period is in select mode,
 *   its select line reads "<picked> of <selectable> · Check all": Check all
 *   picks every row the page or period offers to select (its waiting rows),
 *   keeping what is already picked; once all of them are picked it reads
 *   "Uncheck all", which leaves none picked. The bar's verbs then act on the
 *   lot, so there is no verb of its own.
 * Why: acting on a whole page meant Select, then each row by hand.
 * Ruling: Trent 2026-12-04 (the reminders card mockup, "2 of 32 · Check
 *   all"), on both dashboard cards and /reminders.
 */
export function checkAllNext<K>(selected: ReadonlySet<K>, ids: readonly K[]): Set<K> {
  if (allChecked(selected, ids)) {
    const left = new Set(selected)
    for (const id of ids) left.delete(id)
    return left
  }
  return new Set([...selected, ...ids])
}

/** Every selectable row is picked (none to pick: not "all"). */
export function allChecked<K>(selected: ReadonlySet<K>, ids: readonly K[]): boolean {
  return ids.length > 0 && ids.every((id) => selected.has(id))
}

/** "2 of 7"; the picks counted among the selectable rows only. */
export function checkedCount<K>(selected: ReadonlySet<K>, ids: readonly K[]): number {
  return ids.filter((id) => selected.has(id)).length
}
