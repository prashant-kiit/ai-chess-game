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
import type { Failure, Row } from "./rows.ts";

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
  /** Share of all Positions whose **Reply** named no **Move** at all — not JSON,
   *  no object, no move field, or an **Engine** line naming no Move. Says the
   *  **Decider** did not answer the question it was asked, and says nothing about
   *  its chess (ADR-0023). */
  malformedRate: number | null;
  /** Share of all Positions whose **Reply** named a **Move** cleanly and named
   *  one that was never offered. Says the Decider answered and got the chess
   *  wrong — **the one failure an Engine cannot have**, which is why it is worth
   *  its own column (ADR-0023). */
  illegalRate: number | null;
  /** Share of all Positions answered with something that was not an offered
   *  Move: `malformedRate` and `illegalRate` together, plus any legacy
   *  `"unusable"` row from an Assessment made before the split.
   *
   * **Kept, and kept meaning what it meant**, so that every Assessment already
   * on disk stays readable against a new one on this line at least. Over all
   * Positions, because an unusable answer is a thing the Decider did and not a
   * Position that went missing. */
  unusableRate: number | null;
  /** Share of all Positions the Decider could not answer at all. */
  transientRate: number | null;
  /** How long one ask took, over the asks that produced a Move. A `Transient`
   *  is usually a timeout, so its latency is `<PART>_BOT_DECIDER_TIMEOUT_MS`
   *  read back rather than anything about the model.
   *
   * **`null` when the Assessment did not measure latency** — more than one
   * **Shard**, or the **Oracle** — and not merely when no Position answered. The
   * rows keep their own `latencyMs` either way: it is still what that ask took
   * (ADR-0021). */
  medianLatencyMs: number | null;
  /** How often the chosen Move was the Judge's best. **Secondary**: many
   *  Positions have several near-equal best Moves, so a Decider can post a Cost
   *  of zero while matching nothing. */
  top1: number | null;
  /** What happened at the **Shortlist**, or `null` for an Assessment that has
   *  none — which is every `llm` and `stockfish` one. */
  shortlists: ShortlistFigures | null;
};

/** The verdict on the LLM, for an Assessment of a Decider that chose from a
 *  **Shortlist**. Counts and rates *about* Shortlists, which is why it is not
 *  called `Shortlists`.
 *
 * `acpl` says how well the Decider chose; these say whether the LLM was the
 *  reason. Nothing else in the harness can produce the last two
 * (`.scratch/search-decider/spec.md#what-is-measured`).
 */
export type ShortlistFigures = {
  /** Positions that had a Shortlist at all. */
  positions: number;
  /** Positions where the **Shortlist** held more than one **Move** — the ones
   *  the Search could not settle on its own, and so the ones a `guided` run
   *  actually asks its LLM about.
   *
   * **The denominator of the two rates below**: a Position with one sound Move
   * is never asked about, and counting it as a Position the LLM answered would
   * flatter a Decider whose LLM never answers. Named for what it is rather than
   * for what `guided` does with it, because a `search` Assessment has these
   * Positions too and no LLM to ask. */
  undecided: number;
  /** Share of the asked Positions where the LLM did not name a Shortlisted Move
   *  and the head was played. */
  ratificationRate: number | null;
  /** Share of the asked Positions where it chose something other than the head.
   *  A ratification plays the head, so it is never a disagreement. */
  disagreementRate: number | null;
  /** How many Positions it overrode the head on, with a Cost for both. */
  overrode: number;
  /** `acpl` over those Positions only. */
  overrodeAcpl: number | null;
  /** What the head would have Cost on those same Positions. **The two side by
   *  side are the answer to the question the feature was built to ask**, and the
   *  answer may be that the LLM makes it worse. */
  headAcpl: number | null;
};

/** The six metrics over one Assessment's rows.
 *
 * `measuresLatency` is false for an Assessment whose processes competed, or
 * whose **Decider** was the Oracle; the median is then `null` and `summary.ts`
 * prints `—`, because a caveat printed under a number is read as a number
 * (ADR-0021). It defaults true so that `compare.ts`, which recomputes metrics
 * from two directories and prints no latency at all, is unchanged.
 */
export function metricsOf(rows: readonly Row[], measuresLatency = true): Metrics {
  const answered = rows.filter(isAnswered);
  const costs = answered.map((row) => row.cost);

  return {
    positions: rows.length,
    answered: answered.length,
    acpl: meanOf(costs),
    medianCost: medianOf(costs),
    interval: intervalOf(costs),
    blunderRate: shareOf(costs.filter((cost) => cost > BLUNDER_CP).length, costs.length),
    malformedRate: shareOf(countOf(rows, "malformed"), rows.length),
    illegalRate: shareOf(countOf(rows, "illegal"), rows.length),
    // The sum, and the legacy word with it. A row carrying `"unusable"` was
    // written before the split and cannot be assigned to either half without
    // inventing a fact, so it counts here and in neither of the two above —
    // `summary.ts` says so rather than leaving a reader to find the gap.
    unusableRate: shareOf(
      countOf(rows, "malformed") + countOf(rows, "illegal") + countOf(rows, "unusable"),
      rows.length,
    ),
    transientRate: shareOf(rows.filter((row) => row.failure === "transient").length, rows.length),
    medianLatencyMs: measuresLatency ? medianOf(answered.map((row) => row.latencyMs)) : null,
    top1: shareOf(answered.filter((row) => row.chosen === row.best).length, answered.length),
    shortlists: shortlistsOf(rows),
  };
}

