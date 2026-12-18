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

/** What a run of a Decider is: a **Game** through the UI, or an **Assessment**
 *  on the bench.
 *
 * Only one Decider reads it, and only for its budget: the `search` one spends
 * wall-clock in a Game and a fixed node count in an Assessment, because an
 * `acpl` that depended on what else the laptop was doing would not be a number
 * two Assessments could be compared on
 * (`.scratch/search-decider/spec.md#the-search`). It is passed to `deciderFrom`
 * rather than read from the environment: the bench and the Bot are two call
 * sites, not two configurations.
 */
export type Setting = "game" | "assessment";

/** What a **Search** values a **Move** at, written the way UCI writes it.
 *
 * The same shape as `search/src/search.ts`'s `Value`, copied rather than
 * imported for the reason that file copies it from `eval/cost.ts`:
 * `decider/searching.ts` is the one module in `bot/` that imports `search/`
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)),
 * and a type on the `Decider` interface cannot be the thing that breaks it.
 */
export type Value = { cp: number } | { mate: number };

/** One **Move** of a **Shortlist**, as the things that read one see it.
 *
 * The structural shape of `search/src/search.ts`'s `Shortlisted`, written out
 * here rather than imported so that **asking the Search stays contained**: only
 * `searching.ts` and `search.ts` import the `search` package
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)), and
 * `prompt.ts` is a pure function over this shape that needs no worker thread to
 * test. Structural, so a real `Shortlisted` is one of these.
 */
export type Shortlisted = {
  /** The Move, as the Bot plays it. */
  uci: string;
  /** The Move, as a person reads it. */
  san: string;
  /** Its principal variation, in SAN, this Move first. */
  line: string[];
  /** What the Search valued it at. */
  score: Value;
};

/** The **Moves** a **Search** could not separate, best first, never empty.
 *
 * The structural shape of the `search` package's `Shortlist`, for the same
 * reason as `Shortlisted` above: `searching.ts` is the one module in `bot/` that
 * imports the package, and everything downstream of it — the choice, the
 * prompt, the record an Assessment keeps — is a pure function over this shape.
 */
export type Shortlist = {
  moves: Shortlisted[];
  /** Nodes actually spent. */
  nodes: number;
  /** The depth of the last completed iteration. */
  depth: number;
};

/** What a Decider built on a **Shortlist** chose from, for one **Move**.
 *
 * Reported *beside* the Move and not inside it: `move()` answers one of
 * `choice.moves` and nothing else, so a **Game** is unaffected by this existing
 * and the `llm` and `stockfish` Deciders have none of it. An **Assessment** asks
 * for it after each Move and writes it into three columns
 * (`eval/rows.ts`), which is the only thing that reads it.
 */
export type Shortlisting = {
  /** The Shortlist it chose from: the **Moves** in order, best first, with what
   *  the Search valued each at. */
  shortlist: { uci: string; score: Value }[];
  /** Which of them was chosen, as an index into `shortlist`. `0` is the head. */
  chose: number;
  /** Whether the LLM failed to name a Shortlisted Move and the head was played
   *  (ADR-0015). Always `false` for a Decider with no LLM to fail. */
  ratified: boolean;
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

  /** What the **Shortlist** for the last Move was, and what was taken from it,
   *  or `null` for a Move that had none.
   *
   * **Optional, and asked only by an Assessment.** A Decider that does not
   * search has no Shortlist and does not implement it; `play.ts` never asks.
   * This is the seam the three Shortlist columns come through, and it is a
   * method rather than a field on the answer so that `move()` keeps answering a
   * **Move** and the rows of a `llm` or `stockfish` Assessment stay exactly what
   * they were.
   */
  readonly shortlisting?: () => Shortlisting | null;
};
