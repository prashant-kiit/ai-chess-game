/** Building a **Suite** out of real games, once, so it can be run many times.
 *
 *     npx tsx src/eval/build.ts --name main --pgn games.pgn --source "..."
 *
 * Deliberately separate from `make assess`, and slow: it runs the **Judge** over
 * every candidate **Position** at depth 16 and keeps the verdict. That halves
 * the Judge's work at Assessment time — one search per Position instead of two —
 * and it is what the dead-Position filter reads.
 *
 * **Every rule below is applied here and never at Assessment time.** Filtering
 * at Assessment time would let the Judge's depth decide which Positions count,
 * so two Assessments naming one Suite would quietly have run different
 * Positions — which is the thing the hash exists to make impossible
 * (`.scratch/eval-harness/spec.md#what-goes-in-one`).
 *
 * **A PGN of real games is an input, not something this generates.** A puzzle
 * set measures tactical sharpness and reports it as strength (ADR-0014), and
 * engine self-play is not real games either. `bot/README.md` says where to get
 * one.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Chess } from "chess.js";

import { log, messageOf } from "../log.ts";
import { centipawnsOf, MATE_CP } from "./cost.ts";
import { JUDGE, type Judge, startJudge } from "./judge.ts";
import { seeded } from "./random.ts";
import { LEAST_MOVES, type Entry, type Suite, sideField } from "./suite.ts";
import { fold } from "./verdicts.ts";

/** How many Positions a Suite holds unless `--count` says otherwise.
 *
 * 200 was chosen as "enough that the bootstrap interval is narrower than the
 * differences worth seeing, and an hour of asking rather than a day". The first
 * half of that turned out to be wrong: `main`'s paired noise floor is ±3 cp and
 * a ply of the **Search** is worth 1–2 cp, so the differences this feature
 * wants to see are *inside* the interval
 * (`.scratch/stronger-search/issues/10-the-suite-cannot-resolve-a-ply.md`).
 * Resolution improves with the square root of the count, so four times the
 * Positions is about half the interval.
 *
 * **Still the default**, because changing it would change what `--name main`
 * means, and a Suite is never edited in place. A larger Suite is a new name.
 */
const DEFAULT_COUNT = 200;

/** A Position the Judge scores beyond this for either side is **already
 *  decided** and is excluded: everything wins or everything loses, so every Move
 *  costs about the same and the Position drags the mean while saying nothing. */
const DECIDED_CP = 500;

/** Plies to skip at the start of a game: opening theory, where every strong
 *  player plays the same Moves and a **Decider** is being asked to recall rather
 *  than to choose. Sixteen is White's ninth move. */
const SKIP_OPENING_PLIES = 16;

/** Plies to leave at the end. The last few are a **Result** being executed —
 *  often a forced mate, which the ±500 filter would drop anyway, and often a
 *  Position with one legal Move. */
const SKIP_ENDING_PLIES = 4;

/** Fixed, so one PGN builds one Suite. A different sampling is a different
 *  question, and a different question is a new name. */
const SEED = 0x5_a1_7ed;

const SUITES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "eval", "suites");

/** The sampling rule, written into the file because "sampled from real games"
 *  is a claim a later reader has to be able to check.
 *
 * Takes the count, because the count is part of the rule: a reader comparing two
 * Suites has to be able to see that one of them asked for four times as many
 * Positions out of the same filters.
 */
function samplingOf(count: number): string {
  return (
    `One position per game, drawn uniformly at random from the plies after ply ` +
    `${SKIP_OPENING_PLIES} and before the last ${SKIP_ENDING_PLIES}, games taken in file order ` +
    `with a fixed seed. Kept only if it offers at least ${LEAST_MOVES} legal moves and the judge ` +
    `scores it within ±${DECIDED_CP} centipawns for either side; mates and already-decided ` +
    `positions are excluded. Filled to ${count / 2} positions with white to move and ` +
    `${count / 2} with black, so a decider is not assessed as one colour.`
  );
}

