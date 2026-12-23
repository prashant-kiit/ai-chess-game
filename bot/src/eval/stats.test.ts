/** The metrics and the bootstrap interval, over rows written by hand.
 *
 * The interval is tested as *reproducible and sane*, not against a number
 * copied out of a previous run: the PRNG is seeded, so one sample gives one
 * interval, and the interval must bracket the mean it is an interval for
 * (`.scratch/eval-harness/spec.md#testing`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Failure, Row } from "./rows.ts";
import { type Side, comparisonOf, intervalOf, metricsOf, overlap } from "./stats.ts";

/** A Position the Decider answered. */
function answered(index: number, cost: number, latencyMs = 100, chosen = "e2e4"): Row {
  return {
    index,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    own: "white",
    chosen,
    best: "e2e4",
    cost,
    latencyMs,
    failure: null,
    reason: null,
  };
}

/** One it did not. */
function failed(index: number, failure: Failure): Row {
  return { ...answered(index, 0), chosen: null, cost: null, failure, reason: "because" };
}

test("the bootstrap over a fixed input is the same interval every time", () => {
  const sample = [0, 0, 5, 12, 20, 35, 60, 120, 400, 1000];

  const once = intervalOf(sample);
  const twice = intervalOf(sample);

  assert.deepEqual(once, twice);
});

test("the interval brackets the mean it is an interval for", () => {
  const sample = [0, 0, 5, 12, 20, 35, 60, 120, 400, 1000];
  const mean = sample.reduce((total, value) => total + value, 0) / sample.length;

  const interval = intervalOf(sample);

  assert.ok(interval !== null);
  assert.ok(interval.low < mean, `${interval.low} should be below ${mean}`);
  assert.ok(interval.high > mean, `${interval.high} should be above ${mean}`);
});

test("a sample with no spread has an interval with no width", () => {
  assert.deepEqual(intervalOf([40, 40, 40, 40]), { low: 40, high: 40 });
});

test("a sample too small to resample has no interval", () => {
  assert.equal(intervalOf([]), null);
  assert.equal(intervalOf([40]), null);
});

test("a wider sample gives a narrower interval, which is the point of having one", () => {
  const few = intervalOf([0, 10, 20, 30, 1000]);
  const many = intervalOf(Array.from({ length: 200 }, (_, at) => [0, 10, 20, 30, 1000][at % 5] ?? 0));

  assert.ok(few !== null && many !== null);
  assert.ok(many.high - many.low < few.high - few.low);
});


test("cost metrics are over answered positions, failure rates over all of them", () => {
  const metrics = metricsOf([
    answered(0, 0),
    answered(1, 100),
    answered(2, 400),
    failed(3, "illegal"),
    failed(4, "transient"),
  ]);

  assert.equal(metrics.positions, 5);
  assert.equal(metrics.answered, 3);
  // Mean over the three with a Cost, and not over five with two zeros invented.
  assert.equal(metrics.acpl, 500 / 3);
  assert.equal(metrics.medianCost, 100);
  // One of three above 300.
  assert.equal(metrics.blunderRate, 1 / 3);
  // One of five, because an unusable answer is a thing the Decider did.
  assert.equal(metrics.unusableRate, 1 / 5);
  assert.equal(metrics.transientRate, 1 / 5);
});

test("malformed and illegal are counted apart, and together in the total", () => {
  const metrics = metricsOf([
    answered(0, 0),
    failed(1, "malformed"),
    failed(2, "illegal"),
    failed(3, "illegal"),
  ]);

  // The whole point of the split: a Decider that did not answer the question
  // and a Decider that answered it and got the chess wrong are two findings,
  // and one number cannot carry both (ADR-0023).
  assert.equal(metrics.malformedRate, 1 / 4);
  assert.equal(metrics.illegalRate, 2 / 4);
  assert.equal(metrics.unusableRate, 3 / 4);
});

test("a legacy unusable row counts in the total and in neither half", () => {
  // Written by an Assessment made before the split. Assigning it to one of the
  // two halves would be inventing a fact about a run nobody can go back to.
  const metrics = metricsOf([answered(0, 0), failed(1, "unusable")]);

  assert.equal(metrics.malformedRate, 0);
  assert.equal(metrics.illegalRate, 0);
  assert.equal(metrics.unusableRate, 1 / 2);
});

