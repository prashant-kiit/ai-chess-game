/** The training sets, rendered through the **Decider**'s own question.
 *
 * TypeScript and not Python, for one reason:
 * [ADR-0025](../../../docs/adr/0025-a-fine-tuned-decider-is-measured-on-the-prompt-it-was-trained-for.md)
 * says a fine-tune is trained on the prompt it will be asked, and the only way
 * to be sure of that is to **call `question()`** — the real one, with the real
 * `choiceFrom` in front of it. A second renderer in Python would be a copy of
 * the prompt, and a copy ends the comparison the first time anybody edits
 * either side of it, silently.
 *
 * So the split is: Python reads the binary (`training/v6.py`, where every
 * reference implementation lives) and this renders the prompts.
 *
 *     npm run build-sets -- --rows ../training/rows.jsonl --out ../training/sets
 *
 * **It is not a Bot and not a bench.** It opens no browser, starts no **Game**,
 * reaches no **Gateway** and asks nothing — it is `choiceFrom` and `question`
 * over a file.
 *
 * **It streams, and it samples without holding the file.** One archive extracts
 * to about 7 million rows, which is 600 MB of JSON and far more objects than fit
 * in memory, so nothing here reads the file into an array. Two passes: one that
 * collects game ids, and one that reservoir-samples the rows it needs. The
 * sample is seeded, so the same input always cuts the same sets.
 */

import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { choiceFrom } from "../decider/choice.ts";
import { question } from "../decider/llm.ts";
import { sideToMove } from "../decider/rules.ts";
import { seeded } from "../eval/random.ts";

/** The curve's points, and the one seed that draws all of them.
 *
 * **Strictly nested**: the 1k is the first 1000 of the shuffled order, the 10k
 * the first 10000, and so on, so a step along the curve is more data and nothing
 * else. Four independently drawn sets would make every difference on the chart
 * partly a difference of draw — a second source of variation, for free and for
 * nothing (issue 06).
 *
 * `--points` overrides them, for a pipeline run over a sample too small to cut
 * the whole curve from. Like `--held-out`, the values used are written into the
 * output: a curve cut at points nobody recorded is a curve nobody can read.
 *
 * **A point that will not fit is refused, never skipped.** A builder that
 * quietly wrote three of four sets would produce a curve with a missing point
 * and nothing saying so.
 */
const POINTS = [1_000, 10_000, 100_000];

/** How many games are held back as the second test set, and **one Position from
 *  each**.
 *
 *
 * Held out **by game and never by Position**: self-play games share openings
 * heavily, so a per-Position split puts the same opening on both sides of it and
 * the held-out number flatters itself. 800 games, and one Position drawn from
 * each — which is how `main-800` itself was sampled, so the two test sets are
 * read at the same sampling error and neither is several looks at one game.
 *
 * `--held-out` overrides it, and the number used is written into the output
 * either way: a split size that was not the default is a fact about a set, and
 * one nobody can see is a set nobody can account for.
 */
const HELD_OUT_GAMES = 800;

/** The seed. A constant, because a nesting that moved between runs would make
 *  two curves incomparable for a reason nobody could see in the numbers. */
const SEED = 0x5e7_5ee_d;

/** One row of the extractor's output. */
type Row = { fen: string; best: string; played: string; game: string };

