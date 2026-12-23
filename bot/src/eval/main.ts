/** `make assess`: load the **Suite**, start the **Judge**, run the bench, write
 *  the two files.
 *
 * It needs no `docker compose up`, no seeded **Users** and no **Gateway** unless
 * the **Decider** under assessment is the `llm` one — because it never touches
 * the server (`.scratch/eval-harness/spec.md#it-is-a-bench-not-a-bot`).
 *
 * **Three modes, one file.** `make assess` is one process over the whole Suite,
 * exactly as it always was. `make assess SHARDS=8` makes this the **parent**: it
 * spawns eight copies of itself over strided slices of the Suite, waits, and
 * writes the one `summary.md` over all their rows. `--shard i/n` is what a copy
 * is given, and a copy writes rows and nothing else (ADR-0021).
 *
 * One line and a non-zero exit for everything that stops it, as `src/main.ts`
 * does: a missing Suite, a Suite entry that is not a choice, a Judge that died,
 * a Shard that never finished. A Node stack trace is not a sentence an operator
 * can act on.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type DeciderConfig, readDeciderFor } from "../config.ts";
import { deciderFrom } from "../decider/index.ts";
import { Fatal } from "../fatal.ts";
import { log, messageOf, setPart } from "../log.ts";
import { assess } from "./assess.ts";
import { JUDGE, startJudge } from "./judge.ts";
import { type Row, readRows } from "./rows.ts";
import { metricsOf } from "./stats.ts";
import { type Provenance, summaryOf } from "./summary.ts";
import { type Loaded, loadSuite } from "./suite.ts";
import { fold } from "./verdicts.ts";

/** How many corrections the **bench** allows, which is not how many the **Bot**
 *  allows.
 *
 * Zero by default: one question, one **Reply**, and whatever the Reply was is
 * what is counted
 * ([ADR-0023](../../../docs/adr/0023-the-unusable-rate-is-measured-uncorrected-and-unmasked.md)).
 * The **Bot** keeps `CORRECTIONS` and keeps correcting, because a **Game** must
 * produce a **Move**; an **Assessment** exists to say what the **Decider** did,
 * and a rate measured after two corrections is partly a measurement of
 * correcting. `BOT_ASSESS_CORRECTIONS` raises it, for the corrected arm.
 */
const ASSESS_CORRECTIONS = 0;

/** The bench's own two keys, and the only place they are read.
 *
 * Not part-prefixed and deliberately so: an **Assessment** logs nobody in, so
 * there is no **Part** whose keys these could be. They override what
 * `readDeciderFor` built, which is the Bot's configuration, so that one `.env`
 * serves both and neither reads the other's defaults.
 */
function benched(config: DeciderConfig): DeciderConfig {
  if (config.kind !== "llm" && config.kind !== "guided") return config;

  const corrections = Number(process.env.BOT_ASSESS_CORRECTIONS ?? ASSESS_CORRECTIONS);
  if (!Number.isInteger(corrections) || corrections < 0) {
    throw new Fatal(
      `BOT_ASSESS_CORRECTIONS is not a whole number of corrections: ${process.env.BOT_ASSESS_CORRECTIONS}`,
    );
  }

  const masking = process.env.BOT_ASSESS_MASK_LEGAL ?? "false";
  if (masking !== "true" && masking !== "false") {
    throw new Fatal(`BOT_ASSESS_MASK_LEGAL is not true or false: ${masking}`);
  }

  return { ...config, corrections, maskLegal: masking === "true" };
}

/** `bot/`, two levels up from `bot/src/eval/`. */
const BOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Where the **Suites** and the **Assessments** live. Tracked, and both go with
 *  `rm -rf bot/`: the numbers describe a Decider that the delete takes with it,
 *  so numbers outliving it would describe nothing. */
const SUITES = join(BOT, "eval", "suites");
const RESULTS = join(BOT, "eval", "results");

/** The most **Shards** one Assessment may be cut into.
 *
 * Not a limit on cores: it is a limit on how small a Shard may usefully be, and
 * a guard against `SHARDS=800` spawning 800 engine processes on a typo. Fixed in
 * code because it is not a dial anybody tunes.
 */
const MOST_SHARDS = 32;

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
  const shard = shardFrom(process.argv);

  if (shard !== null) {
    setPart(`assess:${part}:shard ${shard.index}`);
    await runShard(name, part, shard);
    return;
  }

  setPart(`assess:${part}`);
  const shards = shardsFrom(process.argv);
  if (shards === 1) {
    await runWhole(name, part);
    return;
  }
  await runParent(name, part, shards);
}

