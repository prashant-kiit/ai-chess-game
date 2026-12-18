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
          ? `chose ${row.chosen} (best ${row.best}), cost ${row.cost} in ${Math.round(row.latencyMs)}ms` +
            shortlistNote(row)
          : `${row.failure}: ${row.reason ?? ""}`),
    );
  }

  return rows;
}

/** What the Shortlist did on this Position, for the line the operator watches
 *  go past. Nothing for a Decider that has no Shortlist. */
function shortlistNote(row: Row): string {
  if (row.shortlist === undefined || row.chose === undefined) return "";
  const of = `of ${row.shortlist.length}`;
  if (row.ratified === true) return ` — ratified the head ${of}`;
  if (row.chose > 0) {
    return ` — overrode the head, took ${row.chose + 1} ${of}` +
      (row.headCost === undefined ? "" : ` (the head cost ${row.headCost})`);
  }
  return ` — the head ${of}`;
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

  // **The three Shortlist columns**, asked for after the Move and not carried on
  // it: a Decider answers with a **Move** (`decider/types.ts`). A Decider with no
  // Shortlist leaves all three absent, so its rows are what they always were.
  const shortlisting = decider.shortlisting?.() ?? null;
  if (shortlisting !== null) {
    row.shortlist = shortlisting.shortlist;
    row.chose = shortlisting.chose;
    row.ratified = shortlisting.ratified;
  }

  row.cost = await costFor(chosen, index, position, judge);

  // **What the head would have Cost, where the LLM played something else.**
  // The head was not played, so no other row and no other search can say — and
  // the two numbers side by side are the verdict on the LLM
  // (`.scratch/search-decider/spec.md#what-is-measured`). One extra Judge search
  // per override and none anywhere else: where the Decider played the head, the
  // head's Cost is the Cost already recorded.
  const head = shortlisting?.shortlist[0]?.uci;
  if (shortlisting !== null && shortlisting.chose > 0 && head !== undefined) {
    row.headCost = await costFor(head, index, position, judge);
  }

  return row;
}

/** What one **Move** Cost in this Position, by the Judge.
 *
 * **The best Move Costs zero, by definition**, and is not searched for.
 *
 * Not an optimisation. Searching it gives a small positive number rather than
 * zero — the Judge at depth 16 from here and at depth 16 one **Ply** deeper
 * are two searches, and they disagree by a few centipawns: asked about a
 * Giuoco Piano Position it valued at `+22`, its own best Move came back
 * costing `21`. Recording that would put a systematic tax on every Position
 * the Decider got exactly right, which is the one Cost the spec fixes at zero.
 */
async function costFor(
  uci: string,
  index: number,
  position: Position,
  judge: Judge,
): Promise<number> {
  if (uci === position.best) return 0;

  // **A Judge's failure is the instrument breaking.** Nothing retries it, and a
  // Position it could not value is not dropped: a mean over "the Positions the
  // Judge managed" has a denominator nobody chose.
  let after;
  try {
    after = await judge.value(afterMove(position.fen, uci));
  } catch (error) {
    throw new Fatal(
      `judge failed on position ${index} (${position.fen}) after ${uci}: ` +
        (error instanceof Error ? error.message : String(error)),
    );
  }

  // The best Move's value is the Suite's cached verdict; this Move's comes from
  // the search above, negated inside `costOf` because the side to move has
  // flipped. Two plain searches and no `MultiPV`, which would silently give Cost
  // `0` to any Move outside the top N.
  return costOf(position.value, after.value);
}
