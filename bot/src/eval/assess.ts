/** The bench: one **Decider** through one **Suite**, one **Position** at a time.
 *
 * **It is a bench, not a Bot.** The Bot's founding stance is that the UI is the
 * only interface; this does not hold that stance, because it is not a Bot. It
 * opens no browser, logs nobody in, starts no **Game** and never touches the
 * server: it builds a `Choice` itself with `choiceFrom` and calls
 * `Decider.move()` (`.scratch/eval-harness/spec.md#it-is-a-bench-not-a-bot`).
 *
 * **Strictly sequential**: one Judge process, one Decider, one ask at a time.
 * Concurrency would cut the wall time and ruin the latency metric — an Ollama
 * serving four sequences at once reports a number about the queue, not about the
 * model. An hour is acceptable for something run on purpose and never in CI.
 */

import { performance } from "node:perf_hooks";

import { choiceFrom } from "../decider/choice.ts";
import { Transient, Unusable } from "../decider/failures.ts";
import { afterMove } from "../decider/rules.ts";
import type { Decider } from "../decider/types.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import { costOf } from "./cost.ts";
import type { Judge } from "./judge.ts";
import { type Row, appendRow } from "./rows.ts";
import type { Loaded, Position } from "./suite.ts";

/** The **Clock** both sides are shown, `mm:ss` as the header renders it.
 *
 * **Fabricated, and a known distortion.** `llm.ts` puts both Clocks into the
 * prompt verbatim and tells the model to answer quickly when its own is low, so
 * this is part of the Candidate's input and not a placeholder: a full 30-minute
 * Clock on a Position at move 40 is a lie the model can read, and a low one
 * makes it answer fast and badly.
 *
 * **Fixed**, because a Clock that varied between Assessments would be a second
 * dial nobody chose. **Equal**, so it never tells the model it is behind.
 * **Recorded** in every Assessment, so a later reader knows what the model was
 * told. Half of `APP_GAME_MINUTES`, which is neither the lie of a full Clock on
 * a late Position nor the hurry of a nearly empty one.
 *
 * The Stockfish Decider cannot see it at all — it ignores both Clocks and
 * searches to a fixed depth — so this distorts exactly one of the two Deciders.
 */
export const CLOCK = "15:00";

/** Nothing has been refused, because there is no server to refuse anything. */
const REFUSED: ReadonlySet<string> = new Set();

/** Run the Assessment, appending a row per Position as it goes.
 *
 * Answers the rows it wrote. It throws only for the two things that are the
 * instrument breaking rather than a finding — a **Judge** that died and a Suite
 * entry `choiceFrom` would not take — and the `rows.jsonl` already written stays
 * on disk, so stopping loses nothing.
 */
export async function assess(
  suite: Loaded,
  decider: Decider,
  judge: Judge,
  rowsPath: string,
): Promise<Row[]> {
  const rows: Row[] = [];

  for (const [index, position] of suite.positions.entries()) {
    const row = await assessOne(index, position, decider, judge);
    appendRow(rowsPath, row);
    rows.push(row);

    log(
      `${index + 1}/${suite.positions.length} ${position.own} ` +
        (row.failure === null
          ? `chose ${row.chosen} (best ${row.best}), cost ${row.cost} in ${Math.round(row.latencyMs)}ms`
          : `${row.failure}: ${row.reason ?? ""}`),
    );
  }

  return rows;
}

async function assessOne(
  index: number,
  position: Position,
  decider: Decider,
  judge: Judge,
): Promise<Row> {
  // `own` comes from the FEN, so this can only answer `null` for a Suite entry
  // the loader should have refused. Loudly either way: a `null` quietly skipped
  // is a Position missing from a mean nobody would question.
  const choice = choiceFrom(position.fen, position.own, { own: CLOCK, opponent: CLOCK }, REFUSED);
  if (choice === null) {
    throw new Fatal(`suite entry ${index} (${position.fen}) is not a choice — choiceFrom said null`);
  }

  const row: Row = {
    index,
    fen: position.fen,
    own: position.own,
    chosen: null,
    best: position.best,
    cost: null,
    latencyMs: 0,
    failure: null,
    reason: null,
  };

  // **One ask per Position, and no bench-level retry.** `play.ts` retries
  // `Transient` and `Unusable` for ever, which is right for a **Game** and fatal
  // here: one wedged Position would hang a 200-Position Assessment and leave no
  // number at all. The Decider's own retries stay — `llm.ts` has `ATTEMPTS = 3`
  // — and the bench asks once. An LLM answering with a **Move** nobody offered
  // has told you something a Cost cannot, so it is reported beside the Cost
  // rather than retried away.
  const started = performance.now();
  let chosen: string;
  try {
    chosen = await decider.move(choice);
  } catch (error) {
    row.latencyMs = performance.now() - started;
    if (error instanceof Unusable) {
      return { ...row, failure: "unusable", reason: error.message };
    }
    if (error instanceof Transient) {
      return { ...row, failure: "transient", reason: error.message };
    }
    // Neither of the two a Decider is allowed to raise. Not a finding about
    // chess, so it stops the Assessment the way a Judge's failure does.
    throw error;
  }
  row.latencyMs = performance.now() - started;
  row.chosen = chosen;

  // **The best Move Costs zero, by definition**, and is not searched for.
  //
  // Not an optimisation. Searching it gives a small positive number rather than
  // zero — the Judge at depth 16 from here and at depth 16 one **Ply** deeper
  // are two searches, and they disagree by a few centipawns: asked about a
  // Giuoco Piano Position it valued at `+22`, its own best Move came back
  // costing `21`. Recording that would put a systematic tax on every Position
  // the Decider got exactly right, which is the one Cost the spec fixes at zero.
  if (chosen === position.best) {
    row.cost = 0;
    return row;
  }

  // **A Judge's failure is the instrument breaking.** Nothing retries it, and a
  // Position it could not value is not dropped: a mean over "the Positions the
  // Judge managed" has a denominator nobody chose.
  let after;
  try {
    after = await judge.value(afterMove(position.fen, chosen));
  } catch (error) {
    throw new Fatal(
      `judge failed on position ${index} (${position.fen}) after ${chosen}: ` +
        (error instanceof Error ? error.message : String(error)),
    );
  }

  // The best Move's value is the Suite's cached verdict; the chosen Move's comes
  // from the search above, negated inside `costOf` because the side to move has
  // flipped. Two plain searches and no `MultiPV`, which would silently give Cost
  // `0` to any Move outside the top N.
  row.cost = costOf(position.value, after.value);
  return row;
}
