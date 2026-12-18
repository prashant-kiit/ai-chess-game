/** `npm run bench`: how fast the **Search** is, and how deep it gets.
 *
 * Nodes per second is the number every later decision rests on — four plies is
 * worth more than every evaluation term in the spec put together
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)) — so it
 * is measured rather than assumed, and the depth reached at the **Assessment**
 * budget is what the first gate is argued from.
 */

import { START_POSITION, search } from "./search.ts";

/** The budget an **Assessment** gives, fixed in `bot/src/decider/search.ts`.
 *  Repeated here as a number and not imported: `search/` depends on nothing. */
const NODES = Number(process.argv[2] ?? 2_000_000);

const positions: readonly (readonly [string, string])[] = [
  ["start", START_POSITION],
  ["kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"],
  ["middlegame", "r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10"],
  ["endgame", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"],
];

for (const [name, fen] of positions) {
  const started = Date.now();
  const shortlist = search(fen, { nodes: NODES });
  const ms = Date.now() - started;
  const nps = Math.round(shortlist.nodes / (ms / 1000));

  console.log(
    `${name}: depth ${shortlist.depth}, ${shortlist.nodes} nodes in ${ms}ms (${nps} nodes/s)`,
  );
  console.log(`  ${shortlist.moves.map((move) => `${move.san} ${JSON.stringify(move.score)}`).join(", ")}`);
}
