/** The **Search** on a worker thread: a thin shell and nothing else.
 *
 * A ten-second synchronous search blocks Node's event loop, and the **Bot**
 * drives Playwright over that loop — a blocked loop is a Bot that has gone deaf
 * to the board, the socket and the **Game** finishing. So the Bot runs the
 * Search here.
 *
 * **Thin on purpose.** A request in, a `Shortlist` out, and no chess: the core
 * stays synchronous so that perft and every test in this package run straight
 * against it with no threading in them.
 */

import { parentPort } from "node:worker_threads";

import { type Budget, type Shortlist, search } from "./search.ts";

/** One search, asked for. `id` comes back on the answer, so a caller can have
 *  more than one in flight without matching answers by order. */
export type Request = {
  id: number;
  position: string;
  budget: Budget;
  /** The **Moves** played so far, in UCI from the start Position. Absent is the
   *  normal case. */
  history?: readonly string[];
};

/** What comes back: the Shortlist, or the sentence that explains why there is
 *  none. A thrown error inside a worker is otherwise an `error` event with no
 *  request attached to it. */
export type Answer =
  | { id: number; shortlist: Shortlist }
  | { id: number; failure: string };

if (parentPort !== null) {
  const port = parentPort;
  port.on("message", (request: Request) => {
    try {
      port.postMessage({
        id: request.id,
        shortlist: search(request.position, request.budget, request.history),
      });
    } catch (error) {
      port.postMessage({
        id: request.id,
        failure: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
