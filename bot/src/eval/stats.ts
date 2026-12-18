/** The six metrics, the interval, and the rule that says when a difference is
 *  real.
 *
 * Pure: it is handed the rows an **Assessment** wrote and answers numbers. The
 * arithmetic is deliberately dull — the interesting decisions are the
 * denominators, and each one is stated where it is taken
 * (`.scratch/eval-harness/spec.md#what-is-reported`).
 *
 * `comparisonOf` is in here and not in `compare.ts` so that the rule sits beside
 * the interval it is about, and under test: `compare.ts` is the part that reads
 * two directories, and reading directories is not what could be subtly wrong.
 */

import { seeded } from "./random.ts";
import type { Row } from "./rows.ts";

/** A **Cost** above this is a blunder. One number, not a curve: the point is to
 *  say how often the Decider threw something away, and three pawns is the line
 *  past which it has. */
export const BLUNDER_CP = 300;

/** Resamples per bootstrap. Two thousand is well past where the percentiles
 *  stop moving for a 200-Position Suite, and still milliseconds. */
const RESAMPLES = 2_000;

/** The interval's width. 95%, so the percentiles are the 2.5th and 97.5th. */
const TAIL = 0.025;

/** Fixed, so two readings of one `rows.jsonl` give one interval.
 *
 * The **Decider** is non-deterministic and the Judge is not reproducible
 * either, which is plenty of wobble already; a bootstrap that added its own
 * would make the same file disagree with itself, and an interval nobody can
 * reproduce is not evidence of anything.
 */
const SEED = 0x5ee_d51;

/** An interval around a mean, in centipawns. */
export type Interval = { low: number; high: number };

/** Everything `summary.md` prints, and nothing about provenance. */
export type Metrics = {
  /** How many **Positions** the Suite put to the Decider. */
  positions: number;
  /** How many it answered with an offered **Move**. The denominator of
   *  everything about Cost. */
  answered: number;
  /** Mean Cost over the answered Positions — the headline. `acpl`, after the
   *  unit, the way `fen` and `uci` are named after their notations. */
  acpl: number | null;
  medianCost: number | null;
  /** A bootstrap 95% interval for `acpl`. Sampling error across Positions, and
   *  **not** run-to-run wobble — see `summary.ts`. */
  interval: Interval | null;
  /** Share of answered Positions whose Cost was above `BLUNDER_CP`. */
  blunderRate: number | null;
  /** Share of all Positions answered with something that was not an offered
   *  Move. Over all Positions, because an unusable answer is a thing the
   *  Decider did and not a Position that went missing. */
  unusableRate: number | null;
  /** Share of all Positions the Decider could not answer at all. */
  transientRate: number | null;
  /** How long one ask took, over the asks that produced a Move. A `Transient`
   *  is usually a timeout, so its latency is `<PART>_BOT_DECIDER_TIMEOUT_MS`
   *  read back rather than anything about the model. */
  medianLatencyMs: number | null;
  /** How often the chosen Move was the Judge's best. **Secondary**: many
   *  Positions have several near-equal best Moves, so a Decider can post a Cost
   *  of zero while matching nothing. */
  top1: number | null;
};

/** The six metrics over one Assessment's rows. */
export function metricsOf(rows: readonly Row[]): Metrics {
  const answered = rows.filter(isAnswered);
  const costs = answered.map((row) => row.cost);

  return {
    positions: rows.length,
    answered: answered.length,
    acpl: meanOf(costs),
    medianCost: medianOf(costs),
    interval: intervalOf(costs),
    blunderRate: shareOf(costs.filter((cost) => cost > BLUNDER_CP).length, costs.length),
    unusableRate: shareOf(rows.filter((row) => row.failure === "unusable").length, rows.length),
    transientRate: shareOf(rows.filter((row) => row.failure === "transient").length, rows.length),
    medianLatencyMs: medianOf(answered.map((row) => row.latencyMs)),
    top1: shareOf(answered.filter((row) => row.chosen === row.best).length, answered.length),
  };
}

/** A bootstrap 95% interval for the mean, or `null` for a sample too small to
 *  resample meaningfully.
 *
 * Cost is heavy-tailed — a handful of blunders dominate the mean — so the
 * normal-approximation interval a standard error would give is wrong in the
 * direction that matters. Resampling makes no claim about the shape.
 */
export function intervalOf(sample: readonly number[]): Interval | null {
  if (sample.length < 2) return null;

  const next = seeded(SEED);
  const means: number[] = [];
  for (let resample = 0; resample < RESAMPLES; resample++) {
    let total = 0;
    for (let draw = 0; draw < sample.length; draw++) {
      total += sample[Math.floor(next() * sample.length)] ?? 0;
    }
    means.push(total / sample.length);
  }

  means.sort((a, b) => a - b);
  return { low: percentileOf(means, TAIL), high: percentileOf(means, 1 - TAIL) };
}