/** The Shortlist figures, or `null` when no row had a Shortlist.
 *
 * `null` and not a record of zeroes: an `llm` Assessment's summary must not grow
 * a section of dashes about a thing that Decider does not do.
 */
function shortlistsOf(rows: readonly Row[]): ShortlistFigures | null {
  const shortlisted = rows.filter(hasShortlist);
  if (shortlisted.length === 0) return null;

  // Asked only where there was something to choose between. A Position whose
  // Shortlist held one Move was played unasked (`decider/guided.ts`).
  const undecided = shortlisted.filter((row) => row.shortlist.length > 1);
  // An override is a Position where the LLM answered, and answered something
  // other than the head. `ratified` is tested rather than inferred from the
  // index: a ratification plays the head and so indexes `0`, but an invariant
  // this number depends on is better enforced than asserted — that is exactly
  // how the index bug `shortlisting.test.ts` now holds got as far as it did.
  const overrode = undecided.filter(
    (row) => row.chose > 0 && !row.ratified && row.failure === null,
  );

  return {
    positions: shortlisted.length,
    undecided: undecided.length,
    ratificationRate: shareOf(undecided.filter((row) => row.ratified).length, undecided.length),
    disagreementRate: shareOf(overrode.length, undecided.length),
    overrode: overrode.length,
    overrodeAcpl: meanOf(overrode.map((row) => row.cost).filter(isNumber)),
    // Over the same Positions, which is the whole point of the pair. A row that
    // overrode the head and has no `headCost` would quietly shrink this
    // denominator, so it is counted in `overrode` and left out of the mean —
    // visible as the two means being over different counts rather than as a
    // number that silently moved.
    headAcpl: meanOf(overrode.map((row) => row.headCost).filter(isNumber)),
  };
}

/** A row with the three Shortlist columns filled. Narrows, so nothing below
 *  needs an assertion. */
function hasShortlist(
  row: Row,
): row is Row & { shortlist: NonNullable<Row["shortlist"]>; chose: number; ratified: boolean } {
  return row.shortlist !== undefined && row.chose !== undefined && row.ratified !== undefined;
}

