/** The **Suite** loader: what it refuses, and that it refuses rather than skips.
 *
 * Every case is a one-Position file written to a temp directory and read back
 * through the real entry point. Nothing spawns an engine: the cached verdicts
 * are written by hand, which is what they are in a real Suite too — written
 * once, by the builder, and read ever after
 * (`.scratch/eval-harness/spec.md#testing`).
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { hashOf, loadSuite } from "./suite.ts";

/** The start Position: twenty legal Moves, White to move, nothing decided. */
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Black to move, one legal Move: the king must step out of check. */
const ONE_MOVE = "7k/5KQ1/8/8/8/8/8/8 b - - 0 1";

function suiteFile(positions: unknown[], name = "t"): string {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  const path = join(dir, `${name}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      name,
      source: "a test",
      sampling: "written by hand",
      judge: { engine: "stockfish-19-lite-single", depth: 16, skill: 20 },
      builtAt: "2026-01-01T00:00:00.000Z",
      positions,
    }),
  );
  return path;
}

test("loads a position and derives own from the fen", () => {
  const loaded = loadSuite(suiteFile([{ fen: START, best: "e2e4", value: { cp: 31 } }]), "t");

  assert.equal(loaded.positions.length, 1);
  assert.equal(loaded.positions[0]?.own, "white");
  assert.equal(loaded.positions[0]?.moves.length, 20);
  assert.match(loaded.hash, /^sha256:[0-9a-f]{64}$/);
});

test("a position with fewer than two legal moves is rejected, not skipped", () => {
  assert.throws(() => loadSuite(suiteFile([{ fen: ONE_MOVE, best: "h8h7", value: { cp: 0 } }]), "t"), {
    message: /fewer than 2|1 legal move/,
  });
});

test("a side-to-move field chess.js reads differently is rejected", () => {
  // An uppercase `W` is not the field FEN defines, and nothing may quietly
  // decide it meant white: that is the mismatch that makes `choiceFrom` answer
  // `null` and a Position disappear.
  const fen = START.replace(" w ", " W ");
  assert.throws(() => loadSuite(suiteFile([{ fen, best: "e2e4", value: { cp: 31 } }]), "t"), {
    message: /no side to move/,
  });
});

test("a malformed fen is rejected, not skipped", () => {
  assert.throws(
    () => loadSuite(suiteFile([{ fen: "not a fen at all", best: "e2e4", value: { cp: 0 } }]), "t"),
    { message: /no side to move|chess\.js will load/ },
  );
  assert.throws(
    () =>
      loadSuite(
        suiteFile([{ fen: "xxxxxxxx/8/8/8/8/8/8/8 w - - 0 1", best: "e2e4", value: { cp: 0 } }]),
        "t",
      ),
    { message: /chess\.js will load/ },
  );
});

test("a cached best move that is not legal here is rejected", () => {
  // The verdict belongs to some other Position than the FEN beside it.
  assert.throws(() => loadSuite(suiteFile([{ fen: START, best: "e2e5", value: { cp: 31 } }]), "t"), {
    message: /not legal/,
  });
});

test("a file with no judge recorded is rejected: its verdicts have no provenance", () => {
  const dir = mkdtempSync(join(tmpdir(), "suite-"));
  const path = join(dir, "t.json");
  writeFileSync(
    path,
    JSON.stringify({
      name: "t",
      source: "a test",
      sampling: "by hand",
      builtAt: "2026-01-01T00:00:00.000Z",
      positions: [{ fen: START, best: "e2e4", value: { cp: 31 } }],
    }),
  );

  assert.throws(() => loadSuite(path, "t"), { message: /which judge/ });
});

test("a file whose name disagrees with its filename is rejected", () => {
  assert.throws(
    () => loadSuite(suiteFile([{ fen: START, best: "e2e4", value: { cp: 31 } }], "t"), "other"),
    { message: /calls itself/ },
  );
});

test("the hash is over the bytes, so whitespace is a different suite", () => {
  assert.notEqual(hashOf('{"a":1}'), hashOf('{"a": 1}'));
  assert.equal(hashOf('{"a":1}'), hashOf('{"a":1}'));
});
