/** What a Decider is, and what it is given to choose from.
 *
 * A Decider is the one thing that chooses a Bot's Move. Exactly one is active
 * for a run
 * (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`):
 * there is no fallback from one to another, so nothing in here may reach for a
 * second.
 *
 * One method, asked once per Turn. It is handed every legal Move and answers
 * with one of them, so choosing the piece and choosing where it goes are the
 * same decision — which is what they always were for anyone who could see the
 * whole board at once.
 */

import type { Clocks, Colour } from "../reading.ts";

/** Everything a Decider is given to make one choice.
 *
 * `position` is a whole **Position** — castling rights, en passant and the
 * side to move included — because `Game.tsx` renders the painted FEN into
 * `data-fen` for exactly this (ADR-0013). The only thing still unknown is the
 * **Moves** played so far, which nothing renders.
 */
export type Choice = {
  /** The Position, in FEN. */
  position: string;
  /** Which side the Bot is playing. */
  own: Colour;
  /** Both Clocks, for a Decider that wants to spend its time accordingly. */
  clocks: Clocks;
  /** Every legal Move, as UCI, with the refused ones of this Turn removed.
   *  Never empty: the Bot does not ask when there is nothing to choose from. */
  moves: readonly string[];
  /** Every Move the Opponent could reply with, or `null` when that could not
   *  be worked out — which is whenever the Bot is in check (`rules.ts`). */
  opponentMoves: readonly string[] | null;
};

/** How a Bot chooses. One per way of choosing; `index.ts` holds the registry. */
export type Decider = {
  /** Which Decider this is, for the one line the log prints at startup. */
  readonly name: string;

  /** One of `choice.moves`, as UCI.
   *
   * Legality is not this Decider's to judge and never was: the list it is
   * given came from a rules library, and the server rules on what it answers.
   * An answer that is not in the list is a failure, not a Move — nothing here
   * corrects one (`parse.ts`).
   */
  move(choice: Choice): Promise<string>;
};
