/** `summary.md`: the provenance block, then the six metrics.
 *
 * Pure — it is handed everything and answers a string. Two readers, two files
 * (`rows.ts` is the other): you now, wanting six numbers, and a diff later,
 * wanting to see which **Positions** moved. This is the first one.
 *
 * The provenance block is not decoration. Two **Assessments** are comparable
 * only if you can prove they were the same experiment, and the **Suite**'s hash
 * is the load-bearing line in it: "never edited in place" is a rule, and the
 * hash is the thing that makes it true.
 */

import { BLUNDER_CP, type Metrics, type ShortlistFigures } from "./stats.ts";

/** Everything an Assessment was, as opposed to what it measured. */
export type Provenance = {
  /** The **Suite**'s name and `sha256:` of its file. */
  suite: string;
  suiteHash: string;
  /** How many Positions it held, and where they came from. */
  source: string;
  sampling: string;
  /** The **Decider**'s kind, as `<PART>_BOT_DECIDER` spells it. */
  decider: string;
  /** The model id, for an `llm`; `null` for an **Engine**, which has none. */
  model: string | null;
  /** `Skill Level`, for a `stockfish`; `null` for anything that has none. */
  skill: number | null;
  /** How many corrections the bench allowed after an **Unusable** **Reply**, and
   *  whether generation was constrained to the offered **Moves**. `null` for a
   *  **Decider** that asks no LLM and so has neither.
   *
   * **As load-bearing as the Suite hash.** Two Assessments at different settings
   * are not comparable on the Unusable family of metrics at all: zero
   * corrections and two corrections are two different questions put to the same
   * model, and a masked arm's **Illegal** rate is zero whatever the model knows
   * (ADR-0023). */
  corrections: number | null;
  masking: boolean | null;
  /** The **Judge**: its engine build, depth and skill, all fixed in code. */
  judge: string;
  /** The repo's git SHA, or a note saying it could not be read. */
  sha: string;
  /** Which `chess.js` generated the **Moves** the Decider chose from. */
  chessJs: string;
  /** How many **Shards** made it. `1` is one process over the whole **Suite**;
   *  more than one means the Assessment measures no latency, which is why the
   *  number is recorded rather than inferred from a missing median (ADR-0021). */
  shards: number;
  /** When the Assessment started, ISO-8601. */
  startedAt: string;
  /** Which config block `PART=` named. Not a **Part** in the glossary's sense:
   *  an Assessment logs nobody in. */
  part: string;
};

