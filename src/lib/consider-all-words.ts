import { staysForYou, type StayCounts } from '@/lib/bulk-consider'

/** A Consider all about to run: what it takes, what it leaves, and where. */
export interface ConsiderAllScope {
  kind: 'slot' | 'so-far'
  /** What the sweep considers (reminders below High, and waiting prompts). */
  count: number
  /** The High and Urgent reminders it leaves (RULE REM-BULK-SKIPS-HIGH). */
  stays: StayCounts
  /** The period's name, or every started period still waiting ("so far"). */
  labels: string[]
}

/**
 * The confirmation's words (`ConsiderAllDialog`). With nothing left behind,
 * as before: "Consider all 12 in Morning?" / "Consider all 12". When High or
 * Urgent reminders stay (RULE REM-BULK-SKIPS-HIGH, home:
 * src/lib/bulk-consider.ts), the title drops "all" and a line says what
 * stays, the sentence the button agrees to: "Consider 12 in Morning?",
 * "Consider 12 · 2 High stay for you", "Consider 12".
 */
export function considerAllWords(scope: ConsiderAllScope): {
  title: string
  /** "Consider 12 · 2 High stay for you"; null when nothing stays. */
  stays: string | null
  description: string
  confirm: string
} {
  const stays = staysForYou(scope.stays)
  const all = stays ? '' : 'all '
  const where = scope.kind === 'slot' ? (scope.labels[0] ?? '') : listLabels(scope.labels)
  const title =
    scope.kind === 'slot'
      ? `Consider ${all}${scope.count} in ${where}?`
      : `Consider ${all}${scope.count} waiting so far?`
  return {
    title,
    stays: stays ? `Consider ${scope.count} · ${stays}` : null,
    description: stays
      ? `Everything else still waiting in ${where} is marked considered.`
      : `Every thought still waiting in ${where} is marked considered.`,
    confirm: `Consider ${all}${scope.count}`,
  }
}

/** "Before work", "Before work and Midday", "Before work, Midday, and Afternoon". */
export function listLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? 'the slots that have started'
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`
  return `${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]}`
}