/** A Position the Decider answered with an offered Move, which is the only kind
 *  that has a Cost. Narrows, so `row.cost` below needs no assertion. */
function isAnswered(row: Row): row is Row & { cost: number; chosen: string } {
  return row.failure === null && row.cost !== null && row.chosen !== null;
}

function meanOf(sample: readonly number[]): number | null {
  if (sample.length === 0) return null;
  return sample.reduce((total, value) => total + value, 0) / sample.length;
}

/** The middle value, or the mean of the middle two. Beside the mean because
 *  Cost is heavy-tailed, and the two together say whether the mean is a
 *  description or a handful of blunders. */
function medianOf(sample: readonly number[]): number | null {
  if (sample.length === 0) return null;
  const sorted = [...sample].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** A share, or `null` when nothing was counted. `0/0` is not `0`: a rate over
 *  no Positions is a number nobody measured. */
function shareOf(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

/** The nearest-rank percentile of an already-sorted sample. */
function percentileOf(sorted: readonly number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}


/** Whether two intervals overlap, which is this harness's whole test for "is
 *  this difference real". They do: nothing happened. */
export function overlap(one: Interval, other: Interval): boolean {
  return one.low <= other.high && other.low <= one.high;
}

/** One side of a comparison: an **Assessment** reduced to what comparing needs.
 *
 * The Suite's name **and hash**, because two Assessments are comparable only if
 * they faced the same **Positions**, and the hash is the only thing that proves
 * it. */
export type Side = {
  /** How to name this Assessment in the verdict — its directory. */
  label: string;
  suite: string;
  suiteHash: string;
  acpl: number | null;
  interval: Interval | null;
};

/** What comparing two Assessments is allowed to conclude.
 *
 * Three answers and two of them are refusals, which is the point: **the tool
 * declines rather than caveats**
 * (`.scratch/eval-harness/spec.md#when-a-difference-is-real`). A caveat under a
 * number is read as a number; a refusal is read as a refusal.
 */
export type Comparison =
  /** Different **Suites**, so the question has no answer — not a close one. */
  | { kind: "different suites"; why: string }
  /** One of them measured nothing to compare. */
  | { kind: "nothing to compare"; why: string }
  /** The intervals overlap: not a real difference, whatever the means say. */
  | { kind: "not a real difference"; why: string }
  /** The intervals are disjoint. `better` is the label with the lower **Cost**,
   *  because a Cost is how much was thrown away and less is better. */
  | { kind: "real"; better: string; worse: string; byCp: number };

/** Compare two Assessments, declining wherever a comparison would be a fiction.
 *
 * It refuses on different Suites **before** it looks at the numbers. Two Suites
 * are two sets of Positions, so their means are not two measurements of one
 * thing — and a tool that answered anyway would be inviting the one comparison
 * that is never valid.
 */
export function comparisonOf(one: Side, other: Side): Comparison {
  if (one.suite !== other.suite || one.suiteHash !== other.suiteHash) {
    return {
      kind: "different suites",
      why:
        `${one.label} ran ${one.suite} (${one.suiteHash.slice(0, 19)}…) and ${other.label} ran ` +
        `${other.suite} (${other.suiteHash.slice(0, 19)}…). Two suites are two sets of positions, ` +
        "so their means are not two measurements of one thing.",
    };
  }

  const mine = one.acpl;
  const theirs = other.acpl;
  if (mine === null || theirs === null || one.interval === null || other.interval === null) {
    return {
      kind: "nothing to compare",
      why: "an assessment with no answered positions has no mean cost and no interval.",
    };
  }

  if (overlap(one.interval, other.interval)) {
    return {
      kind: "not a real difference",
      why:
        `the 95% intervals overlap (${fixed(one.interval)} and ${fixed(other.interval)}), so the ` +
        `gap between ${mine.toFixed(1)} and ${theirs.toFixed(1)} cp is within what two ` +
        "assessments of one unchanged decider would differ by.",
    };
  }

  // Lower is better: a **Cost** is how much the Decider threw away.
  const oneIsBetter = mine < theirs;
  return {
    kind: "real",
    better: oneIsBetter ? one.label : other.label,
    worse: oneIsBetter ? other.label : one.label,
    byCp: Math.abs(mine - theirs),
  };
}

function fixed(interval: Interval): string {
  return `${interval.low.toFixed(1)}–${interval.high.toFixed(1)}`;
}
