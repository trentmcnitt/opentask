import { defineConfig, type PlaywrightTestConfig } from '@playwright/test'
import base from './playwright.config'

/**
 * The visual-parity harness (`tests/visual/`), run by hand with
 * `npm run test:visual` — never in CI, and never by `npm run test:e2e` (the
 * E2E config's `testDir` is `tests/e2e`). It answers one question for a
 * refactor PR: does the branch render exactly what its base commit rendered?
 * How to run it, and why each setting is what it is: the header of
 * tests/visual/parity.spec.ts.
 *
 * Same production build and server as E2E (`E2E_PREBUILT`, `E2E_PORT`), but
 * its OWN database (`data/test-visual.db`, made by ./tests/visual/globalSetup.ts),
 * so a visual run never touches the E2E one, and the task-queue switch on from
 * the start (the queue card, On deck and the deadlines page need it; production
 * runs with it on).
 *
 * Baselines and every other output live under `.tmp/visual/` (gitignored):
 * they are made on the base commit and compared on the branch in the same
 * session, never committed.
 */
const VISUAL_DIR = '.tmp/visual'

/** The E2E config's one web server (an object there, never a list). */
const server = base.webServer as Extract<PlaywrightTestConfig['webServer'], { command: string }>

/**
 * The build stamp the sidebar and Settings show ("v… · Nov 11, 10:30 AM"):
 * fixed, so a build made on the base commit and one made on the branch draw
 * the same text — `npm run build` stamps the time of the build. The seed step
 * fails a run whose `.next` wasn't built with it (an `E2E_PREBUILT=1` run on
 * someone else's build).
 */
/**
 * Chromium's raster, made repeatable. Without these, two runs of the same
 * page differed by one to four pixels of a glyph's anti-aliasing (the phone
 * tab bar's labels, a menu's text): GPU and partial raster, and text placed at
 * sub-pixel offsets, are not bit-for-bit repeatable. Software raster with
 * whole-pixel text is.
 */
const DETERMINISTIC_RASTER = [
  '--disable-gpu',
  '--disable-partial-raster',
  '--disable-skia-runtime-opts',
  '--disable-font-subpixel-positioning',
  '--font-render-hinting=none',
  '--force-color-profile=srgb',
]

const VISUAL_BUILD_ID = '20261111-1030'
const port = Number(process.env.E2E_PORT ?? 3333)
const build =
  process.env.E2E_PREBUILT === '1'
    ? ''
    : `NEXT_PUBLIC_BUILD_ID=${VISUAL_BUILD_ID} npx next build && `

export default defineConfig({
  ...base,
  testDir: './tests/visual',
  globalSetup: './tests/visual/globalSetup.ts',
  // Resets the server's clock, as the E2E teardown does.
  globalTeardown: './tests/e2e/globalTeardown.ts',
  outputDir: `${VISUAL_DIR}/results`,
  snapshotPathTemplate: `${VISUAL_DIR}/baseline/{projectName}/{arg}{ext}`,
  reporter: 'list',
  retries: 0,
  // A plain run never writes a baseline: with no baseline it fails. Otherwise
  // a first run on the branch would make one from the branch, and the next
  // run would compare the branch with itself. `--update-snapshots` (on the
  // base commit) is the only way a baseline is made.
  updateSnapshots: 'none',
  expect: {
    // No pixel tolerance at all: Playwright's default `threshold` is 0.2 per
    // pixel. Animations finished and the caret hidden, for every shot.
    toHaveScreenshot: { threshold: 0, maxDiffPixels: 0, animations: 'disabled', caret: 'hide' },
  },
  projects: [
    {
      name: 'seed',
      testMatch: /seed\.setup\.ts/,
      use: { timezoneId: 'America/Chicago', locale: 'en-US' },
    },
    ...(
      [
        ['desktop', { width: 1280, height: 800 }],
        ['phone', { width: 375, height: 812 }],
      ] as const
    ).flatMap(([size, viewport]) =>
      (['light', 'dark'] as const).map((colorScheme) => ({
        name: `${size}-${colorScheme}`,
        testMatch: /parity\.spec\.ts/,
        dependencies: ['seed'],
        use: {
          browserName: 'chromium' as const,
          viewport,
          colorScheme,
          deviceScaleFactor: 1,
          timezoneId: 'America/Chicago',
          locale: 'en-US',
          launchOptions: { args: DETERMINISTIC_RASTER },
        },
      })),
    ),
  ],
  webServer: {
    ...server,
    command: `${build}npx next start -p ${port}`,
    env: {
      ...server.env,
      OPENTASK_DB_PATH: 'data/test-visual.db',
      OPENTASK_TASK_QUEUE: '1',
    },
  },
})