/** One process over the whole **Suite**: the Assessment as it always was, plus
 *  the **Verdict** fold at the end. The only mode that measures latency for a
 *  Decider that has one. */
async function runWhole(name: string, part: string): Promise<void> {
  const config = benched(readDeciderFor(part));
  const suite = checked(name);
  // **An Assessment**, which is what the `search` Decider replays no history
  // for: its **Positions** are unrelated to each other. The budget is the same
  // one a **Game** spends (ADR-0019), so this no longer chooses it.
  const decider = deciderFrom(config, "assessment");
  log(`suite ${name} (${suite.positions.length} positions), decider ${decider.name}`);

  const startedAt = new Date();
  const dir = resultsDir(config, startedAt);
  const rows = await runRows(suite, decider, join(dir, "rows.jsonl"), every(suite));

  fold(JUDGE);
  writeSummary(dir, provenanceOf(suite, config, part, startedAt, 1), rows, config);
}

/** The parent of a sharded Assessment: spawn, wait, summarise.
 *
 * It builds **no Decider and starts no Judge** — it opens no Gateway and no
 * engine of its own, because every ask belongs to a **Shard**. What it does own
 * is the Suite check (so eight processes do not each discover the same bad Suite
 * eight times), the one results directory, the fold, and `summary.md`.
 */
async function runParent(name: string, part: string, shards: number): Promise<void> {
  const config = benched(readDeciderFor(part));
  const suite = checked(name);
  log(`suite ${name} (${suite.positions.length} positions), decider ${config.kind}, ${shards} shards`);

  const startedAt = new Date();
  const dir = resultsDir(config, startedAt);

  const running = new Map<number, ChildProcess>();
  for (let index = 0; index < shards; index++) {
    // The child runs exactly what the parent runs: `execArgv` carries the tsx
    // loader flags, so there is no second entry point to keep in step and no
    // `npm run` in between to swallow a signal.
    const child = spawn(
      process.execPath,
      [...process.execArgv, process.argv[1] ?? "", name, "--shard", `${index}/${shards}`, "--dir", dir],
      { stdio: "inherit", env: { ...process.env, BOT_PART: part } },
    );
    running.set(index, child);
  }

  const failed = (await Promise.all([...running].map(async ([index, child]) => [index, await ended(child)] as const)))
    .filter(([, why]) => why !== null)
    .map(([index, why]) => `shard ${index} ${why ?? ""}`);

  if (failed.length > 0) {
    // **No `summary.md`, and nothing resumed.** A Shard that died at its 40th
    // Position leaves 60 Positions missing, and a mean over the Positions that
    // finished has a denominator nobody chose — which this harness refuses in
    // `costFor`, in `readRows` and in `build.ts` (ADR-0021). The rows that were
    // written stay on disk, and a re-run is a re-run.
    fold(JUDGE);
    throw new Fatal(
      `${failed.join(", ")} — no summary written, and the rows in ${dir} are incomplete`,
    );
  }

  const rows = [...Array.from({ length: shards }, (_, index) => rowsOf(join(dir, `rows.${index}.jsonl`))).flat()].sort(
    (left, right) => left.index - right.index,
  );
  if (rows.length !== suite.positions.length) {
    throw new Fatal(
      `${shards} shards wrote ${rows.length} rows for a suite of ${suite.positions.length} positions`,
    );
  }

  fold(JUDGE);
  writeSummary(dir, provenanceOf(suite, config, part, startedAt, shards), rows, config);
}

/** One **Shard**: its strided slice of the Suite, its own rows file, no summary.
 *
 * Strided — every `n`th Position — and **not contiguous**, because `build.ts`
 * assembles a Suite as `[...kept.w, ...kept.b]`: Positions 0–399 of `main-800`
 * are all White to move, so shard 0 of a contiguous split would be 100 Positions
 * of one **Colour** and a Shard that died would leave a colour-skewed hole
 * (ADR-0021).
 */
async function runShard(name: string, part: string, shard: Shard): Promise<void> {
  const config = benched(readDeciderFor(part));
  const suite = checked(name);
  const decider = deciderFrom(config, "assessment");

  const indices = every(suite).filter((index) => index % shard.shards === shard.index);
  log(`shard ${shard.index}/${shard.shards}: ${indices.length} positions, decider ${decider.name}`);

  await runRows(suite, decider, join(shard.dir, `rows.${shard.index}.jsonl`), indices);
}

