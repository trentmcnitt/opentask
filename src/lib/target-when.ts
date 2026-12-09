import { DateTime } from 'luxon'
import { nightDay, nightDayWords, timedDay, wordsAgree, NIGHT_SUFFIX } from '@/lib/night-day'

/**
 * A target moment as a toast or a confirmation words it: "today 3:00 PM",
 * "tomorrow 9:00 AM", "tonight 1:00 AM", "tomorrow night 1:00 AM", else
 * "Tue, Oct 13 3:00 PM". THE ONE LABEL for a pick's time (the Today picker's
 * toast, the dashboard row's Today toast, the selection-move confirmation).
 *
 * L9's night rule (`src/lib/night-day.ts`): a moment between midnight and the
 * day start belongs to the OpenTask day before and says "night" — at 23:00
 * with a 3:00 AM start, 01:00 is "tonight 1:00 AM", never a bare "1:00 AM"
 * that reads as this morning. A relative word is used only where the OpenTask
 * day and the moment's own date agree (`wordsAgree`); elsewhere the moment's
 * own date.
 */
export function targetWhen(
  atIso: string,
  timezone: string,
  dayStart: string,
  now: Date = new Date(),
): string {
  const at = new Date(atIso)
  const time = DateTime.fromJSDate(at).setZone(timezone).toFormat('h:mm a')
  const n = nightDay(at, timezone, dayStart, now)
  if (wordsAgree(n) && Math.abs(n.gap) <= 1) {
    return `${nightDayWords(n, at.getTime() < now.getTime())} ${time}`
  }
  return `${timedDay(n).toFormat('ccc, LLL d')}${n.night ? NIGHT_SUFFIX : ''} ${time}`
}
