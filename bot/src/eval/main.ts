/** `make assess`: load the **Suite**, start the **Judge**, run the bench, write
 *  the two files.
 *
 * It needs no `docker compose up`, no seeded **Users** and no **Gateway** unless
 * the **Decider** under assessment is the `llm` one — because it never touches
 * the server (`.scratch/eval-harness/spec.md#it-is-a-bench-not-a-bot`).
 *
 * One line and a non-zero exit for everything that stops it, as `src/main.ts`
 * does: a missing Suite, a Suite entry that is not a choice, a Judge that died.
 * A Node stack trace is not a sentence an operator can act on.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type DeciderConfig, readDeciderFor } from "../config.ts";
import { deciderFrom } from "../decider/index.ts";
import { log, messageOf, setPart } from "../log.ts";
import { assess } from "./assess.ts";
import { JUDGE, startJudge } from "./judge.ts";
import { metricsOf } from "./stats.ts";
import { type Provenance, summaryOf } from "./summary.ts";
import { type Loaded, loadSuite } from "./suite.ts";

/** `bot/`, two levels up from `bot/src/eval/`. */
const BOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Where the **Suites** and the **Assessments** live. Tracked, and both go with
 *  `rm -rf bot/`: the numbers describe a Decider that the delete takes with it,
 *  so numbers outliving it would describe nothing. */
const SUITES = join(BOT, "eval", "suites");
const RESULTS = join(BOT, "eval", "results");

try {
  await main();
  // Explicit, because a **Decider** owns no teardown. `stockfishDecider` keeps a
  // child process for the whole Assessment and nothing in the `Decider` contract
  // says how to stop one — a `Bot` closes the browser and goes. Without this the
  // bench writes both files and then sits there holding an idle engine.
  process.exit(0);
} catch (error) {
  log(messageOf(error).split("\n")[0] ?? "failed");
  process.exit(1);
}

async function main(): Promise<void> {
  // `PART=` names a config block and nothing more — an Assessment has no Part
  // in the glossary's sense, because it logs nobody in.
  const part = process.env.BOT_PART ?? "candidate";
  // An argument and not a key. "No new config" is the whole stance on `EVAL_*`
  // (`config.ts` — `readDeciderFor`), and which Suite to run is a thing you type
  // once, not a thing a `.env` remembers for you.
  const name = process.argv[2] ?? "main";

  setPart(`assess:${part}`);

  const config = readDeciderFor(part);
  // **An Assessment**, which is what the `search` Decider replays no history
  // for: its **Positions** are unrelated to each other. The budget is the same
  // one a **Game** spends (ADR-0019), so this no longer chooses it.
  const decider = deciderFrom(config, "assessment");
  const suite = loadSuite(join(SUITES, `${name}.json`), name);
  log(`suite ${name} (${suite.positions.length} positions), decider ${decider.name}`);

  if (
    suite.suite.judge.engine !== JUDGE.engine ||
    suite.suite.judge.depth !== JUDGE.depth ||
    suite.suite.judge.skill !== JUDGE.skill
  ) {
    // The cached verdicts are only valid for the Judge that produced them, and
    // grading against another Judge's numbers is the quiet reinterpretation the
    // hash exists to prevent.
    throw new Error(
      `suite ${name} was built by ${suite.suite.judge.engine} at depth ` +
        `${suite.suite.judge.depth} skill ${suite.suite.judge.skill}, and this judge is ` +
        `${JUDGE.engine} at depth ${JUDGE.depth} skill ${JUDGE.skill} — build a new suite ` +
        "under a new name",
    );
  }

  const startedAt = new Date();
  const dir = join(RESULTS, `${stamp(startedAt)}-${config.kind}`);
  mkdirSync(dir, { recursive: true });
  const rowsPath = join(dir, "rows.jsonl");

  const judge = await startJudge();
  let rows;
  try {
    rows = await assess(suite, decider, judge, rowsPath);
  } finally {
    // Whatever happened, the process goes. The rows already written stay on
    // disk, so a stopped Assessment loses nothing.
    judge.stop();
  }

  const metrics = metricsOf(rows);
  writeFileSync(
    join(dir, "summary.md"),
    summaryOf(provenanceOf(suite, config, part, startedAt), metrics),
    "utf8",
  );

  log(`wrote ${dir}`);
  log(
    `acpl ${metrics.acpl?.toFixed(1) ?? "—"}` +
      (metrics.interval === null
        ? ""
        : ` (95% ${metrics.interval.low.toFixed(1)}–${metrics.interval.high.toFixed(1)})`),
  );
}

/** Everything the Assessment was, as opposed to what it measured. */
function provenanceOf(
  suite: Loaded,
  config: DeciderConfig,
  part: string,
  startedAt: Date,
): Provenance {
  return {
    suite: suite.suite.name,
    suiteHash: suite.hash,
    source: suite.suite.source,
    sampling: suite.suite.sampling,
    decider: config.kind,
    // **Every Decider with a model, and not just `llm`.** A `guided`
    // Assessment whose provenance says `—` is a number nobody can attribute:
    // its `acpl` is as much a property of the model that chose as of the
    // Search that shortlisted, and the two `guided` runs of 2026-12-19 differ
    // by 17.6 cp with nothing in either file saying what answered.
    model: config.kind === "llm" || config.kind === "guided" ? config.model : null,
    skill: config.kind === "stockfish" ? config.skill : null,
    judge: `${JUDGE.engine} at skill ${JUDGE.skill}, depth ${JUDGE.depth}`,
    sha: gitSha(),
    chessJs: chessJsVersion(),
    startedAt: startedAt.toISOString(),
    part,
  };
}

/** A directory name that sorts by time and survives every filesystem:
 *  `20261217T143022Z`. */
function stamp(at: Date): string {
  return at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** The repo's commit, with a mark for a dirty tree.
 *
 * Not fatal when it cannot be read — an Assessment run from a tarball is still
 * an Assessment — but said in the file rather than omitted, because the reader
 * is trying to prove two Assessments were the same experiment.
 */
function gitSha(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: BOT,
      encoding: "utf8",
    }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], {
      cwd: BOT,
      encoding: "utf8",
    }).trim();
    return dirty === "" ? sha : `${sha}-dirty`;
  } catch {
    return "unknown (not a git checkout)";
  }
}

/** Which `chess.js` generated the **Moves** the Decider chose from. A different
 *  one generates a different list, which is a different question asked. */
function chessJsVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    return (require("chess.js/package.json") as { version: string }).version;
  } catch {
    return "unknown";
  }
}