/** Start a **Judge**, run the Positions, stop it whatever happened. */
async function runRows(
  suite: Loaded,
  decider: ReturnType<typeof deciderFrom>,
  rowsPath: string,
  indices: readonly number[],
): Promise<Row[]> {
  const judge = await startJudge();
  try {
    return await assess(suite, decider, judge, rowsPath, indices);
  } finally {
    // Whatever happened, the process goes. The rows already written stay on
    // disk, so a stopped Assessment loses nothing.
    judge.stop();
  }
}

function writeSummary(dir: string, provenance: Provenance, rows: readonly Row[], config: DeciderConfig): void {
  // **Whether latency means anything.** More than one **Shard** and the
  // processes competed; the **Oracle**'s ask is several Judge searches and never
  // a chooser thinking, and with a **Verdict** cache behind it the number is a
  // hit rate (ADR-0021).
  const metrics = metricsOf(rows, provenance.shards === 1 && config.kind !== "oracle");
  writeFileSync(join(dir, "summary.md"), summaryOf(provenance, metrics), "utf8");

  log(`wrote ${dir}`);
  log(
    `acpl ${metrics.acpl?.toFixed(1) ?? "—"}` +
      (metrics.interval === null
        ? ""
        : ` (95% ${metrics.interval.low.toFixed(1)}–${metrics.interval.high.toFixed(1)})`),
  );
}

/** Which **Shard** this process is, or `null` for one that is not one. */
type Shard = { index: number; shards: number; dir: string };

function shardFrom(argv: readonly string[]): Shard | null {
  const spec = flag(argv, "--shard");
  if (spec === null) return null;

  const found = /^(\d+)\/(\d+)$/.exec(spec);
  const index = Number(found?.[1]);
  const shards = Number(found?.[2]);
  if (found === null || !Number.isInteger(index) || !Number.isInteger(shards) || index >= shards) {
    throw new Fatal(`--shard wants i/n with i below n, and was given ${spec}`);
  }

  const dir = flag(argv, "--dir");
  // A Shard never chooses where the Assessment goes: the parent made the one
  // directory, and a Shard writing its own would make `n` Assessments where
  // there is one.
  if (dir === null || !existsSync(dir)) {
    throw new Fatal(`--shard needs the --dir the parent made, and ${dir ?? "none"} is not there`);
  }
  return { index, shards, dir };
}

function shardsFrom(argv: readonly string[]): number {
  const given = flag(argv, "--shards");
  if (given === null) return 1;

  const shards = Number(given);
  if (!Number.isInteger(shards) || shards < 1 || shards > MOST_SHARDS) {
    throw new Fatal(`--shards wants a whole number from 1 to ${MOST_SHARDS}, and was given ${given}`);
  }
  return shards;
}

function flag(argv: readonly string[], name: string): string | null {
  const at = argv.indexOf(name);
  return at === -1 ? null : (argv[at + 1] ?? null);
}

/** Every Position of the Suite, by index. */
function every(suite: Loaded): number[] {
  return suite.positions.map((_, index) => index);
}

/** Load the Suite and refuse one built by another **Judge**. */
function checked(name: string): Loaded {
  const suite = loadSuite(join(SUITES, `${name}.json`), name);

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
  return suite;
}

function resultsDir(config: DeciderConfig, startedAt: Date): string {
  const dir = join(RESULTS, `${stamp(startedAt)}-${config.kind}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function rowsOf(path: string): Row[] {
  if (!existsSync(path)) throw new Fatal(`${path} is not there`);
  return readRows(readFileSync(path, "utf8"));
}

/** Why a **Shard** stopped, or `null` for one that finished. */
function ended(child: ChildProcess): Promise<string | null> {
  return new Promise((settle) => {
    child.on("error", (error) => settle(`could not start (${error.message})`));
    child.on("exit", (code, signal) => {
      if (signal !== null) settle(`was killed by ${signal}`);
      else settle(code === 0 ? null : `exited ${code ?? "unknown"}`);
    });
  });
}

/** Everything the Assessment was, as opposed to what it measured. */
function provenanceOf(
  suite: Loaded,
  config: DeciderConfig,
  part: string,
  startedAt: Date,
  shards: number,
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
    // Both, for every Decider that asks an LLM. A `search` or `stockfish`
    // Assessment reports `—`: it has no Reply to correct and nothing to mask.
    corrections: config.kind === "llm" || config.kind === "guided" ? config.corrections : null,
    masking: config.kind === "llm" || config.kind === "guided" ? config.maskLegal : null,
    judge: `${JUDGE.engine} at skill ${JUDGE.skill}, depth ${JUDGE.depth}`,
    sha: gitSha(),
    chessJs: chessJsVersion(),
    shards,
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