test("top-1 match counts the judge's best move, over answered positions", () => {
  const metrics = metricsOf([
    answered(0, 0, 100, "e2e4"),
    answered(1, 30, 100, "d2d4"),
    failed(2, "transient"),
  ]);

  assert.equal(metrics.top1, 1 / 2);
});

test("median latency is over asks that produced a move", () => {
  // A transient is usually a timeout, so its latency is the timeout setting
  // read back rather than anything about the model.
  const metrics = metricsOf([
    answered(0, 0, 100),
    answered(1, 0, 300),
    { ...failed(2, "transient"), latencyMs: 20_000 },
  ]);

  assert.equal(metrics.medianLatencyMs, 200);
});

test("an assessment where nothing was answered has no cost metrics, not zero ones", () => {
  const metrics = metricsOf([failed(0, "transient"), failed(1, "unusable")]);

  assert.equal(metrics.acpl, null);
  assert.equal(metrics.medianCost, null);
  assert.equal(metrics.interval, null);
  assert.equal(metrics.blunderRate, null);
  assert.equal(metrics.top1, null);
  assert.equal(metrics.transientRate, 0.5);
});

/** One side of a comparison, with everything but the part under test held
 *  fixed. Two Assessments of one Suite unless a test says otherwise, and the
 *  Positions are numbered from zero in the order given.
 *
 * The Costs are the measurement and the mean is derived from them, which is the
 * change this rule is: a `Side` cannot be built out of a mean any more, because
 * a mean is not something two Assessments can be paired on. */
function side(label: string, ...values: readonly number[]): Side {
  return sideAt(label, new Map(values.map((cost, index) => [index, cost])));
}

/** The same, for a `Side` whose Positions are not numbered from zero — a run
 *  that answered some of the Suite and not the rest. */
function sideAt(label: string, costs: ReadonlyMap<number, number>): Side {
  const values = [...costs.values()];
  return {
    label,
    suite: "main",
    suiteHash: "sha256:abc",
    acpl: values.reduce((total, value) => total + value, 0) / values.length,
    interval: intervalOf(values),
    costs,
  };
}

test("a difference that does not hold up position by position is not real", () => {
  // 40 cp apart on the means, and the tool still refuses: `b` is worse on two
  // positions, better on two, and the per-position differences are all over the
  // place. A mean difference that one position could flip is not a difference.
  const verdict = comparisonOf(side("a", 0, 10, 300, 90), side("b", 200, 0, 20, 340));

  assert.equal(verdict.kind, "not a real difference");
});

test("a difference whose interval touches zero is not real", () => {
  // Every position identical but one, where `b` cost 40 more. The bootstrap
  // resamples a sample whose other differences are zero, so the interval runs
  // from zero upward and touches it.
  const verdict = comparisonOf(side("a", 10, 20, 30, 40), side("b", 10, 20, 30, 80));

  assert.equal(verdict.kind, "not a real difference");
});

test("a difference in one direction on every position is real, and lower cost is better", () => {
  const verdict = comparisonOf(side("a", 10, 20, 30, 40), side("b", 60, 70, 80, 90));

  assert.equal(verdict.kind, "real");
  assert.equal(verdict.kind === "real" && verdict.better, "a");
  assert.equal(verdict.kind === "real" && verdict.worse, "b");
  assert.equal(verdict.kind === "real" && verdict.byCp, 50);
});

test("two suites are not compared at all — the tool declines", () => {
  const one = side("a", 10, 20, 30, 40);
  const other = { ...side("b", 300, 400, 500, 600), suite: "other" };

  const verdict = comparisonOf(one, other);

  // Not "real", even though every position moved the same way: two suites are
  // two sets of positions, so position 3 of one is not position 3 of the other
  // and the pair is a fiction.
  assert.equal(verdict.kind, "different suites");
});

test("one suite edited in place is caught by the hash, not the name", () => {
  const one = side("a", 10, 20, 30, 40);
  const other = { ...side("b", 300, 400, 500, 600), suiteHash: "sha256:def" };

  assert.equal(comparisonOf(one, other).kind, "different suites");
});