// One line and a non-zero exit for everything that stops it, as `src/main.ts`
// and `eval/main.ts` do: a missing PGN, a `--source` nobody gave, a Suite of
// that name already there. A Node stack trace is not a sentence an operator can
// act on.
try {
  await main();
  // Explicit, because the **Judge** is a child process and nothing else is going
  // to let this process go.
  process.exit(0);
} catch (error) {
  log(messageOf(error).split("\n")[0] ?? "failed");
  process.exit(1);
}

async function main(): Promise<void> {
  const options = argv();
  const path = join(SUITES, `${options.name}.json`);

  // **Never edited in place**, enforced at the one point where enforcing is
  // cheap. A second build under the same name is a Suite swap: every Assessment
  // that named it would silently be about different Positions, and the hash
  // would prove they differed without being able to say which was which.
  //
  // Checked here and not at the write, because everything between is a search
  // per candidate Position at depth 16 — an hour's work to throw away on a name
  // that was taken before it started.
  if (existsSync(path)) {
    throw new Error(`${path} already exists — append to it, or build under a new --name`);
  }

  const games = options.pgn.flatMap((path) => gamesIn(readFileSync(path, "utf8")));
  log(`${games.length} games in ${options.pgn.length} file(s)`);

  const next = seeded(SEED);
  const candidates = games
    .map((pgn) => candidateIn(pgn, next))
    .filter((fen): fen is string => fen !== null);
  log(`${candidates.length} candidate positions, judging at depth ${JUDGE.depth}`);

  const judge = await startJudge();
  // Half White to move and half Black, so a Decider is not assessed as one
  // **Colour**. Filled by side rather than trimmed to balance afterwards: a trim
  // throws away verdicts the Judge has already been paid for.
  const wanted = options.count / 2;
  const kept: Record<"w" | "b", Entry[]> = { w: [], b: [] };

  try {
    for (const [at, fen] of candidates.entries()) {
      const side = sideField(fen);
      if (side === null || kept[side].length >= wanted) continue;

      const entry = await considered(judge, fen);
      if (entry !== null) kept[side].push(entry);

      if (at % 20 === 0 || (kept.w.length >= wanted && kept.b.length >= wanted)) {
        log(`${at + 1}/${candidates.length} judged, kept ${kept.w.length}w ${kept.b.length}b`);
      }
      if (kept.w.length >= wanted && kept.b.length >= wanted) break;
    }
  } finally {
    judge.stop();
    // **The same cache the bench reads** (ADR-0022). A build searches hundreds
    // of candidates at the Judge's own depth, so a Suite rebuilt after a filter
    // change re-searches only what it has not seen — and every Position that
    // survives into the Suite is one the bench will be asked about again.
    fold(JUDGE);
  }

  const positions = [...kept.w, ...kept.b];
  if (positions.length < options.count) {
    // Not padded and not silently accepted at whatever size: a Suite smaller
    // than it says it is would give an interval nobody chose the width of.
    log(
      `only ${positions.length} of ${options.count} positions survived ` +
        `(${kept.w.length}w ${kept.b.length}b)` +
        " — pass more games",
    );
  }

  const suite: Suite = {
    name: options.name,
    source: options.source,
    sampling: samplingOf(options.count),
    judge: JUDGE,
    builtAt: new Date().toISOString(),
    positions,
  };

  // Two spaces and a trailing newline, so a tracked file diffs a line per change
  // rather than one enormous line.
  mkdirSync(SUITES, { recursive: true });
  writeFileSync(path, `${JSON.stringify(suite, null, 2)}\n`, "utf8");
  log(`wrote ${path} with ${positions.length} positions`);
}

/** One candidate Position, judged and either kept or dropped. */
async function considered(
  judge: Judge,
  fen: string,
): Promise<Entry | null> {
  const verdict = await judge.value(fen);
  if (verdict.best === null) return null;

  const cp = centipawnsOf(verdict.value);
  // A mate is decided by definition, whichever way it points.
  if (Math.abs(cp) > DECIDED_CP || Math.abs(cp) === MATE_CP) return null;

  return { fen, best: verdict.best, value: verdict.value };
}

