/** The **Verdict** cache: what a **Judge** has already said about a **Position**
 *  (ADR-0022).
 *
 * A Judge search at depth 16 is the bench's whole cost, and across repeated
 * **Assessments** of one **Suite** those searches repeat — different
 * **Deciders** agree on most Positions, and the **Oracle** values every
 * **Shortlisted** Move of every Position. So a Verdict is written down and
 * reused.
 *
 * **A cache inside the one component that exists to make Assessments comparable
 * wants justifying.** The justification is in `GLOSSARY.md`: a Verdict belongs
 * to the Judge that gave it and to no other, so reusing one where the Judge is
 * *known* to be the same is not an approximation of a fresh search — it is the
 * same number. The whole risk lives in "known to be the same", which is what the
 * filename is for: engine build, depth, skill and the `stockfish` release, so a
 * new Judge starts a new file rather than mixing with the old one and a stale
 * cache is deleted with `rm`.
 *
 * **One writer to the tracked file, ever.** A process appends its misses to a
 * pending file of its own and `fold` folds them in at the end of a run
 * (`main.ts`), so eight **Shards** never interleave into one file. They would
 * gain almost nothing by sharing one anyway: Shards hold disjoint Positions, so
 * two collide only where different Positions lead to the same Position after a
 * **Move**.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ENGINE_VERSION } from "../engine.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import type { Value } from "./cost.ts";
import type { JudgeSpec } from "./suite.ts";

/** What a **Judge** says one **Position** is worth, and the best **Move** in it.
 *
 * `best` is `null` in a Position where nobody has a Move — an ordinary answer
 * and not a malfunction, because the Judge is asked about the Position a chosen
 * Move *led to*, and a Move that was mate leads to one of those.
 *
 * Defined here rather than in `judge.ts` because the cache made it a thing that
 * is stored and keyed, and not only a thing that is returned. **Verdict** is in
 * `GLOSSARY.md`.
 */
export type Verdict = {
  best: string | null;
  /** What the Position is worth, from the side to move. */
  value: Value;
};

/** One line of a cache file: a Position and its Verdict, and nothing about the
 *  Judge — the filename says which Judge, for every line at once. */
type Line = Verdict & { fen: string };

/** Where the cache files live. Tracked, beside the **Suites** and the
 *  **Assessments**, and deleted by `rm -rf bot/` with everything else they
 *  describe. */
const VERDICTS = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "eval", "verdicts");

/** One process's handle on one Judge's cache. */
export type Verdicts = {
  /** The Verdict already recorded for this Position, or `undefined`. */
  got(fen: string): Verdict | undefined;
  /** Record one, in memory and in this process's pending file. */
  keep(fen: string, verdict: Verdict): void;
  /** How many it was holding when it opened, for the one line the log prints. */
  readonly loaded: number;
};

/** Open the cache for a Judge.
 *
 * **Memoised per process**, so the bench's Judge and the Oracle's second Judge
 * share one map and one pending file. They overlap heavily — the Oracle values
 * the Position a Shortlisted Move led to and the bench then values the Position
 * the *chosen* Move led to, which is the same Position whenever the Oracle's
 * choice stood — and two handles would mean two maps, neither seeing the
 * other's writes, appending the same line twice.
 *
 * `dir` is the seam `verdicts.test.ts` uses, as `Valuing` is the one
 * `oracle.test.ts` uses: a test must not write into the tracked cache. Nothing
 * in the harness passes it.
 */
export function verdictsFor(spec: JudgeSpec, dir: string = VERDICTS): Verdicts {
  const path = join(dir, fileFor(spec));
  const open = opened.get(path);
  if (open !== undefined) return open;

  const made = openedFor(dir, fileFor(spec));
  opened.set(path, made);
  return made;
}

const opened = new Map<string, Verdicts>();

