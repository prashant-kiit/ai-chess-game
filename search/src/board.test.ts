/** The board itself: FEN both ways, and `unmake` putting back what `make`
 *  destroyed.
 *
 * Perft proves the generator. This proves the things perft would only catch
 * indirectly, in the places a search depends on them: the halfmove clock the
 * fifty-move rule reads, the repetition count, and the en passant square that
 * is set for exactly one Move.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Board, boardFrom } from "./board.ts";
import { isUci } from "./move.ts";

/** Play a Move named in UCI, or fail. Only the generator knows a Move's flags,
 *  so a Move is found among the generated ones and never built by hand. */
function play(board: Board, uci: string): void {
  const moves: number[] = [];
  board.moves(moves);
  const move = moves.find((candidate) => isUci(candidate, uci));
  assert.ok(move !== undefined, `${uci} is not legal in ${board.fen()}`);
  board.make(move);
}

describe("fen", () => {
  it("round-trips an en passant square", () => {
    const fen = "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3";
    assert.equal(boardFrom(fen).fen(), fen);
  });

  it("round-trips a Position with no castling rights", () => {
    const fen = "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1";
    assert.equal(boardFrom(fen).fen(), fen);
  });

  it("refuses something that is not a FEN", () => {
    assert.throws(() => boardFrom("not a position"));
  });
});

describe("make and unmake", () => {
  it("restores the Position exactly, over a whole opening", () => {
    const board = boardFrom("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    const fens = [board.fen()];

    for (const uci of ["e2e4", "c7c5", "g1f3", "d7d6", "f1b5", "c8d7", "b5d7", "d8d7", "e1g1"]) {
      play(board, uci);
      fens.push(board.fen());
    }

    // Back out again: every Position on the way must be the one it was.
    for (let i = fens.length - 1; i > 0; i--) {
      assert.equal(board.fen(), fens[i]);
      board.unmake();
    }
    assert.equal(board.fen(), fens[0]);
  });

  it("restores a captured piece, the rights and the clock", () => {
    // Black to move, both sides still able to castle either way.
    const fen = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1";
    const board = boardFrom(fen);
    play(board, "e1g1");
    assert.equal(board.fen(), "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R4RK1 b kq - 1 1");
    board.unmake();
    assert.equal(board.fen(), fen);
  });

  it("restores the pawn an en passant capture took", () => {
    const fen = "rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3";
    const board = boardFrom(fen);
    play(board, "e5d6");
    assert.equal(board.fen(), "rnbqkbnr/ppp1pppp/3P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3");
    board.unmake();
    assert.equal(board.fen(), fen);
  });
});

describe("the halfmove clock", () => {
  it("resets on a pawn Move and counts up otherwise", () => {
    const board = boardFrom("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    play(board, "g1f3");
    assert.equal(board.halfmove, 1);
    play(board, "g8f6");
    assert.equal(board.halfmove, 2);
    play(board, "e2e4");
    assert.equal(board.halfmove, 0);
  });
});

describe("repetition", () => {
  it("counts a Position reached three times", () => {
    const board = boardFrom("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    play(board, "g1f3");
    play(board, "g8f6");
    assert.equal(board.repetitions(), 1);

    // Knights out and back, twice: the start Position with both knights home
    // appears three times in all.
    for (const uci of ["f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"]) play(board, uci);
    assert.equal(board.repetitions(), 3);
  });

  it("sees nothing when the repetition is older than the root and no history was given", () => {
    // The same Position, handed in cold: an **Assessment** gets no history, so
    // the Search runs without repetition knowledge rather than with false
    // knowledge.
    const board = boardFrom("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 8 5");
    assert.equal(board.repetitions(), 1);
  });
});

describe("insufficient material", () => {
  it("is a draw with a bare King each, and with one minor", () => {
    assert.equal(boardFrom("8/8/4k3/8/8/3K4/8/8 w - - 0 1").insufficientMaterial(), true);
    assert.equal(boardFrom("8/8/4k3/8/8/3K1N2/8/8 w - - 0 1").insufficientMaterial(), true);
  });

  it("is not a draw with a pawn or a rook on the board", () => {
    assert.equal(boardFrom("8/8/4k3/8/8/3K1P2/8/8 w - - 0 1").insufficientMaterial(), false);
    assert.equal(boardFrom("8/8/4k3/8/8/3K1R2/8/8 w - - 0 1").insufficientMaterial(), false);
  });
});
