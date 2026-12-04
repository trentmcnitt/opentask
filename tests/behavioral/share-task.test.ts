import { describe, expect, test } from 'vitest'
import {
  type ShareableTask,
  promptShareable,
  quotaShareWords,
  shareMoment,
  stripMachineLines,
  taskShareText,
  tasksShareText,
} from '@/lib/share-task'

/**
 * The text a Share hands over (`src/lib/share-task.ts`): the title, the
 * deadline and the picked target when there, the notes without their machine
 * lines. Every string here is invented.
 */
const TZ = 'America/Chicago'
const NOW = new Date('2026-11-18T18:00:00Z')

const task = (over: Partial<Parameters<typeof taskShareText>[0]> = {}) => ({
  title: 'Synthetic fern voucher',
  notes: null,
  due_at: null,
  deadline_at: null,
  rrule: null,
  progress_target: 1,
  ...over,
})

const FROM = '\n\nShared from OpenTask'

describe('taskShareText (the format, 2026-12-04: one for Share and Copy)', () => {
  test('SH-01: a bare task is its title and tag, then where it came from', () => {
    expect(taskShareText(task({ id: 36363 }), TZ, NOW)).toBe(
      'Synthetic fern voucher (Task #36363)' + FROM,
    )
  })

  test('SH-02: the when line — Planned for, Deadline, Repeats — then the notes, one ">" a paragraph', () => {
    const text = taskShareText(
      task({
        id: 36363,
        deadline_at: '2026-11-20T23:00:00Z',
        due_at: '2026-11-19T15:30:00Z',
        rrule: 'FREQ=WEEKLY;BYDAY=FR',
        anchor_time: '17:00',
        notes: 'Ask about the teal one.\nSecond line.',
      }),
      TZ,
      NOW,
    )
    expect(text).toBe(
      'Synthetic fern voucher (Task #36363)\n' +
        'Planned for Thu Nov 19, 9:30 AM \u00b7 Deadline Fri Nov 20, 5:00 PM \u00b7 Repeats Fridays at 5:00 PM\n' +
        '> Ask about the teal one.\nSecond line.' +
        FROM,
    )
  })

  test('SH-03: an automatic target and the queue mark are not the user’s: no when line', () => {
    const auto = task({ id: 1, due_at: '2026-11-19T15:00:00Z', target_auto: true })
    const marked = task({ id: 1, due_at: '2026-11-19T15:00:00Z', queue_mark: true })
    expect(taskShareText(auto, TZ, NOW)).toBe('Synthetic fern voucher (Task #1)' + FROM)
    expect(taskShareText(marked, TZ, NOW)).toBe('Synthetic fern voucher (Task #1)' + FROM)
  })

  test('SH-04: a reminder: its period as the when, never its time as a plan', () => {
    const text = taskShareText(
      task({
        id: 604,
        is_reminder: true,
        period: 'Morning',
        due_at: '2026-11-19T13:00:00Z',
        notes: 'Bring the lantern.',
      }),
      TZ,
      NOW,
    )
    expect(text).toBe(
      'Synthetic fern voucher (Reminder #604)\nMorning\n> Bring the lantern.' + FROM,
    )
    expect(taskShareText(task({ id: 604, is_reminder: true }), TZ, NOW)).toBe(
      'Synthetic fern voucher (Reminder #604)' + FROM,
    )
  })

  test('SH-05: a quota: its count in words and how it stands', () => {
    const quota = (over: Partial<ShareableTask>) =>
      taskShareText(task({ id: 2247, is_tracked: true, ...over }), TZ, NOW)
    expect(quota({ progress_target: 3, rrule: 'FREQ=WEEKLY', progress_current: 1 })).toBe(
      'Synthetic fern voucher (Quota #2247)\n3 times a week \u00b7 1 done this week' + FROM,
    )
    expect(quota({ progress_target: 1, rrule: 'FREQ=DAILY', progress_current: 0 })).toBe(
      'Synthetic fern voucher (Quota #2247)\nOnce a day \u00b7 none yet today' + FROM,
    )
    expect(
      quotaShareWords({ progress_target: 2, rrule: 'FREQ=WEEKLY;INTERVAL=2', progress_current: 1 }),
    ).toBe('Twice every 2 weeks \u00b7 1 done this period')
    expect(quotaShareWords({ progress_target: 3, rrule: 'FREQ=MONTHLY' })).toBe('3 times a month')
  })

  test('SH-06: another year’s date carries its year', () => {
    expect(shareMoment('2027-01-04T15:00:00Z', TZ, NOW)).toBe('Mon Jan 4 2027, 9:00 AM')
  })

  test('SH-07: notes that were only machine lines add nothing', () => {
    const text = taskShareText(
      task({ id: 9, notes: '[relay fetch <abc123@example.test>]' }),
      TZ,
      NOW,
    )
    expect(text).toBe('Synthetic fern voucher (Task #9)' + FROM)
  })

  test('SH-08: the awkward cases — a colon in the title, a dated first line, two paragraphs, a typed "> "', () => {
    const text = taskShareText(
      task({
        id: 77,
        title: 'Pixel checks: battery, enroll',
        notes: 'Dec 3: ordered the case.\nIt ships Friday.\n\n> as they wrote it\nlast line',
      }),
      TZ,
      NOW,
    )
    expect(text).toBe(
      'Pixel checks: battery, enroll (Task #77)\n' +
        '> Dec 3: ordered the case.\nIt ships Friday.\n\n> > as they wrote it\nlast line' +
        FROM,
    )
  })
})

