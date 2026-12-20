/** The **Search**, on **Positions** with one answer.
 *
 * Not "it found a good Move" — a test that asserts a search likes what the
 * author likes passes for the wrong reasons for ever. Every Position in here
 * has a forced answer, or an answer that is only wrong if a specific part is
 * missing: the recapture one fails without quiescence, the fifty-move one
 * fails without the draw rules, and the budget ones fail if the search runs on
 * past what it was given.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { search, searchCounted, searchToDepth } from "./search.ts";

/** A quiet-ish middlegame with captures available — the position `bench.ts`
 *  uses, so the counters here and the numbers in `.scratch/stronger-search/`
 *  are about the same search. */
const MIDDLEGAME = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10";

/** Enough nodes to settle every Position here, and few enough that the suite
 *  stays in the ordinary loop. */
const NODES = { nodes: 200_000 } as const;

describe("mate", () => {
  it("finds mate in one, and shortlists it alone", () => {
    // Back rank: the Rook is the only piece that can reach the eighth.
    const shortlist = search("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", NODES);
    assert.equal(shortlist.moves.length, 1);
    assert.equal(shortlist.moves[0]?.uci, "a1a8");
    assert.deepEqual(shortlist.moves[0]?.score, { mate: 1 });
  });

  it("finds mate in one at depth 3, and mate in two at depth 5", () => {
    // Asked by depth rather than by budget, which is what the issue asks for.
    // Both come back sooner than the depth allowed, because iterative deepening
    // stops as soon as a forced mate is found — there is nothing deeper to
    // learn — so the `depth` reported is the iteration that found it.
    const one = searchToDepth("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", 3);
    assert.deepEqual(one.moves[0]?.score, { mate: 1 });
    assert.equal(one.depth, 1);

    const two = searchToDepth("5k2/8/4K3/8/8/8/8/R7 w - - 0 1", 5);
    assert.deepEqual(two.moves[0]?.score, { mate: 2 });
    assert.equal(two.depth, 3);
  });

  it("finds mate in two", () => {
    // King and Rook against a bare King: 1.Rg1 is the waiting Move, and the
    // King must step into the mate.
    const shortlist = search("5k2/8/4K3/8/8/8/8/R7 w - - 0 1", NODES);
    assert.deepEqual(shortlist.moves[0]?.score, { mate: 2 });
    assert.equal(shortlist.moves[0]?.line.length, 3);
  });

  it("answers with nothing at all when the side to move is mated", () => {
    // Fool's mate, from White's side of it. The same contract as stalemate: a
    // Shortlist is never empty except where there is no legal Move to put in
    // it, and the Bot never asks in such a Position.
    const shortlist = search("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", NODES);
    assert.deepEqual(shortlist.moves, []);
  });
});

describe("captures", () => {
  it("takes a hanging Queen", () => {
    const shortlist = search("4k3/8/8/3q4/8/8/8/3QK3 w - - 0 1", NODES);
    assert.equal(shortlist.moves[0]?.uci, "d1d5");
  });

  it("leaves a Queen alone when taking it loses to a recapture", () => {
    // The pawn on d5 is defended by the one on c6. **This is the test
    // quiescence exists for**: at a fixed depth the search counts the pawn and
    // never sees `cxd5`.
    const shortlist = search("4k3/8/2p5/3p4/8/8/8/3QK3 w - - 0 1", NODES);
    assert.ok(
      shortlist.moves.every((move) => move.uci !== "d1d5"),
      `Qxd5 should not be shortlisted: ${shortlist.moves.map((m) => m.san).join(" ")}`,
    );
  });
});

describe("draws", () => {
  it("scores a stalemate 0 and not as a loss", () => {
    // Every Move White has leads to stalemate or to the pawn being taken, so
    // the whole Position is a draw — and a stalemate read as a loss would make
    // these scores several hundred centipawns apart.
    const shortlist = search("k7/P7/K7/8/8/8/8/8 w - - 0 1", NODES);
    assert.deepEqual(shortlist.moves[0]?.score, { cp: 0 });
  });

  it("answers with nothing at all when the side to move is stalemated", () => {
    // The one case a Shortlist cannot be non-empty in. The Bot never asks here
    // — it does not ask when there is nothing to choose from — so this is said
    // rather than guessed at.
    const shortlist = search("8/8/8/8/8/5kq1/8/7K w - - 0 1", NODES);
    assert.deepEqual(shortlist.moves, []);
  });

  it("sees the fifty-move rule", () => {
    // A Rook up, and the clock at 99: every Move draws, so every score is 0.
    // The same Position with the clock at 0 is worth over five pawns.
    const drawn = search("8/8/4k3/8/8/4K3/7R/8 w - - 99 60", NODES);
    assert.deepEqual(drawn.moves[0]?.score, { cp: 0 });

    const won = search("8/8/4k3/8/8/4K3/7R/8 w - - 0 60", NODES);
    const score = won.moves[0]?.score ?? { cp: 0 };
    assert.ok("cp" in score && score.cp > 300, `expected a Rook's worth, got ${JSON.stringify(score)}`);
  });
});