function isNumber(value: number | null | undefined): value is number {
  return typeof value === "number";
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


/** How many rows failed this way. */
function countOf(rows: readonly Row[], failure: Failure): number {
  return rows.filter((row) => row.failure === failure).length;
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


/** Whether two intervals overlap.
 *
 * **No longer the verdict, and no longer called by anything that decides
 * one** — `comparisonOf` pairs the Positions instead. Two Assessments of one
 * **Suite** measured the same Positions, so testing their means as two
 * independent samples throws the pairing away, and it is the least sensitive
 * test available: three runs of the unchanged `search` Decider span 2 cp while
 * each run's interval is ±10 cp wide.
 *
 * Kept and exported for `stats.test.ts`, which uses it to assert the premise
 * the paired rule exists for: that a difference can be real *while* the two
 * intervals overlap. A test that merely asserted the new rule's output would
 * not say why the old one was replaced.
 */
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
  /** Every answered Position's **Cost**, by its index in the **Suite**.
   *
   * **The verdict is computed from this and not from `acpl`.** Two Assessments
   * of one Suite measured the same Positions, so a Position's Cost under each
   * is a *pair* and the difference between them is the measurement; the two
   * means are a summary of it. Keyed by index rather than held in order,
   * because a run killed at Position 150 leaves 150 rows and the pairing has to
   * survive that.
   */
  costs: ReadonlyMap<number, number>;
};

/** What comparing two Assessments is allowed to conclude.
 *
 * Four answers and two of them are refusals, which is the point: **the tool
 * declines rather than caveats**
 * (`.scratch/eval-harness/spec.md#when-a-difference-is-real`). A caveat under a
 * number is read as a number; a refusal is read as a refusal.
 */
export type Comparison =
  /** Different **Suites**, so the question has no answer — not a close one. */
  | { kind: "different suites"; why: string }
  /** One of them measured nothing to compare. */
  | { kind: "nothing to compare"; why: string }
  /** The paired difference's interval straddles zero: not a real difference,
   *  whatever the means say. */
  | { kind: "not a real difference"; why: string; paired: Paired }
  /** The paired difference's interval excludes zero. `better` is the label with
   *  the lower **Cost**, because a Cost is how much was thrown away and less is
   *  better. `byCp` is the mean of the per-Position differences — which is the
   *  difference of the two means over the paired Positions, and **not** the
   *  difference of the two `acpl`s, when one side answered a Position the other
   *  did not. */
  | { kind: "real"; better: string; worse: string; byCp: number; paired: Paired };

/** Two Assessments' Positions lined up against each other.
 *
 * `differences` is one Cost minus the other, per Position, for the Positions
 * **both** sides answered. A Position only one side answered is dropped rather
 * than paired against nothing — and counted, because a comparison that quietly
 * dropped a third of the Suite is a comparison over a Suite nobody chose.
 */
export type Paired = {
  /** How many Positions both sides answered. */
  positions: number;
  /** How many one side answered and the other did not. */
  dropped: number;
  /** Mean of the per-Position differences, signed: negative where the first
   *  side Cost less. `null` when nothing paired. */
  meanDifference: number | null;
  /** A bootstrap 95% interval for that mean. The verdict is whether this
   *  excludes zero. */
  interval: Interval | null;
};

/** Line two Assessments' Costs up by Position.
 *
 * Exported for the same reason `intervalOf` is: it is the arithmetic the
 * verdict rests on, and it is testable without two directories on disk.
 */
export function pairedOf(
  one: ReadonlyMap<number, number>,
  other: ReadonlyMap<number, number>,
): Paired {
  const differences: number[] = [];
  for (const [index, cost] of one) {
    const theirs = other.get(index);
    if (theirs === undefined) continue;
    differences.push(cost - theirs);
  }

  // Both directions: a Position the second side answered and the first did not
  // is just as dropped as the other way round.
  const dropped = one.size + other.size - 2 * differences.length;

  return {
    positions: differences.length,
    dropped,
    meanDifference: meanOf(differences),
    interval: intervalOf(differences),
  };
}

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

  const paired = pairedOf(one.costs, other.costs);
  if (paired.meanDifference === null || paired.interval === null) {
    return {
      kind: "nothing to compare",
      why: whyNothingPaired(paired),
    };
  }

  // **Zero is the question**, and the whole of it. An interval around the
  // per-Position difference that contains zero is a difference the same Decider
  // assessed twice could have produced.
  if (paired.interval.low <= 0 && paired.interval.high >= 0) {
    return {
      kind: "not a real difference",
      why:
        `over the ${paired.positions} positions both answered, the mean difference is ` +
        `${paired.meanDifference.toFixed(1)} cp and its 95% interval is ` +
        `${fixed(paired.interval)}, which contains zero.`,
      paired,
    };
  }

  // Lower is better: a **Cost** is how much the Decider threw away. The sign of
  // the difference and not of the two means — those are over every answered
  // Position, and this is over the paired ones.
  const oneIsBetter = paired.meanDifference < 0;
  return {
    kind: "real",
    better: oneIsBetter ? one.label : other.label,
    worse: oneIsBetter ? other.label : one.label,
    byCp: Math.abs(paired.meanDifference),
    paired,
  };
}

/** An interval as both this file's verdicts and `compare.ts`'s lines write one.
 *  Exported so the two agree: an interval printed two ways reads as two
 *  different measurements. */
export function fixed(interval: Interval): string {
  return `${interval.low.toFixed(1)}–${interval.high.toFixed(1)}`;
}

/** Every answered Position's **Cost**, by its index in the **Suite** — the
 *  `costs` a `Side` carries.
 *
 * Here beside `metricsOf` and not in `compare.ts`, because what counts as
 * answered is this file's definition and two of them would drift.
 */
export function costsOf(rows: readonly Row[]): ReadonlyMap<number, number> {
  return new Map(rows.filter(isAnswered).map((row) => [row.index, row.cost]));
}

/** Why a pair of Assessments had nothing to compare.
 *
 * **Three cases and not two.** A single paired **Position** has a mean
 * difference and no interval — `intervalOf` wants two points to resample
 * between — so it reaches the same refusal as a pair with nothing in common,
 * and saying "none by both" there would be a lie about the data. The refusal is
 * right either way; the reason has to be the true one, because it is what gets
 * printed and read.
 */
function whyNothingPaired(paired: Paired): string {
  if (paired.positions === 1) {
    return (
      "exactly one position was answered by both, and a bootstrap interval wants at least two: " +
      `${paired.dropped} were answered by only one of them, so there is one difference and ` +
      "nothing to resample it against."
    );
  }

  if (paired.dropped === 0) {
    return "neither assessment answered a position, so there is no cost to compare.";
  }

  return (
    `no position was answered by both: ${paired.dropped} were answered by one of them ` +
    "and none by both, so there is no pair to take a difference over."
  );
}
