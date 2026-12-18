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

import { BLUNDER_CP, type Metrics } from "./stats.ts";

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
  /** The **Judge**: its engine build, depth and skill, all fixed in code. */
  judge: string;
  /** The fabricated **Clock** both sides were shown. */
  clock: string;
  /** The repo's git SHA, or a note saying it could not be read. */
  sha: string;
  /** Which `chess.js` generated the **Moves** the Decider chose from. */
  chessJs: string;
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
      ["judge", provenance.judge],
      ["fabricated clock", `${provenance.clock} both sides`],
      ["config block", `PART=${provenance.part}`],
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
      ["unusable rate", percent(metrics.unusableRate)],
      ["transient rate", percent(metrics.transientRate)],
      ["median latency", metrics.medianLatencyMs === null ? "—" : `${Math.round(metrics.medianLatencyMs)} ms`],
      ["top-1 match (secondary)", percent(metrics.top1)],
    ]),
    "",
    `Answered ${metrics.answered} of ${metrics.positions} Positions with an offered`,
    "**Move**. The Cost metrics are over those; the unusable and transient rates",
    "are over all of them, because an answer that was not a Move is a thing the",
    "Decider did and not a Position that went missing.",
    "",
    "**Top-1 match is secondary on purpose.** Many Positions have several",
    "near-equal best **Moves**, so a Decider can post a **Cost** of zero while",
    "matching nothing, and reading the match rate as the headline would call that",
    "Decider worse than it is.",
    "",
    "## Reading this against another Assessment",
    "",
    "**Cost is heavy-tailed** — a handful of blunders dominate the mean — so two",
    "Assessments of the *same* Decider differ. **A difference is not real when",
    "the two intervals overlap.** Two Assessments over different Suites are not",
    "comparable at all, whatever the numbers look like: check the hash above",
    "before comparing anything.",
    "",
    "The interval describes **sampling error across Positions** and not",
    "run-to-run wobble. Both Deciders are non-deterministic — `Skill Level` picks",
    "among near-best Moves and `llm.ts` sends no `temperature` — so the first",
    "thing to do with this harness is run `make assess` twice on an unchanged",
    "Decider and look at the two numbers. If that wobble swamps the interval, the",
    "answer is a larger Suite, not repeats of a small one.",
    "",
    "**The Clock above is fabricated and is a known distortion.** `llm.ts` puts",
    "both Clocks into the prompt verbatim and tells the model to answer quickly",
    "when its own is low, so a fixed Clock on a Position at move 40 is something",
    "the model can read and the **Engine** cannot see at all.",
    "",
  ].join("\n");
}

function table(rows: readonly (readonly [string, string])[]): string[] {
  return ["| | |", "| --- | --- |", ...rows.map(([key, value]) => `| ${key} | ${value} |`)];
}

function centipawns(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)} cp`;
}

function percent(share: number | null): string {
  return share === null ? "—" : `${(share * 100).toFixed(1)}%`;
}

function interval(metrics: Metrics): string {
  if (metrics.interval === null) return "—";
  return `${metrics.interval.low.toFixed(1)} – ${metrics.interval.high.toFixed(1)} cp`;
}
