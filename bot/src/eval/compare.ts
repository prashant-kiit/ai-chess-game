/** `make assess-compare`: two **Assessments** in, one verdict out.
 *
 * It exists because the alternative is a person eyeballing two means. **Cost**
 * is heavy-tailed, so two Assessments of the *same* unchanged **Decider**
 * differ — often by more than the change somebody is trying to see — and the
 * interval in each `summary.md` is only useful if something actually applies it.
 *
 * **It declines rather than caveats**
 * (`.scratch/eval-harness/spec.md#when-a-difference-is-real`). Two Assessments
 * over different **Suites** get a refusal and no numbers at all; a difference
 * the numbers do not establish gets "not a real difference" and not a hedged
 * one. A caveat printed under a number is read as a number.
 *
 * **What establishes one is the *paired* difference** — the two Assessments
 * lined up Position by Position, and the 95% interval of that difference
 * excluding zero (`stats.ts`, and
 * `.scratch/stronger-search/spec.md#the-ruler-is-fixed-before-the-engine-is-touched`).
 * It was once whether the two Assessments' own intervals were disjoint, which
 * threw the pairing away and could resolve nothing under about 40 cp. Both are
 * still printed, because a reader has to be able to see a real 2 cp difference
 * sitting under two intervals a hundred cp wide that overlap.
 *
 * The rule itself is in `stats.ts`, beside the interval it is about and under
 * test. This file is the part that reads two directories.
 */

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { log, messageOf } from "../log.ts";
import { readRows } from "./rows.ts";
import {
  type Comparison,
  type ShortlistFigures,
  type Side,
  comparisonOf,
  costsOf,
  fixed,
  metricsOf,
} from "./stats.ts";
import { percent } from "./summary.ts";

/** The **Deciders** that put a chooser in front of a **Shortlist**, as
 *  `summary.ts` has it. Here too rather than imported, because this file reads a
 *  `decider` row out of a `summary.md` that any version of this harness may have
 *  written.
 *
 * **Above `main()` on purpose.** This file runs `main()` while the module is
 * still evaluating, so a `const` declared further down is in the temporal dead
 * zone by the time the first Assessment is logged — which is a crash on the one
 * path no test covers, because `compare.ts` is a script and not a module with a
 * seam.
 */
const CHOOSES_FROM_A_SHORTLIST = ["guided"];

try {
  main();
  process.exit(0);
} catch (error) {
  log(messageOf(error).split("\n")[0] ?? "failed");
  process.exit(1);
}

function main(): void {
  const [one, other] = directories();
  const mine = sideOf(one);
  const theirs = sideOf(other);
  const comparison = comparisonOf(mine.side, theirs.side);

  // Before the verdict, because they are about what each Assessment *was* and
  // the verdict is about the pair. An Assessment whose LLM ratified half its
  // Moves has an `acpl` that is mostly the Search's, and a reader comparing it
  // against anything has to know that first.
  //
  // **Except on different Suites, which get no numbers at all**, the Shortlist
  // figures included: a refusal with a table above it is read as a comparison
  // with a caveat, which is the one thing this tool does not do.
  if (comparison.kind !== "different suites") {
    for (const side of [mine, theirs]) logFigures(side);
  }

  // **Both numbers, always.** The verdict is the paired difference; each side's
  // own interval is printed beside it so that a reader can see *why* a 2 cp
  // difference can be real while two intervals a hundred cp wide overlap. A
  // verdict without them reads as a weaker rule rather than a sharper one.
  if (comparison.kind !== "different suites") logIntervals(mine.side, theirs.side, comparison);

  log(`${comparison.kind}`);
  if (comparison.kind === "real") {
    log(
      `${comparison.better} is better than ${comparison.worse} by ` +
        `${comparison.byCp.toFixed(1)} cp per position, over the ` +
        `${comparison.paired.positions} positions both answered.`,
    );
    return;
  }

  log(comparison.why);
  // Non-zero, because this is a question that was asked and not answered. The
  // two kinds are different mistakes — a Suite mix-up and an Assessment with
  // nothing in it — but both mean the operator has to go and do something.
  if (comparison.kind !== "not a real difference") process.exit(1);
}

/** The two unpaired intervals, and the paired one the verdict is actually
 *  about.
 *
 * The first two are what this tool used to decide on and now only reports: an
 * interval around one Assessment's mean describes sampling error across
 * **Positions**, and two of them overlapping says nothing about whether the
 * same Positions moved.
 */