/** One example, in the shape a supervised fine-tune takes. */
type Example = { prompt: string; completion: string; fen: string; game: string };

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const rowsPath = valueOf(args, "--rows");
  const outDir = valueOf(args, "--out");
  if (rowsPath === null || outDir === null) {
    console.error("usage: build-sets -- --rows <rows.jsonl> --out <dir>");
    process.exit(2);
  }

  const asked = valueOf(args, "--held-out");
  const held = asked === null ? HELD_OUT_GAMES : Number(asked);
  if (!Number.isInteger(held) || held < 1) {
    console.error(`--held-out is not a whole number of games: ${asked}`);
    process.exit(2);
  }

  const points = pointsFrom(valueOf(args, "--points"));
  if (points === null) {
    console.error(`--points is not a comma-separated list of row counts: ${valueOf(args, "--points")}`);
    process.exit(2);
  }

  // **Pass one: the game ids, and nothing else.** Strings, so 60000 of them cost
  // nothing, where 7 million parsed rows would not fit.
  const games: string[] = [];
  const seenGames = new Set<string>();
  for await (const row of stream(rowsPath)) {
    if (!seenGames.has(row.game)) {
      seenGames.add(row.game);
      games.push(row.game);
    }
  }
  if (games.length <= held) {
    console.error(`${games.length} games is not enough to hold ${held} of them back`);
    process.exit(2);
  }

  const heldOut = new Set(shuffle(games, seeded(SEED)).slice(0, held));
  const biggest = points[points.length - 1] as number;

  // **Pass two: reservoir-sample the training rows, and one row per held-out
  // game.** A reservoir gives a uniform sample of `biggest` rows without ever
  // holding more than `biggest` of them, and the points are prefixes of that one
  // shuffled sample — which is where the nesting comes from.
  const reservoir: Row[] = [];
  const testRows = new Map<string, Row>();
  const counting = seeded(SEED + 1);
  const picking = seeded(SEED + 2);
  let trainable = 0;
  let seenPerGame = new Map<string, number>();

  for await (const row of stream(rowsPath)) {
    if (heldOut.has(row.game)) {
      // One Position per game, drawn by counting: the nth row of a game replaces
      // the kept one with probability 1/n, which is a uniform draw over a game
      // whose length is not known in advance.
      const n = (seenPerGame.get(row.game) ?? 0) + 1;
      seenPerGame.set(row.game, n);
      if (picking() < 1 / n) testRows.set(row.game, row);
      continue;
    }

    trainable += 1;
    if (reservoir.length < biggest) {
      reservoir.push(row);
    } else {
      const at = Math.floor(counting() * trainable);
      if (at < biggest) reservoir[at] = row;
    }
  }

  if (trainable < biggest) {
    console.error(`only ${trainable} trainable rows: cannot cut a ${biggest} set`);
    process.exit(2);
  }

  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  // One shuffle, and every point is a prefix of it.
  const order = shuffle(reservoir, seeded(SEED + 3));

  const counts: Record<string, number> = {};
  for (const point of points) {
    counts[label(point)] = write(join(outDir, `train-${label(point)}.jsonl`), order.slice(0, point));
  }
  counts["held-out"] = write(join(outDir, "held-out.jsonl"), [...testRows.values()]);

  console.log(
    JSON.stringify(
      {
        rows: trainable + [...seenPerGame.values()].reduce((a, b) => a + b, 0),
        games: games.length,
        trainableRows: trainable,
        heldOutGames: held,
        points,
        // **Rendered, not read**: a row whose Position `choiceFrom` will not take
        // is dropped here, so these are smaller than the points asked for when
        // that happens, and the gap is visible rather than inferred.
        written: counts,
      },
      null,
      2,
    ),
  );
}

/** Every row of a JSONL file, one at a time. */
async function* stream(path: string): AsyncGenerator<Row> {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let at = 0;
  for await (const line of lines) {
    at += 1;
    if (line.trim() === "") continue;
    try {
      yield JSON.parse(line) as Row;
    } catch {
      throw new Error(`${path} line ${at} is not a row`);
    }
  }
}

/** The curve's points, as asked for or as the constant has them. `null` for a
 *  list this does not understand, which is refused rather than partly read. */
function pointsFrom(asked: string | null): number[] | null {
  if (asked === null) return [...POINTS];
  const points = asked.split(",").map((one) => Number(one.trim()));
  if (points.some((one) => !Number.isInteger(one) || one < 1)) return null;
  return [...points].sort((a, b) => a - b);
}

/** `1000` as `1k`, so a filename sorts and reads in the order of the curve. */
function label(point: number): string {
  return point >= 1_000 ? `${point / 1_000}k` : String(point);
}

/** Render and write, answering how many rows survived.
 *
 * **A Position `choiceFrom` refuses is dropped and counted, never patched.** The
 * extractor's FEN has no fullmove number and a rule-50 count that `chess.js`
 * reads, so a Position it will not take is one this repo cannot ask about — and
 * an example rendered around a `null` Choice would be an example of nothing.
 */
function write(path: string, rows: readonly Row[]): number {
  const examples: string[] = [];

  for (const row of rows) {
    const choice = choiceFrom(row.fen, sideToMove(row.fen), new Set());
    if (choice === null) continue;
    // The label has to be a Move that was actually offered. A `best_idx` that
    // decodes to something `chess.js` does not generate is a decoder bug, and
    // training on it would teach the model to answer Moves nobody offers — the
    // exact failure the **Illegal** rate exists to measure.
    if (!choice.moves.includes(row.best)) continue;

    const example: Example = {
      // The real question, from the real Decider. Not a copy of it.
      prompt: question(choice),
      // The answer in the shape the Decider's parse demands, which is the shape
      // `question` asked for. Nothing here invents a format.
      completion: JSON.stringify({ move: row.best }),
      fen: row.fen,
      game: row.game,
    };
    examples.push(JSON.stringify(example));
  }

  writeFileSync(path, `${examples.join("\n")}\n`, "utf8");
  return examples.length;
}

/** Fisher-Yates, on a copy, with the generator handed in. */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(random() * (at + 1));
    const here = out[at] as T;
    out[at] = out[other] as T;
    out[other] = here;
  }
  return out;
}

function valueOf(args: readonly string[], flag: string): string | null {
  const at = args.indexOf(flag);
  return at === -1 ? null : (args[at + 1] ?? null);
}

await main();
