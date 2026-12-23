/** The one check every Decider's answer goes through.
 *
 * Shared because it is the same sentence for all of them: a **Move** that was
 * not offered is `Unusable`, and nothing corrects it. A Decider that invented
 * `e2e5` has not told us anything about `e2e4`, and guessing on its behalf
 * would put a Move on the board that nothing chose.
 *
 * Validation is membership and nothing more. Every Move in `offered` came from
 * a rules library, so a second legality check here could only ever catch that
 * library disagreeing with itself; what the *server* makes of the Move is
 * settled by playing it (ADR-0013).
 */

import { Unusable } from "./failures.ts";

/** A Decider's answer, if it is one of the Moves that were offered.
 *
 * Trimmed and lower-cased first: a model writes `E2E4` and an engine pads its
 * line, and neither is a different Move from `e2e4`. */
export function offeredMove(named: string, offered: readonly string[]): string {
  const move = named.trim().toLowerCase();

  if (!offered.includes(move)) {
    // Said with what it answered, because "not offered" on its own leaves
    // nobody able to tell a prose reply from a hallucinated Move.
    throw new Unusable("illegal", `not an offered move: ${JSON.stringify(named.slice(0, 120))}`);
  }
  return move;
}
