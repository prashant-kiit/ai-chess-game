/** The **Verdict** cache: that it hands back what it was given, that one process
 *  only ever writes its own pending file, and that it refuses a torn line rather
 *  than skipping it.
 *
 * Every case runs against a temp directory through the `dir` seam. Nothing
 * spawns an engine — a Verdict is written by hand, which is what a cached one is
 * from the cache's point of view: a number some earlier search left behind.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { JUDGE } from "./judge.ts";
import { fileFor, fold, verdictsFor } from "./verdicts.ts";

/** A Position after some Move, as the Judge is asked about it. */
const AFTER = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const OTHER = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "verdicts-"));
}

/** The tracked file's contents, or `null` for one that is not there. */
function tracked(at: string): string | null {
  const path = join(at, fileFor(JUDGE));
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function pendingIn(at: string): string[] {
  return readdirSync(at).filter((file) => file.startsWith(".pending-"));
}

test("the filename pins the engine build, the depth, the skill and the release", () => {
  const name = fileFor({ engine: "stockfish-19-lite-single.js", depth: 16, skill: 20 });

  assert.match(name, /^stockfish-19-lite-single-d16-s20-v\d+\.\d+\.\d+\.jsonl$/);
  // Two Judges are two files and never two halves of one, which is the whole of
  // what stops a cached Verdict being read as some other Judge's (ADR-0022).
  assert.notEqual(name, fileFor({ engine: "stockfish-19-lite-single.js", depth: 8, skill: 20 }));
  assert.notEqual(name, fileFor({ engine: "stockfish-19-lite-single.js", depth: 16, skill: 0 }));
});

test("a verdict kept is handed back, and a position never seen is undefined", () => {
  const at = dir();
  const verdicts = verdictsFor(JUDGE, at);

  assert.equal(verdicts.got(AFTER), undefined);
  verdicts.keep(AFTER, { best: "e7e5", value: { cp: -22 } });

  assert.deepEqual(verdicts.got(AFTER), { best: "e7e5", value: { cp: -22 } });
  assert.equal(verdicts.got(OTHER), undefined);
});

test("keeping writes a pending file and never the tracked one", () => {
  const at = dir();
  verdictsFor(JUDGE, at).keep(AFTER, { best: "e7e5", value: { cp: -22 } });

  // One writer to the tracked file, ever: a Shard appends beside it and the
  // parent folds it in when the run ends.
  assert.equal(tracked(at), null);
  assert.equal(pendingIn(at).length, 1);
});

test("fold moves the pending verdicts into the tracked file and deletes them", () => {
  const at = dir();
  verdictsFor(JUDGE, at).keep(AFTER, { best: "e7e5", value: { cp: -22 } });

  fold(JUDGE, at);

  assert.equal(pendingIn(at).length, 0);
  assert.deepEqual(JSON.parse(tracked(at)?.trim() ?? ""), {
    fen: AFTER,
    best: "e7e5",
    value: { cp: -22 },
  });

  // A second fold has nothing to fold and must not double the file.
  fold(JUDGE, at);
  assert.equal(tracked(at)?.trim().split("\n").length, 1);
});

test("a dead shard's pending file is folded in too, and duplicates are dropped", () => {
  const at = dir();
  verdictsFor(JUDGE, at).keep(AFTER, { best: "e7e5", value: { cp: -22 } });
  // Another process's pending file: one Position this one already has, and one
  // it has not. Its Verdicts are good even if its own Assessment never finished.
  writeFileSync(
    join(at, `.pending-99999-${fileFor(JUDGE)}`),
    `${JSON.stringify({ fen: AFTER, best: "e7e5", value: { cp: -22 } })}\n` +
      `${JSON.stringify({ fen: OTHER, best: "d7d5", value: { mate: 4 } })}\n`,
    "utf8",
  );

  fold(JUDGE, at);

  const lines = (tracked(at) ?? "").trim().split("\n").map((line) => JSON.parse(line) as { fen: string });
  assert.deepEqual(
    lines.map((line) => line.fen).sort(),
    [AFTER, OTHER].sort(),
  );
});

test("a verdict already in the tracked file is read back on open", () => {
  const at = dir();
  writeFileSync(
    join(at, fileFor(JUDGE)),
    `${JSON.stringify({ fen: AFTER, best: null, value: { mate: 0 } })}\n`,
    "utf8",
  );

  // `best: null` is an ordinary answer — the Position a mating Move led to —
  // and has to survive the round trip as `null` rather than as absent.
  assert.deepEqual(verdictsFor(JUDGE, at).got(AFTER), { best: null, value: { mate: 0 } });
});

test("a malformed line is refused and never skipped", () => {
  const at = dir();
  writeFileSync(join(at, fileFor(JUDGE)), "{not json\n", "utf8");

  // Skipping it would turn into searches nobody asked for, or a Verdict read
  // off a torn line. The cache is derived, so the message says to delete it.
  assert.throws(() => verdictsFor(JUDGE, at), /not a verdict.*delete the file/s);
});

test("a line missing its value is refused", () => {
  const at = dir();
  writeFileSync(join(at, fileFor(JUDGE)), `${JSON.stringify({ fen: AFTER, best: "e7e5" })}\n`, "utf8");

  assert.throws(() => verdictsFor(JUDGE, at), /not a verdict/);
});
