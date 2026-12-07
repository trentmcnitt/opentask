/**
 * The project guard: may enrichment keep the project the model chose
 * (`filterProjectMatch`), and may it move a task out of the project it is in
 * (`allowProjectMove`)? Pure — `resolveProjectChange` in ./enrichment.ts looks
 * the project up and applies both. Moved out of ./enrichment.ts verbatim
 * (CORE-13, 2026-12-07); ./enrichment.ts re-exports both.
 */

/**
 * Post-parse guard for project assignment — the project counterpart of
 * `filterExplicitLabels` (./explicit-labels.ts).
 *
 * The prompt sets a project in two cases (Trent, 2026-09-28): the user assigns
 * one ("add it to Work", "put it in shopping"), or the task text contains a
 * project's full name used as that name ("test task for job search" → Job
 * Search). Never from topic. Once name matches were allowed, the model began
 * filing tasks by topic again ("fix the leak in the kitchen" → Home, "pick up
 * bananas" → Shopping List, "apply to Acme" → Job Search) — its reasoning
 * often said null, but `project_name` was then emitted before `reasoning`, so
 * the field was already set (reasoning has come first since 2026-10-20).
 * Prompt wording did not get that to zero; this does.
 *
 * Division of labor. This guard is necessary, not sufficient: it keeps the
 * model's project only if at least one word of the project's name (3+
 * letters) appears in the input as a whole word. That admits every legitimate
 * case, including explicit partial names ("put it in shopping" → Shopping
 * List), and rejects every topic-only one, since topic inference is by
 * definition a match on words that are NOT the name. Whole-word matching also
 * rejects "homework" for Home or Work. What it deliberately leaves to the
 * model is whether a present word is used AS the name: "after work", "work
 * out", "on the way home" contain the word, and the prompt tells the model
 * those are not matches.
 *
 * Known cost: an explicit assignment by synonym ("put this in groceries" for a
 * project named Shopping List) is dropped.
 */
export function filterProjectMatch(projectName: string | null, inputText: string): string | null {
  if (!projectName) return null
  return projectNameWordIn(projectName, inputText) ? projectName : null
}

/**
 * True when at least one word of `projectName` appears in `text` as a whole
 * word. Short words ("of", "to") would match almost anything, so only words of
 * 3+ letters count — unless the name has nothing longer ("HR").
 */
function projectNameWordIn(projectName: string, text: string): boolean {
  const all = projectName
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const long = all.filter((w) => w.length >= 3)
  const words = long.length > 0 ? long : all
  const lower = text.toLowerCase()
  return words.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, 'u').test(lower))
}

/**
 * May enrichment move this task into the project the model chose?
 *
 * A name match never moves a task out of a project the user chose (Trent,
 * 2026-09-28). A task in the Inbox has no chosen project, so both triggers —
 * explicit instruction and name match — apply as usual. A task already in any
 * other project moves only on an EXPLICIT instruction.
 *
 * The two are told apart by the prompt's own contract: an explicit instruction
 * is removed from the title ("update my resume put it in job search" →
 * "Update my resume"), while a name match leaves the name in the title ("Test
 * task for job search" stays as is). So for a task outside the Inbox, the move
 * is kept only if NONE of the chosen project's name words (the same whole-word
 * test as filterProjectMatch) remain in the enriched title.
 */
export function allowProjectMove(params: {
  currentIsInbox: boolean
  projectName: string
  enrichedTitle: string
}): boolean {
  if (params.currentIsInbox) return true
  return !projectNameWordIn(params.projectName, params.enrichedTitle)
}