function logIntervals(one: Side, other: Side, comparison: Comparison): void {
  for (const side of [one, other]) {
    log(
      `${side.label}: ${side.acpl === null ? "—" : `${side.acpl.toFixed(1)} cp`} mean cost` +
        (side.interval === null ? "" : `, 95% interval ${fixed(side.interval)}`),
    );
  }

  const paired = "paired" in comparison ? comparison.paired : null;
  if (paired === null || paired.meanDifference === null || paired.interval === null) return;

  log(
    `paired over ${paired.positions} positions` +
      (paired.dropped === 0 ? "" : ` (${paired.dropped} dropped, answered by one side only)`) +
      `: ${one.label} minus ${other.label} is ${paired.meanDifference.toFixed(1)} cp per ` +
      `position, 95% interval ${fixed(paired.interval)}`,
  );
}

/** What each side did at its **Shortlist**, if it had one.
 *
 * `compare.ts` does for these columns what it does for every other number in a
 * row: reads them back out of `rows.jsonl` and says what they were. It does not
 * put an interval around them — the rule this tool enforces is about `acpl`, and
 * a ratification rate with a made-up interval would be a second verdict nobody
 * tested.
 */
function logFigures({ side, shortlists: figures, decider }: Assessment): void {
  if (figures === null) return;

  // A Decider with no chooser in front of its Shortlist has no rates worth
  // printing — it played the head on every one of them — so it gets the count
  // and nothing it did not do. `summary.ts` draws the same line for the same
  // reason: the rows of the two cases are identical, and only the kind says
  // whether anything was asked.
  if (!CHOOSES_FROM_A_SHORTLIST.includes(decider)) {
    log(
      `${side.label}: ${decider} played the head of all ${figures.positions} shortlists, ` +
        `${figures.undecided} of which held more than one move.`,
    );
    return;
  }

  log(
    `${side.label}: the LLM was asked about ${figures.undecided} of ${figures.positions} ` +
      `shortlisted positions, ratified ${percent(figures.ratificationRate)}, overrode the head ` +
      `on ${figures.overrode}` +
      (figures.overrodeAcpl === null || figures.headAcpl === null
        ? ""
        : ` at ${figures.overrodeAcpl.toFixed(1)} cp against the head's ${figures.headAcpl.toFixed(1)}`),
  );
}


/** One Assessment, as this file reads it: the two numbers the verdict is about,
 *  and what its Shortlist did. */
type Assessment = { side: Side; shortlists: ShortlistFigures | null; decider: string };

/** One Assessment reduced to what comparing needs.
 *
 * The numbers come from `rows.jsonl`, recomputed rather than scraped out of the
 * `summary.md` that was written beside it: the rows are the measurement, and
 * the summary is a rendering of them. The Suite's identity has to come from the
 * summary, because that is the only one of the two files that records it.
 */
function sideOf(dir: string): Assessment {
  const rows = readRows(readFileSync(join(dir, "rows.jsonl"), "utf8"));
  const metrics = metricsOf(rows);
  const summary = readFileSync(join(dir, "summary.md"), "utf8");

  return {
    side: {
      label: basename(dir),
      suite: provenance(summary, "suite", dir),
      suiteHash: provenance(summary, "suite hash", dir),
      acpl: metrics.acpl,
      interval: metrics.interval,
      costs: costsOf(rows),
    },
    shortlists: metrics.shortlists,
    // Out of the summary and not out of the rows: which Decider ran is
    // provenance, and provenance lives in the summary.
    decider: provenance(summary, "decider", dir),
  };
}

/** One row out of a `summary.md` provenance table.
 *
 * Parsing our own output, which is the price of "two files per Assessment": the
 * **Suite**'s name and hash are provenance and provenance lives in the summary.
 * A third file holding them would be a third place for them to be wrong.
 */
function provenance(summary: string, key: string, dir: string): string {
  const found = new RegExp(`^\\|\\s*${key}\\s*\\|\\s*(.+?)\\s*\\|\\s*$`, "m").exec(summary);
  const value = found?.[1]?.replaceAll("`", "");
  if (value === undefined || value === "") {
    throw new Error(`${join(dir, "summary.md")} has no "${key}" row — is it an assessment?`);
  }
  return value;
}

/** The two directories to compare.
 *
 * Exactly two, and named rather than guessed at: "the last two" would compare
 * two Assessments of the same Decider as readily as the two somebody meant, and
 * silently.
 */
function directories(): [string, string] {
  const [one, other, ...rest] = process.argv.slice(2);
  if (one === undefined || other === undefined || rest.length > 0) {
    throw new Error(
      "usage: npm run compare -- <assessment dir> <assessment dir> — exactly two, under bot/eval/results/",
    );
  }
  return [one, other];
}
