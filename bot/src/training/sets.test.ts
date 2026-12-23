/** The two invariants a data-scaling curve rests on.
 *
 * **Nesting**, so that a step along the curve is more data and nothing else, and
 * **a split by game**, so that the held-out number is not flattering itself with
 * openings it was trained on. Both were checked by hand when `sets.ts` was
 * written and both are the kind of thing that stays true until somebody edits a
 * shuffle, which is what a test is for.
 *
 * It runs the real builder over a temporary directory. The alternative — testing
 * exported helpers — would leave the one line that actually cuts the sets
 * untested, and that line is the feature.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

/** A Position with a known legal Move, so `choiceFrom` takes every row and the
 *  counts below are the builder's arithmetic and not `chess.js`'s opinion. */
const FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

type Example = { prompt: string; completion: string; fen: string; game: string };

/** Rows across `games` games, enough of them to cut the sets asked for. */
function rows(games: number, perGame: number): string {
  const lines: string[] = [];
  for (let game = 0; game < games; game += 1) {
    for (let at = 0; at < perGame; at += 1) {
      // The same Position every time, with the Move varying, so that a row is
      // identified by its game and its index and nothing else.
      lines.push(
        JSON.stringify({
          fen: FEN,
          best: at % 2 === 0 ? "e2e4" : "d2d4",
          played: "e2e4",
          game: `game-${game}`,
        }),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function build(games: number, perGame: number, held: number, points: string) {
  const dir = mkdtempSync(join(tmpdir(), "sets-"));
  try {
    const rowsPath = join(dir, "rows.jsonl");
    writeFileSync(rowsPath, rows(games, perGame), "utf8");

    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(import.meta.dirname, "sets.ts"),
        "--rows",
        rowsPath,
        "--out",
        dir,
        "--held-out",
        String(held),
        "--points",
        points,
      ],
      { stdio: "pipe" },
    );

    // **Read inside the try**, because the directory goes away in `finally`:
    // handing a reader back to the caller would hand it a deleted path.
    const sets = new Map<string, Example[]>();
    for (const name of [...points.split(",").map((one) => `train-${one.trim()}.jsonl`), "held-out.jsonl"]) {
      sets.set(
        name,
        readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter((line) => line.trim() !== "")
          .map((line) => JSON.parse(line) as Example),
      );
    }

    return (name: string): Example[] => sets.get(name) ?? [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a smaller set is a prefix of a larger one, so a step is only more data", () => {
  const read = build(100, 20, 10, "200,400");
  const small = read("train-200.jsonl");
  const large = read("train-400.jsonl");

  assert.equal(small.length, 200);
  assert.equal(large.length, 400);
  // Compared by game and completion, which together identify a row here. Four
  // independently drawn sets would make every difference on the chart partly a
  // difference of draw.
  const key = (one: Example) => `${one.game}:${one.completion}`;
  assert.deepEqual(large.slice(0, 200).map(key), small.map(key));
});

test("no game is in both a training set and the held-out one", () => {
  const read = build(100, 20, 10, "200,400");
  const trained = new Set([...read("train-200.jsonl"), ...read("train-400.jsonl")].map((one) => one.game));
  const heldOut = new Set(read("held-out.jsonl").map((one) => one.game));

  // The split is by game and never by Position: self-play games share openings
  // heavily, so a per-Position split puts the same opening on both sides of it.
  assert.equal([...heldOut].filter((game) => trained.has(game)).length, 0);
  assert.equal(heldOut.size, 10);
});

test("the prompt is the Decider's own question, not a copy of it", async () => {
  const read = build(100, 20, 10, "200");
  const { question } = await import("../decider/llm.ts");
  const { choiceFrom } = await import("../decider/choice.ts");

  const choice = choiceFrom(FEN, "white", new Set());
  assert.notEqual(choice, null);
  // Byte-identical, which is the whole of ADR-0025: a fine-tune is trained on
  // the prompt it will be asked, and the only way to be sure is to call the
  // same function.
  assert.equal(read("train-200.jsonl")[0]?.prompt, question(choice!));
});

test("a point the rows cannot cut is refused, never quietly skipped", () => {
  // A builder that wrote three of four sets would produce a curve with a
  // missing point and nothing saying so.
  assert.throws(() => build(100, 20, 10, "200,99999"));
});