test("an assessment that answered nothing is declined, not read as zero cost", () => {
  const empty: Side = {
    label: "b",
    suite: "main",
    suiteHash: "sha256:abc",
    acpl: null,
    interval: null,
    costs: new Map(),
  };

  assert.equal(comparisonOf(side("a", 10, 20, 30, 40), empty).kind, "nothing to compare");
});

test("only the positions both answered are paired, and the rest are counted", () => {
  const a = side("a", 10, 20, 30, 40);
  // Answered positions 0 and 1 only — 2 and 3 went missing under `b`.
  const b = side("b", 60, 70);

  const verdict = comparisonOf(a, b);

  assert.equal(verdict.kind, "real");
  assert.equal(verdict.kind === "real" && verdict.paired.positions, 2);
  assert.equal(verdict.kind === "real" && verdict.paired.dropped, 2);
  // 50 on both paired positions — and *not* the 25 cp the two `acpl`s differ
  // by, which is over different sets of positions.
  assert.equal(verdict.kind === "real" && verdict.byCp, 50);
});

test("two assessments with no position in common are declined, not called equal", () => {
  const a = side("a", 10, 20);
  const b = sideAt("b", new Map([[7, 10], [8, 20]]));

  assert.equal(comparisonOf(a, b).kind, "nothing to compare");
});

/** The refusal is right and the *reason* has to be right too. One paired
 *  Position has a mean difference and no interval, so it lands on the same
 *  refusal as a pair with nothing in common — and the old message said "none by
 *  both", which is false when one pair exists. A printed reason that lies about
 *  the data is worse than no reason: it is what somebody reads instead of
 *  looking. */
test("exactly one paired position is declined, and says so rather than claiming none paired", () => {
  const a = side("a", 10, 20, 30);
  // Only position 0 overlaps.
  const b = sideAt("b", new Map([[0, 60], [7, 70], [8, 80]]));

  const verdict = comparisonOf(a, b);

  assert.equal(verdict.kind, "nothing to compare");
  assert.match(verdict.why, /exactly one position was answered by both/);
  assert.doesNotMatch(verdict.why, /none by both/);
});

/** Neither side answered anything, which is a different sentence from "they
 *  answered different positions". */
test("two assessments that answered nothing at all say that, and not that they disagreed", () => {
  const nothing = (label: string): Side => ({
    label,
    suite: "main",
    suiteHash: "sha256:abc",
    acpl: null,
    interval: null,
    costs: new Map(),
  });

  const verdict = comparisonOf(nothing("a"), nothing("b"));

  assert.equal(verdict.kind, "nothing to compare");
  assert.match(verdict.why, /neither assessment answered a position/);
});

/** The four figures an Assessment of a Shortlist-backed Decider adds.
 *
 * The last of them is the verdict on the LLM and nothing else in the harness can
 * produce it, so it is tested against worked numbers rather than against a
 * previous run: the rows below say the LLM overrode the head on two Positions,
 * costing 100 and 40 against the head's 20 and 10 on the same two.
 */

/** A Position with a Shortlist behind it. `chose` is the index into it, and
 *  `headCost` is what the head would have Cost — recorded only where the two
 *  differ, because where they agree it is the same number as `cost`. */
function shortlisted(
  index: number,
  cost: number,
  chose: number,
  ratified: boolean,
  of = 3,
  headCost: number | null = null,
): Row {
  return {
    ...answered(index, cost),
    shortlist: Array.from({ length: of }, (_, at) => ({
      uci: `e2e${at + 1}`,
      score: { cp: -at },
    })),
    chose,
    ratified,
    ...(headCost === null ? {} : { headCost }),
  };
}

test("an Assessment with no Shortlists reports nothing about them", () => {
  // The `llm` and `stockfish` Deciders have none, and their summaries must not
  // grow a section of dashes.
  assert.equal(metricsOf([answered(0, 10), answered(1, 20)]).shortlists, null);
});

