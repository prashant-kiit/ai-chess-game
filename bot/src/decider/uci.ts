/** Reading a **Move** out of a UCI line, which is how an **Engine** answers.
 *
 * Pure, and the only part of the Stockfish Decider with a test: everything else
 * in `stockfish.ts` is a child process and a handshake. The LLM Decider answers
 * in JSON and reads it in `parse.ts`; what the two share is the membership
 * check in `offered.ts`, and nothing else.
 */

import { Unusable } from "./failures.ts";

/** A search reports `info` lines for as long as it runs and exactly one
 *  `bestmove` line when it stops. Only the second is an answer. */
const BESTMOVE = /^bestmove\s+(?<move>\S+)/;

/** Stockfish's two ways of saying "no move": a mate or stalemate it was asked
 *  to search from, and a null move. */
const NO_MOVE = ["(none)", "0000", "a1a1"];

/** The Move a `bestmove` line names, or `null` if the line is not one.
 *
 * `null` is "keep reading", not a failure: a caller reading the engine's output
 * line by line sees dozens of `info` lines before the answer.
 */
export function bestmoveFrom(line: string): string | null {
  const answer = bestmoveOf(line);
  if (answer === null) return null;

  // Not a special case worth handling *here*: the Bot does not ask when there
  // is nothing to choose from (`types.ts` — `moves` is never empty), so an
  // Engine answering "no move" in a Position with legal Moves has
  // malfunctioned, and inventing one on its behalf is the thing no Decider
  // does. A **Judge** is the one caller for which "no move" is an ordinary
  // answer, and it reads `bestmoveOf` instead.
  if (answer.move === null) {
    // `malformed` and not `illegal`: the line is a well-formed answer that names
    // no **Move** at all, which is the Engine failing to answer rather than
    // naming a Move nobody offered.
    throw new Unusable(
      "malformed",
      `answered with no move: ${JSON.stringify(line.trim().slice(0, 120))}`,
    );
  }
  return answer.move;
}

/** The same line, read without judging what it says.
 *
 * `null` for a line that is not a `bestmove` line at all, and `{ move: null }`
 * for one that says there is no Move. The distinction matters only to a
 * **Judge**, which searches **Positions** a chosen **Move** led to — and a Move
 * that was mate leads to a Position with no Move in it, which is the answer and
 * not a malfunction.
 */
export function bestmoveOf(line: string): { move: string | null } | null {
  const named = BESTMOVE.exec(line.trim())?.groups?.move;
  if (named === undefined) return null;
  return { move: NO_MOVE.includes(named) ? null : named };
}
