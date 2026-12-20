/** The **Evaluation** seam: what a leaf node is worth.
 *
 * One Evaluation, learned from the trained weights `nnue.ts` reads. There were
 * two for exactly one release — `written`, the hand-written material, piece-
 * square, mobility, king-safety and pawn-structure terms `search (2M nodes,
 * v2)` was assessed with — and they are gone with `evaluate.ts`, because the
 * paired comparison came back **−16.8 cp over `main-800`, 95% interval −21.6 –
 * −11.7** ([ADR-0020](../../docs/adr/0020-the-evaluation-is-learned-and-not-written.md),
 * `.scratch/nnue-evaluation/issues/05-the-paired-comparison.md`). A permanent
 * fallback would be a permanent ambiguity about which player was assessed.
 *
 * **This module is still a seam and not a pass-through.** It is the only place
 * that knows an Evaluation is bounded, and the only place that binds one to the
 * `Board` it will watch. A `Searcher` is handed a function and never asks what
 * computes it.
 */

import type { Board } from "./board.ts";
import { Accumulators, netOf } from "./nnue.ts";

/** What a **Position** is worth to the side to move, in centipawns. */
export type Evaluation = (board: Board) => number;

/** How far from zero an Evaluation may be.
 *
 * `MATE` is 30,000 and `search.ts` reads anything beyond `MATE - MAX_PLY`
 * (29,936) as a mate — it would end iterative deepening early on a Position
 * with no mate in it. A correctly scaled net cannot reach that, so this bound
 * is unreachable in practice and is here for the case where it is not: a
 * mis-scaled net must play badly, never hallucinate a mate. `nnue.test.ts`
 * asserts it stays unreachable across the bench suite.
 */
export const BOUND = 10_000;

function bounded(cp: number): number {
  return cp > BOUND ? BOUND : cp < -BOUND ? -BOUND : cp;
}

/** The Evaluation a **Search** uses, kept in step with one `Board` instead of
 *  rebuilt.
 *
 * It attaches to the Board and must be the only thing that does. Identical
 * numbers to `evaluateNet`'s full rebuild at every Position — `nnue.test.ts`
 * asserts that over every Position reachable in three **Moves** from each perft
 * Position, which is what makes the incremental path a speed change and nothing
 * else.
 */
export function evaluationOf(board: Board): Evaluation {
  const accumulators = new Accumulators(netOf(), board);
  return () => bounded(accumulators.evaluate());
}