test("the ratification rate is over the Positions the LLM was actually asked", () => {
  const rows = [
    // Two candidates: asked, and answered.
    shortlisted(0, 10, 1, false, 2, 20),
    // Asked, and would not name one of them.
    shortlisted(1, 30, 0, true, 2),
    // One candidate: nothing to choose between, so never asked. It is not a
    // Position the LLM failed to answer, and counting it as one would read as a
    // Decider that is working when it is not.
    shortlisted(2, 0, 0, false, 1),
  ];

  const shortlists = metricsOf(rows).shortlists;
  assert.ok(shortlists !== null);
  assert.equal(shortlists.positions, 3);
  assert.equal(shortlists.undecided, 2);
  assert.equal(shortlists.ratificationRate, 0.5);
});

test("choosing the head is not a disagreement, and a ratification never is", () => {
  const rows = [
    shortlisted(0, 10, 0, false),
    shortlisted(1, 10, 1, false, 3, 10),
    shortlisted(2, 10, 0, true),
    shortlisted(3, 10, 2, false, 3, 10),
  ];

  const shortlists = metricsOf(rows).shortlists;
  assert.ok(shortlists !== null);
  // Two of the four asked: the two with a non-zero index.
  assert.equal(shortlists.disagreementRate, 0.5);
});

/** The line the feature was built to print. */
test("the overrides are costed against what the head would have cost", () => {
  const rows = [
    shortlisted(0, 100, 1, false, 3, 20),
    shortlisted(1, 40, 2, false, 3, 10),
    // Agreed with the head, so it is in neither number.
    shortlisted(2, 5, 0, false),
  ];

  const shortlists = metricsOf(rows).shortlists;
  assert.ok(shortlists !== null);
  assert.equal(shortlists.overrode, 2);
  assert.equal(shortlists.overrodeAcpl, 70);
  assert.equal(shortlists.headAcpl, 15);
});

test("a Position the Decider failed is in no Shortlist rate", () => {
  // A `Transient` has no Move and no index, so it is not an override, not a
  // ratification, and not a Position the LLM was asked about and answered.
  const rows = [shortlisted(0, 10, 1, false, 3, 10), failed(1, "transient")];

  const shortlists = metricsOf(rows).shortlists;
  assert.ok(shortlists !== null);
  assert.equal(shortlists.positions, 1);
  assert.equal(shortlists.overrode, 1);
});

test("a Decider with no chooser still reports how undecided the Search was", () => {
  // A `search` Assessment: it played the head of every Shortlist, so the rates
  // are all zero and the two counts are the whole of what it has to say.
  const rows = [shortlisted(0, 10, 0, false, 5), shortlisted(1, 0, 0, false, 1)];

  const shortlists = metricsOf(rows).shortlists;
  assert.ok(shortlists !== null);
  assert.equal(shortlists.positions, 2);
  assert.equal(shortlists.undecided, 1);
  assert.equal(shortlists.overrode, 0);
});

/** The paired comparison.
 *
 * Both Assessments ran the same **Suite**, so a Position's Cost under one
 * Decider and under the other are two measurements of *the same Position* and
 * the difference between them is the measurement. Testing them as two
 * independent samples throws that away, which is what the interval-overlap rule
 * did (`.scratch/stronger-search/spec.md#the-ruler-is-fixed-before-the-engine-is-touched`).
 */


/** A heavy-tailed Suite: a few blunders dominating a lot of near-zero
 *  Positions, which is the shape `acpl` actually has. */
const HEAVY = [0, 0, 0, 2, 5, 5, 8, 12, 15, 20, 25, 30, 40, 60, 90, 140, 200, 350, 700, 1000];

test("a small difference on every position is real, though the intervals overlap", () => {
  // The same 20 positions, each costing 3 cp more under `b` than under `a`.
  // Unpaired, this is invisible: both means sit near 135 cp with intervals
  // hundreds of cp wide. Paired, every single position moved the same way.
  const a = side("a", ...HEAVY);
  const b = side("b", ...HEAVY.map((cost) => cost + 3));

  assert.ok(overlap(a.interval!, b.interval!), "the intervals should overlap, or this proves nothing");

  const verdict = comparisonOf(a, b);

  assert.equal(verdict.kind, "real");
  assert.equal(verdict.kind === "real" && verdict.better, "a");
  assert.equal(verdict.kind === "real" && Number(verdict.byCp.toFixed(1)), 3);
});