/** One Position out of one game, or `null` for a game too short to sample.
 *
 * `before` and not `after`: a Suite entry is a Position somebody was *about to
 * move in*, which is the only kind a Decider can be asked about.
 */
function candidateIn(pgn: string, next: () => number): string | null {
  const chess = new Chess();
  try {
    chess.loadPgn(cleaned(pgn));
  } catch {
    // A game this library will not read. One game, not the build.
    return null;
  }

  const history = chess.history({ verbose: true });
  const from = SKIP_OPENING_PLIES;
  const to = history.length - SKIP_ENDING_PLIES;
  if (to - from < 1) return null;

  const move = history[from + Math.floor(next() * (to - from))];
  if (move === undefined) return null;

  // Checked here as well as in the loader, because a Position with one legal
  // Move is cheaper to drop than to pay a depth-16 search for.
  const chosen = move.before;
  if (new Chess(chosen).moves().length < LEAST_MOVES) return null;
  return chosen;
}

/** A game's movetext reduced to the Moves, which is all this needs.
 *
 * Broadcast PGNs carry four things `chess.js@1` will not read, and the fourth is
 * fatal rather than cosmetic: per-Move `{ [%eval 0.18] [%clk 0:00:00] }`
 * comments, bracketed variations, NAGs, and **the `1... d5` continuation number
 * that every Move after a comment is written with**. Handed one of those, the
 * library rejects the whole game — 1514 of 1822 real games, which looked like a
 * bad download and was a notation it does not parse.
 *
 * Stripped rather than worked around, because a Suite needs the Moves and
 * nothing else: the evaluations are some other engine's opinion at some other
 * depth, and the **Clocks** belong to a **Game** this harness is not measuring.
 * Comments go first, so a variation inside one cannot leave an unmatched
 * bracket behind.
 */
function cleaned(pgn: string): string {
  let text = pgn.replace(/\{[^}]*\}/g, " ");
  // Variations nest, so this runs until there are none left rather than once.
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/\([^()]*\)/g, " ");
  }
  return text.replace(/\$\d+/g, " ").replace(/\b\d+\.\.\./g, " ");
}

/** Split a multi-game PGN. Each game starts at its `[Event ` tag, which is the
 *  one tag the PGN standard requires first. */
function gamesIn(text: string): string[] {
  return text
    .split(/(?=\[Event\s)/)
    .map((game) => game.trim())
    .filter((game) => game !== "");
}


type Options = { name: string; pgn: string[]; source: string; count: number };

/** `--name`, `--pgn` (repeatable) and `--source`, all required, and an
 *  optional `--count`.
 *
 * `--source` has no default on purpose: it is the sentence that makes "sampled
 * from real games" checkable, and a default would be this file guessing at
 * provenance it does not have.
 *
 * `--count` does have one, because `main` was built without the flag existing
 * and has to stay buildable by the command that built it. It must be **even**:
 * the Suite is filled half and half by **Colour**, and an odd count would
 * silently round one side down and assess a Decider slightly more as one
 * Colour than the other.
 */
function argv(): Options {
  const args = process.argv.slice(2);
  const pgn: string[] = [];
  let name = "";
  let source = "";
  let count = DEFAULT_COUNT;

  for (let at = 0; at < args.length; at += 2) {
    const value = args[at + 1] ?? "";
    switch (args[at]) {
      case "--name":
        name = value;
        break;
      case "--pgn":
        pgn.push(value);
        break;
      case "--source":
        source = value;
        break;
      case "--count":
        count = Number(value);
        if (!Number.isInteger(count) || count < 2 || count % 2 !== 0) {
          throw new Error(`--count must be an even integer of at least 2: ${value}`);
        }
        break;
      default:
        throw new Error(`unknown argument ${args[at]} — see the header of src/eval/build.ts`);
    }
  }

  if (name === "" || source === "" || pgn.length === 0) {
    throw new Error(
      "usage: npx tsx src/eval/build.ts --name <name> --pgn <file> " +
        '--source "where these games came from" [--count 200]',
    );
  }
  return { name, pgn, source, count };
}
