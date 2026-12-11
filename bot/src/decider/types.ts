/** What a Decider is, and what it is shown.
 *
 * A Decider is the one thing that chooses a Bot's Move. Exactly one is active
 * for a run (`.scratch/llm-decider/spec.md#exactly-one-decider`): there is no
 * fallback from one to another, so nothing in here may reach for a second.
 *
 * Both methods are handed candidate squares and must answer with squares from
 * that list. A Decider is never the authority on legality — the app already
 * decided that, and `destination` is only ever offered squares it lit up.
 */

import type { Colour } from "../reading.ts";

/** What the rendered page says about the board, and no more.
 *
 * **This is not a Position and must not be called one.** A Position includes
 * castling rights, en passant availability and whose Turn it is; the app holds
 * that FEN in a store and renders none of it, and reading the store is the one
 * thing the Bot may not do (`spec.md#the-ui-is-the-only-interface`). So what a
 * Decider gets is where the pieces stand, which side it is, and whether the
 * screen says Check.
 *
 * A Decider that wants the rest must be told it is unknown rather than left to
 * assume the board field is a whole Position.
 */
export type BoardView = {
  /** The piece placement as FEN writes it — `rnbqkbnr/pppppppp/8/...` — ranks
   *  eight down to one, from the board's own point of view and not the Bot's. */
  placement: string;
  /** Which side the Bot is playing. */
  own: Colour;
  /** Whether the screen is showing Check. The side in check is the side to
   *  move, and a Decider is only ever consulted on its own Turn, so this says
   *  "we are in check" and never the Opponent. */
  inCheck: boolean;
};

/** How a Bot chooses. One per way of choosing; `index.ts` holds the registry. */
export type Decider = {
  /** Which Decider this is, for the one line the log prints at startup. */
  readonly name: string;

  /** The Bot's own occupied squares, best first.
   *
   * A **ranking**, not one square, because nobody here knows the legal Moves:
   * the Bot discovers them by clicking a piece and seeing what lights up. It
   * walks this list and stops at the first piece that lights something up, so
   * naming a pinned knight costs one attempt instead of a stalled Turn — and
   * the walk is still this Decider's own ordering, never random.
   *
   * May be shorter than `candidates`, and may not contain anything else.
   */
  pieces(view: BoardView, candidates: readonly string[]): Promise<string[]>;

  /** One of the squares the app lit up for the piece on `from`.
   *
   * Every one of them is a legal Move, which is why no Decider can play an
   * illegal one. `lit` is never empty: the Bot does not ask when there is
   * nothing to choose from.
   */
  destination(view: BoardView, from: string, lit: readonly string[]): Promise<string>;
};
