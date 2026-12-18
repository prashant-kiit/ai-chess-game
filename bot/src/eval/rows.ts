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

import type { Colour } from "../reading.ts";

/** Why a Position has no **Cost**. Exactly the two a **Decider** may raise — a
 *  Judge's failure is not in here, because it ends the Assessment rather than
 *  being recorded against a Position (`decider/failures.ts`). */
export type Failure = "transient" | "unusable";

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

