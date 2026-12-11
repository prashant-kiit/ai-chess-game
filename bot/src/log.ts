/** The Bot's stdout: timestamped one-line events, and nothing else.
 *
 * One function so that every line has the same shape, and so that nothing in
 * the Bot reaches for `console.log` and prints an object. `spec.md#logging`
 * lists the events; this file owns only how a line looks.
 */

/** Print one event.
 *
 * Local time, not UTC: the Bot is watched by whoever started it, next to a
 * browser window and a `docker compose logs`, and a line an hour out of step
 * with their clock is a line they have to convert.
 */
export function log(event: string): void {
  console.log(`${new Date().toTimeString().slice(0, 8)} ${event}`);
}