function openedFor(dir: string, name: string): Verdicts {
  const path = join(dir, name);
  const held = read(path);
  const pending = join(dir, `.pending-${process.pid}-${name}`);
  let started = false;

  return {
    loaded: held.size,
    got: (fen) => held.get(fen),
    keep(fen, verdict) {
      // In memory first: this process must not search the same Position twice
      // even if the append below is the thing that fails.
      held.set(fen, verdict);
      if (!started) {
        mkdirSync(dir, { recursive: true });
        started = true;
      }
      // Synchronous, as `appendRow` is and for the same reason: the next thing
      // this process does is a multi-second search, so the write is free, and a
      // buffered Verdict is one that is not on disk when the engine dies.
      appendFileSync(pending, `${JSON.stringify({ fen, ...verdict } satisfies Line)}\n`, "utf8");
    },
  };
}

/** Fold every pending file into the tracked one and delete them.
 *
 * Called once, by whoever owns the run: the parent after its **Shards** have
 * finished, or a single process at the end of its own Assessment. **A dead
 * Shard's pending file is folded in too** — its Verdicts are good even though
 * its Assessment is not.
 *
 * Appends rather than rewrites, so the tracked file stays append-only and a
 * commit shows the Verdicts a run added rather than the whole file.
 */
export function fold(spec: JudgeSpec, dir: string = VERDICTS): void {
  const name = fileFor(spec);
  const path = join(dir, name);
  if (!existsSync(dir)) return;

  const pending = readdirSync(dir).filter(
    (file) => file.startsWith(".pending-") && file.endsWith(`-${name}`),
  );
  if (pending.length === 0) return;

  const held = read(path);
  const adding: string[] = [];
  for (const file of pending) {
    for (const line of linesOf(join(dir, file))) {
      if (held.has(line.fen)) continue;
      held.set(line.fen, { best: line.best, value: line.value });
      adding.push(`${JSON.stringify(line satisfies Line)}\n`);
    }
  }

  if (adding.length > 0) {
    mkdirSync(dir, { recursive: true });
    appendFileSync(path, adding.join(""), "utf8");
  }
  for (const file of pending) rmSync(join(dir, file), { force: true });

  log(`folded ${adding.length} verdicts into ${name} (${held.size} held)`);
}

/** Which file is this Judge's.
 *
 * **The Judge's identity is the filename.** Every line would otherwise repeat
 * the spec, and the thing `package.json` now pins exactly would be visible only
 * from inside a few thousand lines rather than from `ls`.
 */
export function fileFor(spec: JudgeSpec): string {
  const engine = spec.engine.replace(/\.js$/, "");
  return `${engine}-d${spec.depth}-s${spec.skill}-v${ENGINE_VERSION}.jsonl`;
}

function read(path: string): Map<string, Verdict> {
  const held = new Map<string, Verdict>();
  for (const line of linesOf(path)) held.set(line.fen, { best: line.best, value: line.value });
  return held;
}

/** Every line of one cache file, or nothing for a file that is not there.
 *
 * **A malformed line is fatal and never skipped**, as `readRows` refuses one:
 * a cache half of which failed to parse would quietly turn into searches
 * nobody asked for, or worse, a Verdict read off a torn line. The cache is
 * derived, so the fix is in the message — delete the file.
 */
function linesOf(path: string): Line[] {
  if (!existsSync(path)) return [];

  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, at) => {
      const parsed = parsed_(line);
      if (parsed === null) {
        throw new Fatal(
          `${path} line ${at + 1} is not a verdict — the cache is derived, so delete the file and ` +
            "it will be searched again",
        );
      }
      return parsed;
    });
}

function parsed_(line: string): Line | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;

  const { fen, best, value: worth } = value as Partial<Line>;
  if (typeof fen !== "string" || fen.trim() === "") return null;
  if (best !== null && typeof best !== "string") return null;
  if (typeof worth !== "object" || worth === null) return null;
  if (!("cp" in worth) && !("mate" in worth)) return null;
  return { fen, best, value: worth };
}