/** The whole file. */
export function summaryOf(provenance: Provenance, metrics: Metrics): string {
  return [
    `# Assessment: ${provenance.decider} over ${provenance.suite}`,
    "",
    "One pass of one **Decider** over one **Suite**. It measures how well a",
    "Decider *chose*, never how a **Game** ended: it contains no Games, no",
    "**Players** and no **Results**, and it says nothing about the **Bot** the",
    "Decider would be inside — not a **Move** the server refuses, not a displaced",
    "socket, not a **Clock** running out. `make bot-login` is still the only",
    "thing that says otherwise.",
    "",
    "## Provenance",
    "",
    ...table([
      ["suite", provenance.suite],
      ["suite hash", `\`${provenance.suiteHash}\``],
      ["positions", String(metrics.positions)],
      ["source", provenance.source],
      ["sampling", provenance.sampling],
      ["decider", provenance.decider],
      ["model", provenance.model ?? "—"],
      ["skill", provenance.skill === null ? "—" : String(provenance.skill)],
      ["corrections", provenance.corrections === null ? "—" : String(provenance.corrections)],
      [
        "legality masking",
        provenance.masking === null ? "—" : provenance.masking ? "on" : "off",
      ],
      ["judge", provenance.judge],
      ["config block", `PART=${provenance.part}`],
      ["shards", String(provenance.shards)],
      ["repo", `\`${provenance.sha}\``],
      ["chess.js", provenance.chessJs],
      ["started", provenance.startedAt],
    ]),
    "",
    "## Metrics",
    "",
    ...table([
      ["mean cost (`acpl`)", centipawns(metrics.acpl)],
      ["95% interval", interval(metrics)],
      ["median cost", centipawns(metrics.medianCost)],
      [`blunder rate (cost > ${BLUNDER_CP})`, percent(metrics.blunderRate)],
      ["malformed rate", percent(metrics.malformedRate)],
      ["illegal rate", percent(metrics.illegalRate)],
      ["unusable rate (the two together)", percent(metrics.unusableRate)],
      ["transient rate", percent(metrics.transientRate)],
      [
        "median latency",
        metrics.medianLatencyMs === null ? "—" : `${Math.round(metrics.medianLatencyMs)} ms`,
      ],
      ["top-1 match (secondary)", percent(metrics.top1)],
    ]),
    "",
    `Answered ${metrics.answered} of ${metrics.positions} Positions with an offered`,
    "**Move**. The Cost metrics are over those; the unusable and transient rates",
    "are over all of them, because an answer that was not a Move is a thing the",
    "Decider did and not a Position that went missing.",
    "",
    "**Malformed and Illegal are two different findings.** A **Malformed**",
    "**Reply** named no **Move** at all — not JSON, no object, no move field — and",
    "says the **Decider** did not answer the question it was asked, which is a fact",
    "about its output format and not about its chess. An **Illegal** Reply named a",
    "Move cleanly, in the notation it was asked for, and named one that was never",
    "offered: the Decider answered and got the chess wrong. Collapsed into one",
    "number the two cancel, and a Decider learning the format while learning no",
    "chess posts a figure that looks like progress (ADR-0023).",
    "",
    "**An Illegal rate has no engine equivalent.** A program that generates its",
    "own Moves generates only legal ones, so there is nothing to compare this",
    "column against outside Deciders that are asked rather than searched.",
    "",
    "A row from an **Assessment** made before the two were split carries the older",
    "collapsed word. It counts in the total and in neither half, because assigning",
    "it to one of them would be inventing a fact — so an older Assessment reads",
    "`0.0%` on both halves beside a non-zero total, and that is the file saying it",
    "does not know, not the Decider having been perfect.",
    "",
    ...(metrics.medianLatencyMs === null
      ? [
          "**Median latency is `—` on purpose.** This Assessment did not measure",
          "it: either it ran in more than one **Shard**, whose processes competed",
          "for the same cores, or its **Decider** was the **Oracle**, whose ask is",
          "several **Judge** searches and never a chooser thinking. Every row still",
          "carries its own `latencyMs` — it is what that ask took — but a median",
          "over them would describe the contention (ADR-0021). For a latency",
          "number, run one Shard.",
          "",
        ]
      : []),
    "**Top-1 match is secondary on purpose.** Many Positions have several",
    "near-equal best **Moves**, so a Decider can post a **Cost** of zero while",
    "matching nothing, and reading the match rate as the headline would call that",
    "Decider worse than it is.",
    "",
    ...shortlistSection(metrics.shortlists, provenance.decider),
    "## Reading this against another Assessment",
    "",
    "**Cost is heavy-tailed** — a handful of blunders dominate the mean — so two",
    "Assessments of the *same* Decider differ. **Do not compare the two means by",
    "eye, and do not compare the two intervals either**: run",
    "`make assess-compare`, which pairs the two Assessments *by Position* and",
    "calls a difference real only when the 95% interval of the per-Position",
    "difference excludes zero. Two Assessments over different Suites are not",
    "comparable at all, whatever the numbers look like: check the hash above",
    "before comparing anything.",
    "",
    "**The interval below is not that test.** It describes this one",
    "Assessment's own sampling error, and two of them can overlap by a hundred",
    "centipawns while every Position moved the same way — which is exactly what",
    "a small, real improvement to a Decider looks like.",
    "",
    "The interval describes **sampling error across Positions** and not",
    "run-to-run wobble. Both Deciders are non-deterministic — `Skill Level` picks",
    "among near-best Moves and `llm.ts` sends no `temperature` — so the first",
    "thing to do with this harness is run `make assess` twice on an unchanged",
    "Decider and look at the two numbers. If that wobble swamps the interval, the",
    "answer is a larger Suite, not repeats of a small one.",
    "",
  ].join("\n");
}

/** The section an Assessment of a **Shortlist**-backed **Decider** adds, and
 *  nothing at all for one without.
 *
 * **What it says depends on whether anything chose.** A `search` Assessment has
 * Shortlists and no chooser — it plays the head by construction — so it gets the
 * two counts and a sentence saying how much room a chooser would have had.
 * Writing "the LLM was asked about 167 positions" under a Decider that has no
 * LLM is the kind of wrong that a reader believes.
 *
 * For `guided` it ends in a sentence and not a table, because the last two
 * numbers only mean anything as a pair: `acpl` over the Positions where the LLM
 * overrode the head, beside what the head would have Cost on those same
 * Positions. **That is the verdict on the LLM and nothing else in this harness
 * can produce it**, so it is stated plainly — including when it says the LLM
 * makes the Decider worse.
 */