describe("the Shortlist", () => {
  it("is a single Move where the window holds one", () => {
    const shortlist = search("4k3/8/8/3q4/8/8/8/3QK3 w - - 0 1", NODES);
    assert.equal(shortlist.moves.length, 1);
  });

  it("is never empty in a Position with a legal Move", () => {
    const positions = [
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
      "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
      "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10",
      // In check: the generator has to answer with evasions and nothing else.
      "4k3/4q3/8/8/8/8/8/4K3 w - - 0 1",
    ];

    for (const fen of positions) {
      const shortlist = search(fen, { nodes: 20_000 });
      assert.ok(shortlist.moves.length >= 1, `empty Shortlist for ${fen}`);
      assert.ok(shortlist.moves.length <= 5, `Shortlist longer than the cap for ${fen}`);
    }
  });

  it("holds at most five Moves, ordered best first", () => {
    const shortlist = search("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", NODES);
    assert.ok(shortlist.moves.length <= 5);

    const scores = shortlist.moves.map((move) => ("cp" in move.score ? move.score.cp : 30_000));
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
    // Everything in it is within the 50-centipawn window of the best.
    const best = scores[0] ?? 0;
    assert.ok(scores.every((score) => best - score <= 50));
  });

  it("says the line in SAN, this Move first", () => {
    const shortlist = search("4k3/8/8/3q4/8/8/8/3QK3 w - - 0 1", NODES);
    assert.equal(shortlist.moves[0]?.san, "Qxd5");
    assert.equal(shortlist.moves[0]?.line[0], "Qxd5");
  });
});

describe("the budget", () => {
  it("respects a node budget, within the interval it checks on", () => {
    const shortlist = search("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", {
      nodes: 50_000,
    });
    // The budget is looked at every few thousand nodes rather than every node,
    // so the overshoot is bounded and not zero.
    assert.ok(shortlist.nodes <= 50_000 + 4096, `spent ${shortlist.nodes}`);
    assert.ok(shortlist.nodes > 10_000, `spent only ${shortlist.nodes}`);
  });

  it("returns in roughly the time an ms budget asked for", () => {
    const started = Date.now();
    const shortlist = search("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", {
      ms: 500,
    });
    const took = Date.now() - started;
    assert.ok(took < 3_000, `took ${took}ms for a 500ms budget`);
    assert.ok(shortlist.moves.length >= 1);
  });

  it("answers even on a budget too small to finish depth 1", () => {
    const shortlist = search("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", {
      nodes: 1,
    });
    assert.ok(shortlist.moves.length >= 1);
  });
});

describe("determinism", () => {
  it("gives the same Shortlist twice at the same node budget", () => {
    const fen = "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10";
    const first = search(fen, { nodes: 100_000 });
    const second = search(fen, { nodes: 100_000 });
    assert.deepEqual(second, first);
  });
});

describe("the history", () => {
  it("is optional, and the Search answers the same without it", () => {
    const fen = "rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2";
    const history = ["g1f3", "g8f6"];
    assert.deepEqual(search(fen, { nodes: 50_000 }, history).moves, search(fen, { nodes: 50_000 }).moves);
  });

  it("is discarded when it does not replay into the Position", () => {
    // A history from a different **Game** entirely. Dropped rather than
    // trusted: a wrong history is worse than none, because repetition and the
    // fifty-move rule are computed confidently from it.
    const fen = "rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2";
    const wrong = ["e2e4", "e7e5", "d2d4"];
    assert.deepEqual(search(fen, { nodes: 50_000 }, wrong).moves, search(fen, { nodes: 50_000 }).moves);
  });
});

describe("the counters", () => {
  it("counts quiescence nodes as a subset of all nodes", () => {
    const { shortlist, counters } = searchCounted(MIDDLEGAME, { nodes: 100_000 });

    assert.equal(counters.nodes, shortlist.nodes, "the counters and the shortlist count one search");
    assert.ok(counters.qnodes > 0, "a middlegame position has captures to resolve");
    assert.ok(
      counters.qnodes < counters.nodes,
      `${counters.qnodes} quiescence nodes of ${counters.nodes} should be a subset`,
    );
  });

  it("records only completed iterations, deepest last", () => {
    const { shortlist, counters } = searchCounted(MIDDLEGAME, { nodes: 100_000 });

    assert.equal(counters.iterations.at(-1)?.depth, shortlist.depth);
    // Monotonic: a later iteration has spent everything an earlier one did.
    for (let i = 1; i < counters.iterations.length; i++) {
      assert.ok((counters.iterations[i]?.nodes ?? 0) > (counters.iterations[i - 1]?.nodes ?? 0));
    }
  });
});
