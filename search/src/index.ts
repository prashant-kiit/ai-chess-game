/** What this package is, from the outside: a **Search**, and the shape of its
 *  answer.
 *
 * A Search is not a **Decider** and this module exports none
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * `bot/src/decider/searching.ts` is the one module in `bot/` that imports any of
 * this, the same containment `rules.ts` has for `chess.js` — the two Deciders
 * built on a **Shortlist** go through it and state the shape they need
 * structurally (`bot/src/decider/types.ts`), so a worker thread is not in the
 * way of testing either of them.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type { Budget, Shortlist, Shortlisted, Value } from "./search.ts";
export { START_POSITION, search } from "./search.ts";
export type { Answer, Request } from "./worker.ts";

/** Where to start the worker thread, for a caller that wants one.
 *
 * `worker-entry.mjs` and not `worker.ts`: a worker thread does not inherit its
 * parent's loader, so the entry registers one for itself and then imports the
 * worker. Here rather than in the caller so that which file that is stays this
 * package's business.
 */
export function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "worker-entry.mjs");
}
