/** One line per **Position**, appended as the **Assessment** goes.
 *
 * JSONL and not JSON, because it appends: a run killed at Position 150 still
 * leaves 150 usable rows, and a run the **Judge** stopped leaves everything it
 * had reached. Nothing here buffers — a crash must not take the rows with it.
 *
 * Two readers, two files (`summary.ts` is the other): you now, wanting six
 * numbers, and a diff later, wanting to see which Positions moved. This is the
 * second one.
 */

import { appendFileSync } from "node:fs";

import type { Value } from "../decider/types.ts";
import type { Colour } from "../reading.ts";

/** Why a Position has no **Cost**. The failures a **Decider** may raise, with
 *  **Unusable** split into its two kinds (ADR-0023) — a Judge's failure is not in
 *  here, because it ends the Assessment rather than being recorded against a
 *  Position (`decider/failures.ts`).
 *
 * **`"unusable"` is legacy and is never written.** Every Assessment made before
 * the split recorded the collapsed word, and those `rows.jsonl` files are still
 * read by `compare.ts`. So the union keeps it: a row carrying it counts toward
 * the Unusable rate and toward neither the Malformed nor the Illegal rate, and
 * `summary.ts` says so rather than silently assigning it to one of them. */
export type Failure = "transient" | "malformed" | "illegal" | "unusable";

/** One Position's outcome. `null` on `chosen` and `cost` together: a Decider
 *  that did not answer has no Move to value. */
export type Row = {
  /** Which Position of the **Suite**, in the Suite's own order. */
  index: number;
  fen: string;
  /** Which **Colour** was choosing, derived from the FEN. */
  own: Colour;
  /** The Move the Decider chose, as UCI, or `null` if it did not choose one. */
  chosen: string | null;
  /** The Judge's best Move, from the Suite's cached verdict. */
  best: string;
  /** What the chosen Move Cost, in centipawns, capped. */
  cost: number | null;
  /** How long the one ask took, in milliseconds. Recorded even for a failure,
   *  so a timeout is visible as one in the rows if not in the median. */
  latencyMs: number;
  failure: Failure | null;
  /** What the Decider said when it failed, as it said it. An LLM answering with
   *  a Move nobody offered has told you something a Cost cannot. */
  reason: string | null;

  /** The **Shortlist** it chose from: the **Moves** in order, best first, with
   *  what the **Search** valued each at.
   *
   * **Absent and not `null`** for a Decider that produces no Shortlist, so an
   * `llm` or `stockfish` row is byte-identical to what it was before these
   * columns existed — `JSON.stringify` omits an `undefined` field, and two
   * Assessments of one Decider across this change have to stay comparable. */
  shortlist?: { uci: string; score: Value }[];
  /** Which of them it chose, as an index. `0` is the head. */
  chose?: number;
  /** Whether the LLM failed to name a Shortlisted Move and the head was played
   *  (ADR-0015). */
  ratified?: boolean;
  /** What the **head** of the Shortlist would have Cost on this Position.
   *
   * **The fourth column, and the only one `08` did not ask for.** The summary it
   * asks for reports `acpl` over the overrides *against the `acpl` the head
   * would have scored on those same Positions*, and nothing else in a row can
   * produce that second number: the head was not played, so the **Judge** never
   * valued it. So the bench values it, on the Positions where the two differ and
   * nowhere else — one extra Judge search per override, which is the price of
   * the one line the feature was built to print. */
  headCost?: number;
};

/** Append one row. Synchronous on purpose: the next thing this process does is
 *  a multi-second search, so the write is free, and a buffered row is a row
 *  that is not on disk when the Judge dies. */
export function appendRow(path: string, row: Row): void {
  appendFileSync(path, `${JSON.stringify(row)}\n`, "utf8");
}

/** Read rows back, for `compare.ts`.
 *
 * Blank lines are tolerated, a malformed one is not: a comparison over a file
 * half of which failed to parse is a mean with a denominator nobody chose, which
 * is the thing this harness refuses everywhere else. */
export function readRows(text: string): Row[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, at) => {
      try {
        return JSON.parse(line) as Row;
      } catch {
        throw new Error(`rows.jsonl line ${at + 1} is not a row`);
      }
    });
}

