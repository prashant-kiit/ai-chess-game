/** The standard perft Positions and their published counts.
 *
 * **Written as literals with the Position named**, so a future reader can check
 * `board.ts` without a network. Taken from the Chess Programming Wiki's "Perft
 * Results" page (https://www.chessprogramming.org/Perft_Results), which is where
 * every engine's test suite takes them from.
 *
 * Shared by `perft.test.ts` (the shallow depths, in the ordinary loop) and
 * `perft-deep.ts` (`npm run perft`, a couple of minutes).
 */

/** One Position, and the number of legal **Moves** at each depth from it. The
 *  array is indexed from depth 1. */
export type PerftCase = {
  name: string;
  fen: string;
  counts: readonly number[];
  /** Depths at or below this one run with `npm test`; the rest need
   *  `npm run perft`. */
  shallow: number;
};

export const PERFT_CASES: readonly PerftCase[] = [
  {
    // The start Position.
    name: "start",
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    counts: [20, 400, 8902, 197_281, 4_865_609, 119_060_324],
    shallow: 4,
  },
  {
    // "Kiwipete" — Peter McKenzie's Position, the one that catches castling and
    // en passant bugs the start Position cannot.
    name: "kiwipete",
    fen: "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
    counts: [48, 2039, 97_862, 4_085_603, 193_690_690],
    shallow: 4,
  },
  {
    // Position 3: a pawn endgame whose promotions and en passant go deep.
    name: "position 3",
    fen: "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
    counts: [14, 191, 2812, 43_238, 674_624, 11_030_083],
    shallow: 5,
  },
  {
    // Position 4: promotions under check, from both sides.
    name: "position 4",
    fen: "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
    counts: [6, 264, 9467, 422_333, 15_833_292],
    shallow: 4,
  },
  {
    // Position 4 mirrored. The same counts, which is what catches a generator
    // that is right for White and wrong for Black.
    name: "position 4 mirrored",
    fen: "r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1",
    counts: [6, 264, 9467, 422_333, 15_833_292],
    shallow: 4,
  },
  {
    // Position 5, from Steven Edwards: a Position where a wrong castling right
    // shows up at depth 3.
    name: "position 5",
    fen: "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8",
    counts: [44, 1486, 62_379, 2_103_487, 89_941_194],
    shallow: 4,
  },
  {
    // Position 6, an "alternative" Position from the same page: a quiet
    // middlegame with everything on the board.
    name: "position 6",
    fen: "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
    counts: [46, 2079, 89_890, 3_894_594, 164_075_551],
    shallow: 4,
  },
];
