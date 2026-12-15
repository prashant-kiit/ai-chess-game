/** Assembling what a Decider is given, out of what the page says.
 *
 * Pure, and it knows no selectors: it is handed what `page/board.ts` read and
 * says what it means, which is the same reason `reading.ts` sits outside
 * `page/`. The chess of it lives in `rules.ts`; this is the shape.
 */

import type { Clocks, Colour } from "../reading.ts";
import { legalMoves, opponentMoves, sideToMove } from "./rules.ts";
import type { Choice } from "./types.ts";

/** What the Bot may be shown about this Turn, minus anything already refused.
 *
 * `refused` is the Moves the app would not take this Turn (ADR-0013). Excluded
 * rather than retried, so a rules library that disagrees with the server costs
 * one Move and then corrects itself, instead of a Decider being handed the
 * same impossible Move for ever.
 *
 * `null` when there is nothing to choose from: a Position that is not ours to
 * move, every legal Move already refused, or none generated at all. The caller
 * waits rather than asking a Decider to choose from an empty list.
 *
 * The side-to-move check is not redundant with waiting for the Turn. The FEN is
 * the *painted* Position, so between the Turn indicator saying "Your move" and
 * this read, the Opponent may already have been painted into the next one — and
 * `chess.js` answers only for the side to move, so generating from it would hand
 * a Decider the **Opponent**'s Moves as if they were ours.
 */
export function choiceFrom(
  position: string,
  own: Colour,
  clocks: Clocks,
  refused: ReadonlySet<string>,
): Choice | null {
  if (sideToMove(position) !== own) return null;

  const moves = legalMoves(position).filter((uci) => !refused.has(uci));
  if (moves.length === 0) return null;

  return {
    position,
    own,
    clocks,
    moves,
    // Not filtered by `refused`: those are our Moves the server would not take,
    // and say nothing about what the Opponent may reply with.
    opponentMoves: opponentMoves(position),
  };
}