describe('stripMachineLines', () => {
  test('SH-10: a bracketed command with a reference goes, on its own line or closing one', () => {
    expect(stripMachineLines('Call back.\n[relay fetch <abc123@example.test>]')).toBe('Call back.')
    expect(stripMachineLines('Call back.  [relay fetch sms:9f8e7d]')).toBe('Call back.')
    expect(stripMachineLines('[relay fetch <a+b=c@example.test>]\n\nCall back.')).toBe('Call back.')
  })

  test('SH-11: a key line and a program’s signature go', () => {
    const notes = [
      'They wrote: "Thursday works."',
      'Made by the parcel desk. Do not edit below.',
      'desk-relay: thread=sms:+15550100 #sms:ab12cd34',
    ].join('\n')
    expect(stripMachineLines(notes)).toBe('They wrote: "Thursday works."')
    expect(stripMachineLines('desk-relay: message=ab12cd34ef56')).toBe('')
  })

  test('SH-14: a pointer to a local file goes, alone on a line or closing one; a web address stays', () => {
    expect(
      stripMachineLines('Two sessions left.\nfull notes: /srv/desk/ferns/_ai/summary.md'),
    ).toBe('Two sessions left.')
    expect(
      stripMachineLines(
        'Two sessions left, see https://example.test/ferns — full notes: /srv/desk/ferns/_ai/summary.md',
      ),
    ).toBe('Two sessions left, see https://example.test/ferns')
    const kept =
      'Filed: the green binder\nsite: https://example.test/a/b\nratio: 3/4 or so\nit is in /tmp somewhere'
    expect(stripMachineLines(kept)).toBe(kept)
  })

  test('SH-12: what a person writes stays', () => {
    const notes = [
      '[x] buy twine',
      '[draft]',
      'follow-up: call back',
      'see [the blue folder] first',
      'ratio 3:1 [roughly]',
      'Made by the lake last summer',
      'key=value pairs are fine',
    ].join('\n')
    expect(stripMachineLines(notes)).toBe(notes)
  })

  test('SH-13: blank runs left behind are tidied', () => {
    expect(stripMachineLines('One.\n\n[relay fetch <a@example.test>]\n\nTwo.\n')).toBe(
      'One.\n\nTwo.',
    )
  })
})

describe('tasksShareText (several at once, 2026-12-04)', () => {
  test('SH-M1: items one after another, one blank line between, "Shared from OpenTask" once at the end', () => {
    const text = tasksShareText(
      [
        task({
          id: 36363,
          title: 'Return the borrowed drill',
          due_at: '2026-12-05T16:00:00Z',
          deadline_at: '2026-12-08T23:00:00Z',
          notes: 'It is in the garage, left shelf.\nCall first.\nrelay-key: ref=abc123',
        }),
        task({
          id: 604,
          title: 'Backpack/Ruck?',
          is_reminder: true,
          period: 'Morning',
          notes: 'Take the big one if it rains.',
        }),
        promptShareable({
          task_id: 2247,
          title: 'Practice scales',
          current: 1,
          target: 3,
          period: 'WEEKLY',
          period_interval: 1,
        }),
      ],
      TZ,
      NOW,
    )
    expect(text).toBe(
      [
        'Return the borrowed drill (Task #36363)',
        'Planned for Sat Dec 5, 10:00 AM \u00b7 Deadline Tue Dec 8, 5:00 PM',
        '> It is in the garage, left shelf.',
        'Call first.',
        '',
        'Backpack/Ruck? (Reminder #604)',
        'Morning',
        '> Take the big one if it rains.',
        '',
        'Practice scales (Quota #2247)',
        '3 times a week \u00b7 1 done this week',
        '',
        'Shared from OpenTask',
      ].join('\n'),
    )
  })

  test('SH-M2: an interval quota prompt says so', () => {
    const p = promptShareable({
      task_id: 8,
      title: 'Synthetic tune-up',
      current: 0,
      target: 1,
      period: 'WEEKLY',
      period_interval: 2,
    })
    expect(tasksShareText([p], TZ, NOW)).toBe(
      'Synthetic tune-up (Quota #8)\nOnce every 2 weeks \u00b7 none yet this period' + FROM,
    )
  })
})
