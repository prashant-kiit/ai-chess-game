/** The bench: one **Decider** through one **Suite**, one **Position** at a time.
 *
 * **It is a bench, not a Bot.** The Bot's founding stance is that the UI is the
 * only interface; this does not hold that stance, because it is not a Bot. It
 * opens no browser, logs nobody in, starts no **Game** and never touches the
 * server: it builds a `Choice` itself with `choiceFrom` and calls
 * `Decider.move()` (`.scratch/eval-harness/spec.md#it-is-a-bench-not-a-bot`).
 *
 * **Strictly sequential inside one process**: one Judge, one Decider, one ask at
 * a time. Concurrency here would ruin the latency metric — an Ollama serving
 * four sequences at once reports a number about the queue, not about the model —
 * and the single-waiter `Engine` would need a queue it is defined without.
 *
 * Wall time is bought outside this file instead, by **Shards**: `main.ts` runs
 * several processes over strided slices of one Suite, and the Assessment they
 * make together reports no latency for exactly the reason above (ADR-0021).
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

/** Nothing has been refused, because there is no server to refuse anything. */
const REFUSED: ReadonlySet<string> = new Set();

/** Run one process's share of the Assessment, appending a row per **Position**
 *  as it goes.
 *
 * `indices` is which of the Suite's Positions this process has — all of them in
 * a one-Shard run, every `n`th in a sharded one.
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
  indices: readonly number[],
): Promise<Row[]> {
  const rows: Row[] = [];

  for (const [at, index] of indices.entries()) {
    // **The Suite's own index and not this process's.** A **Shard** holds a
    // strided slice, so its third Position may be the Suite's 17th, and
    // `comparisonOf` pairs two Assessments by `row.index` — a Shard numbering
    // its rows from zero would pair Positions that are not the same Position.
    const position = suite.positions[index];
    if (position === undefined) {
      throw new Fatal(`position ${index} is not in suite ${suite.suite.name}`);
    }

    const row = await assessOne(index, position, decider, judge);
    appendRow(rowsPath, row);
    rows.push(row);

    log(
      `${at + 1}/${indices.length} (position ${index}) ${position.own} ` +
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
  const choice = choiceFrom(position.fen, position.own, REFUSED);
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
      // The kind the throw site named, not a reading of the message: a rate
      // derived by matching on `"not an offered move"` would be one string edit
      // away from silently moving Positions between two columns (ADR-0023).
      return { ...row, failure: error.kind, reason: error.message };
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
