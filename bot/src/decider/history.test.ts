/** The reconstruction, and the ways it loses the thread.
 *
 * **The Positions here are the ones a Decider actually sees**: one per **Turn**
 * of its own, which is two plies apart — its own **Move** and the **Opponent**'s
 * reply — because `choiceFrom` answers `null` for a Position that is not ours to
 * move. Feeding it every ply instead would be a test of something no Bot does,
 * and would pass while the real thing desynced on every Turn.
 *
 * The important half is the second: a history that is quietly wrong is worse
 * than no history at all, because the fifty-move rule and threefold repetition
 * are computed confidently from it
 * ([ADR-0017](../../../docs/adr/0017-the-move-history-is-reconstructed-from-painted-positions.md)).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { MoveHistory } from "./history.ts";
import { afterMove } from "./rules.ts";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Every Position a Game of these Moves passes through, the start Position
 *  first. Built with `rules.ts`, which is also what the reconstruction uses — so
 *  this does not prove the two libraries agree, only that the reconstruction
 *  can read what a server paints. The server's own FEN is `make bot-login`'s to
 *  prove. */
function plies(moves: readonly string[]): string[] {
  const positions = [START];
  let fen = START;
  for (const uci of moves) {
    fen = afterMove(fen, uci);
    positions.push(fen);
  }
  return positions;
}

/** Just the Positions one side is asked about: every other ply, which is what
 *  a Decider is handed. */
function turnsOf(moves: readonly string[], own: "white" | "black"): string[] {
  return plies(moves).filter((_, ply) => ply % 2 === (own === "white" ? 0 : 1));
}

const GAME = ["e2e4", "c7c5", "g1f3", "d7d6", "d2d4", "c5d4", "f3d4", "g8f6", "b1c3", "a7a6"];

test("a White Bot's Turns reconstruct every Move, its own included", () => {
  const history = new MoveHistory();

  for (const [turn, position] of turnsOf(GAME, "white").entries()) {
    assert.deepEqual(history.observe(position), GAME.slice(0, turn * 2));
  }
  assert.match(history.rate(), /^0 desyncs in /);
});

test("a Black Bot is first asked one Move in, and is rooted at the start anyway", () => {
  const history = new MoveHistory();
  const turns = turnsOf(GAME, "black");

  // The first thing it ever sees is the Position after `1. e4`.
  assert.deepEqual(history.observe(turns[0] ?? START), ["e2e4"]);
  assert.deepEqual(history.observe(turns[1] ?? START), GAME.slice(0, 3));
  assert.match(history.rate(), /^0 desyncs in /);
});

test("the same Position twice is a Bot asked twice, not a Move played twice", () => {
  // What a **Move** the server refused looks like from in here: the Turn comes
  // round again on a board that has not changed.
  const history = new MoveHistory();
  const turns = turnsOf(GAME, "white");

  history.observe(turns[0] ?? START);
  assert.deepEqual(history.observe(turns[1] ?? START), GAME.slice(0, 2));
  assert.deepEqual(history.observe(turns[1] ?? START), GAME.slice(0, 2));
});

test("a skipped Turn resets rather than guessing four Moves", () => {
  const history = new MoveHistory();
  const turns = turnsOf(GAME, "white");

  history.observe(turns[0] ?? START);
  assert.deepEqual(history.observe(turns[1] ?? START), GAME.slice(0, 2));
  // Two Turns at once: a paint the Bot never saw.
  assert.equal(history.observe(turns[3] ?? START), undefined);
  assert.match(history.rate(), /^1 desync in 3 turns$/);
});

test("a Position from a different Game entirely resets, rather than throwing", () => {
  const history = new MoveHistory();
  history.observe(START);
  assert.equal(
    history.observe("r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10"),
    undefined,
  );
});

test("a Position no library will even load resets, rather than throwing", () => {
  const history = new MoveHistory();
  history.observe(START);
  assert.equal(history.observe("not a position at all"), undefined);
});

test("a Bot joining a Game in progress has no history to offer", () => {
  // Not an error and not rare: it is what `make bot-resume` does every time.
  const history = new MoveHistory();
  assert.equal(
    history.observe("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"),
    undefined,
  );
});

test("a second Game in one run is as good as the first, and is not a desync", () => {
  const history = new MoveHistory();
  for (const position of turnsOf(GAME, "white").slice(0, 3)) history.observe(position);

  // The board paints the start Position again: a Game that began again.
  assert.deepEqual(history.observe(START), []);
  assert.deepEqual(history.observe(turnsOf(["d2d4", "g8f6"], "white")[1] ?? START), [
    "d2d4",
    "g8f6",
  ]);
  assert.match(history.rate(), /^0 desyncs in /);
});

test("a desync is permanent for that Game, because a partial history cannot be checked", () => {
  // `search()` replays what it is given from the start Position to check it, so
  // a history whose first Move is not the Game's first Move is not offered at
  // all — and the Search runs without repetition knowledge rather than with
  // knowledge nothing can verify.
  const history = new MoveHistory();
  const turns = turnsOf(GAME, "white");

  history.observe(turns[2] ?? START);
  assert.equal(history.observe(turns[3] ?? START), undefined);
  assert.equal(history.observe(turns[4] ?? START), undefined);
});

test("an en passant square the server writes differently is not a desync", () => {
  // The server writes the en passant square only when an en passant capture is
  // legal; `chess.js` writes it after every double push. Both are correct, and
  // comparing that field would make a desync out of `1. e4`.
  const history = new MoveHistory();
  history.observe(START);
  assert.deepEqual(
    history.observe("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"),
    ["e2e4", "c7c5"],
  );
});