function shortlistSection(figures: ShortlistFigures | null, decider: string): string[] {
  if (figures === null) return [];

  // The Decider's kind and not the numbers, because the two cases are
  // indistinguishable from the rows: a `guided` run whose LLM agreed with the
  // head every time reports exactly what a `search` run reports.
  if (!CHOOSES_FROM_A_SHORTLIST.includes(decider)) {
    return [
      "## The Shortlist",
      "",
      ...table([
        ["positions with a shortlist", String(figures.positions)],
        ["positions with more than one move in it", String(figures.undecided)],
      ]),
      "",
      `This Decider plays the head of the Shortlist by construction, so there is`,
      "nothing here to ratify, disagree with or cost against the head — those",
      "figures belong to a `guided` Assessment. What the two counts say is how much",
      `room a chooser would have had: on ${figures.undecided} of ${figures.positions} positions the`,
      "**Search** could not separate more than one **Move**, and on the rest there",
      "was nothing to choose between.",
      "",
    ];
  }

  return [
    "## The Shortlist",
    "",
    ...table([
      ["positions with a shortlist", String(figures.positions)],
      ["positions the LLM was asked about", String(figures.undecided)],
      ["ratification rate", percent(figures.ratificationRate)],
      ["disagreement rate", percent(figures.disagreementRate)],
      ["positions it overrode the head on", String(figures.overrode)],
      ["`acpl` over those positions", centipawns(figures.overrodeAcpl)],
      ["`acpl` the head would have scored there", centipawns(figures.headAcpl)],
    ]),
    "",
    verdict(figures),
    "",
    "**A ratification is the LLM not answering**, after the corrections in",
    "`llm.ts` are spent: the head is played, the Move counts, and the rate is",
    "reported rather than hidden. An Assessment in which the LLM failed to answer",
    "half the time reads as the failure it is. The two rates are over the",
    "positions the LLM was **asked** about, which are the ones whose Shortlist",
    "held more than one **Move** — a position with one sound Move is played",
    "unasked and is not a position the LLM answered.",
    "",
  ];
}

/** The **Deciders** that put a chooser in front of a **Shortlist**. One name,
 *  because there is one such Decider; a list rather than an `=== "guided"` so
 *  that a second one is an entry here and not a condition to find. */
const CHOOSES_FROM_A_SHORTLIST = ["guided"];

/** The one sentence the feature was built to produce. */
function verdict(figures: ShortlistFigures): string {
  if (figures.overrode === 0) {
    return (
      "The LLM never overrode the head: it did not disagree once across the " +
      `${figures.undecided} positions it was asked about, so this Assessment says nothing ` +
      "about the LLM's chess and everything about its agreement."
    );
  }

  const mine = figures.overrodeAcpl;
  const head = figures.headAcpl;
  if (mine === null || head === null) {
    return (
      `The LLM overrode the head on ${figures.overrode} of ${figures.positions} positions, ` +
      "and what those cost could not be computed."
    );
  }

  const difference = mine - head;
  const reading =
    difference > 0
      ? `${difference.toFixed(1)} cp worse than the head on the positions it disagreed about`
      : difference < 0
        ? `${(-difference).toFixed(1)} cp better than the head on the positions it disagreed about`
        : "exactly as good as the head on the positions it disagreed about";

  return (
    `The LLM overrode the Search on ${figures.overrode} of ${figures.positions} positions, ` +
    `costing ${mine.toFixed(1)} acpl against the head's ${head.toFixed(1)} on the same ` +
    `positions — ${reading}.`
  );
}

function table(rows: readonly (readonly [string, string])[]): string[] {
  return ["| | |", "| --- | --- |", ...rows.map(([key, value]) => `| ${key} | ${value} |`)];
}

function centipawns(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)} cp`;
}

/** A share as a percentage, or a dash for one over nothing. Exported because
 *  `compare.ts` logs the same rates and two copies of this would be two
 *  roundings the day somebody changed one of them. */
export function percent(share: number | null): string {
  return share === null ? "—" : `${(share * 100).toFixed(1)}%`;
}

function interval(metrics: Metrics): string {
  if (metrics.interval === null) return "—";
  return `${metrics.interval.low.toFixed(1)} – ${metrics.interval.high.toFixed(1)} cp`;
}
