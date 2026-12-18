/** Perft: the shallow depths, in the ordinary test loop.
 *
 * The deep ones — start depth 6, Kiwipete depth 5, Position 3 depth 6 and the
 * rest — are `npm run perft`, which takes a couple of minutes and is not
 * something to pay on every save.
 *
 * **Exactly, never close.** A count one off is a rule this package has wrong,
 * and the whole feature's numbers rest on it
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Board } from "./board.ts";
import { divideText, perft } from "./perft.ts";
import { PERFT_CASES } from "./positions.ts";

describe("perft", () => {
  for (const { name, fen, counts, shallow } of PERFT_CASES) {
    describe(name, () => {
      it("round-trips its FEN", () => {
        const board = new Board();
        board.setFen(fen);
        assert.equal(board.fen(), fen);
      });

      for (let depth = 1; depth <= shallow; depth++) {
        const expected = counts[depth - 1];
        it(`counts ${expected} at depth ${depth}`, () => {
          const board = new Board();
          board.setFen(fen);
          const nodes = perft(board, depth);
          assert.equal(
            nodes,
            expected,
            // The divide, so a mismatch names the first Move to look at rather
            // than being a day of bisecting by hand.
            `${name} depth ${depth}: ${nodes} not ${expected}\n${divideText(fen, depth)}`,
          );
        });
      }
    });
  }
});
