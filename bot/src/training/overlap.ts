/** How much of a **Suite** is in a training set.
 *
 * A FEN-set intersection, and the first question anybody asks of a
 * data-scaling result: whether the **Positions** being scored were trained on.
 * `main-800` samples past **Ply** 16, which is still book in many lines, and Lc0
 * self-play opens the same books — so the honest expectation is that this is not
 * zero, and the number belongs in the provenance table rather than in an
 * argument afterwards (issue 07).
 *
 *     npm run overlap -- --suite eval/suites/main-800.json --set ../training/sets/train-10k.jsonl
 *
 * **Positions are compared as Positions and not as strings.** Two arrivals at
 * the same board differ in their halfmove clock and their fullmove number, and
 * the extractor does not know the second at all — so both are dropped before
 * comparing. Castling rights and the en passant square are kept: they change
 * what may be played, so a board with different rights is a different Position.
 */

import { readFileSync } from "node:fs";

/** The fields that make a Position, from a FEN that carries six.
 *
 * Placement, side to move, castling, en passant. The halfmove clock is dropped
 * because it is a fact about the path and not the board, and the fullmove
 * number because `training/v6.py` writes `1` into every one of them — comparing
 * it would make every Position differ for a reason that means nothing.
 */
function position(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

function main(): void {
  const args = process.argv.slice(2);
  const suitePath = valueOf(args, "--suite");
  const setPaths = args.filter((_, at) => args[at - 1] === "--set");
  if (suitePath === null || setPaths.length === 0) {
    console.error("usage: overlap -- --suite <suite.json> --set <set.jsonl> [--set ...]");
    process.exit(2);
  }

  const suite = JSON.parse(readFileSync(suitePath, "utf8")) as {
    name: string;
    positions: { fen: string }[];
  };
  const wanted = new Set(suite.positions.map((entry) => position(entry.fen)));

  const rows: { set: string; positions: number; overlap: number; share: string }[] = [];
  for (const path of setPaths) {
    const seen = new Set(
      readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => position((JSON.parse(line) as { fen: string }).fen)),
    );
    const hit = [...wanted].filter((one) => seen.has(one)).length;
    rows.push({
      set: path,
      positions: seen.size,
      overlap: hit,
      share: `${((hit / wanted.size) * 100).toFixed(2)}%`,
    });
  }

  console.log(
    JSON.stringify({ suite: suite.name, suitePositions: wanted.size, sets: rows }, null, 2),
  );
}

function valueOf(args: readonly string[], flag: string): string | null {
  const at = args.indexOf(flag);
  return at === -1 ? null : (args[at + 1] ?? null);
}

main();
