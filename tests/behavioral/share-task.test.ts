import { describe, expect, test } from 'vitest'
import {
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

describe('taskShareText (the format, 2026-12-04: one for Share and Copy)', () => {
  test('SH-01: a bare task is its kind, number and title', () => {
    expect(taskShareText(task({ id: 36363 }), TZ, NOW)).toBe(
      'Task #36363 \u2014 Synthetic fern voucher',
    )
  })

  test('SH-02: the when line: target then deadline, labelled, " · "; notes quoted', () => {
    const text = taskShareText(
      task({
        id: 36363,
        deadline_at: '2026-11-20T23:00:00Z',
        due_at: '2026-11-19T15:30:00Z',
        notes: 'Ask about the teal one.\nSecond line.',
      }),
      TZ,
      NOW,
    )
    expect(text).toBe(
      'Task #36363 \u2014 Synthetic fern voucher\n' +
        'Target Thu Nov 19, 9:30 AM \u00b7 Deadline Fri Nov 20, 5:00 PM\n' +
        '> Ask about the teal one.\n> Second line.',
    )
  })

  test('SH-03: an automatic target and the queue mark are not the user’s: no when line', () => {
    const auto = task({ id: 1, due_at: '2026-11-19T15:00:00Z', target_auto: true })
    const marked = task({ id: 1, due_at: '2026-11-19T15:00:00Z', queue_mark: true })
    expect(taskShareText(auto, TZ, NOW)).toBe('Task #1 \u2014 Synthetic fern voucher')
    expect(taskShareText(marked, TZ, NOW)).toBe('Task #1 \u2014 Synthetic fern voucher')
  })

  test('SH-04: a reminder: its period as the when, never its time as a target', () => {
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
    expect(text).toBe('Reminder #604 \u2014 Synthetic fern voucher\nMorning\n> Bring the lantern.')
    // Where the surface doesn't know the period, no when line.
    expect(taskShareText(task({ id: 604, is_reminder: true }), TZ, NOW)).toBe(
      'Reminder #604 \u2014 Synthetic fern voucher',
    )
  })

  test('SH-05: a quota says its count and period', () => {
    const quota = task({ id: 2247, is_tracked: true, progress_target: 2, rrule: 'FREQ=WEEKLY' })
    expect(taskShareText(quota, TZ, NOW)).toBe(
      'Quota #2247 \u2014 Synthetic fern voucher\n2 a week',
    )
    expect(quotaShareWords({ progress_target: 1, rrule: 'FREQ=WEEKLY;INTERVAL=2' })).toBe(
      '1 every 2 weeks',
    )
    expect(quotaShareWords({ progress_target: 3, rrule: 'FREQ=DAILY' })).toBe('3 a day')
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
    expect(text).toBe('Task #9 \u2014 Synthetic fern voucher')
  })

  test('SH-08: the awkward cases — a colon in the title, a note opening with a date, paragraphs', () => {
    const text = taskShareText(
      task({
        id: 77,
        title: 'Pixel checks: battery, enroll',
        notes: 'Dec 3: ordered the case.\n\nSecond paragraph.\n\n\nThird, after a run of blanks.',
      }),
      TZ,
      NOW,
    )
    expect(text).toBe(
      'Task #77 \u2014 Pixel checks: battery, enroll\n' +
        '> Dec 3: ordered the case.\n>\n> Second paragraph.\n>\n> Third, after a run of blanks.',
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
  test('SH-M1: items one after another, one unmarked blank line between', () => {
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
        'Task #36363 \u2014 Return the borrowed drill',
        'Target Sat Dec 5, 10:00 AM \u00b7 Deadline Tue Dec 8, 5:00 PM',
        '> It is in the garage, left shelf.',
        '> Call first.',
        '',
        'Reminder #604 \u2014 Backpack/Ruck?',
        'Morning',
        '> Take the big one if it rains.',
        '',
        'Quota #2247 \u2014 Practice scales',
        '3 a week',
      ].join('\n'),
    )
  })

  test('SH-M2: an interval quota prompt says so', () => {
    const p = promptShareable({
      task_id: 8,
      title: 'Synthetic tune-up',
      target: 1,
      period: 'WEEKLY',
      period_interval: 2,
    })
    expect(tasksShareText([p], TZ, NOW)).toBe('Quota #8 \u2014 Synthetic tune-up\n1 every 2 weeks')
  })
})
