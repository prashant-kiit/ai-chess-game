/** The Bot's stdout: timestamped one-line events, and nothing else.
 *
 * One function so that every line has the same shape, and so that nothing in
 * the Bot reaches for `console.log` and prints an object. `spec.md#logging`
 * lists the events; this file owns only how a line looks.
 */

/** Which Part is talking. Set once at startup rather than passed to every
 *  `log()`: there are thirty call sites, most of them in modules that have no
 *  config, and the value never changes within a run.
 *
 * `bot` until `setPart` is called, which is the window in which a `BOT_PART`
 * nobody implements or a missing credential is reported — before a Part has
 * been resolved there is no Part to name, and a line with no prefix at all
 * would be the one line a pipe of both Bots could not place.
 */
let part = "bot";

/** Name the Part every line from here on belongs to. */
export function setPart(name: string): void {
  part = name;
}

/** Print one event.
 *
 * Local time, not UTC: the Bot is watched by whoever started it, next to a
 * browser window and a `docker compose logs`, and a line an hour out of step
 * with their clock is a line they have to convert.
 *
 * The Part is in every line because two terminals make it redundant and a
 * pipe, a screenshot of both, or one `tmux` scrollback makes it the difference
 * between readable and not.
 */
export function log(event: string): void {
  console.log(`${new Date().toTimeString().slice(0, 8)} [${part}] ${event}`);
}

/** A thrown thing as a sentence.
 *
 * Here because every caller of it is about to put the result in a log line or
 * in an error message a person reads. Not `main.ts`'s `oneLine`, which keeps
 * only the first line: that one exists for a Playwright failure carrying thirty
 * lines of its own call log, and truncating an engine's or a loader's single
 * sentence would lose the half that says what was wrong.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
