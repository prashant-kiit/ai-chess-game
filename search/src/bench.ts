/** `npm run bench`: how fast the **Search** is, and how deep it gets.
 *
 * Nodes per second is the number every later decision rests on — four plies is
 * worth more than every evaluation term in the spec put together
 * ([ADR-0016](../../docs/adr/0016-own-move-generation-not-chess-js.md)) — so it
 * is measured rather than assumed, and the depth reached at the **Assessment**
 * budget is what the first gate is argued from.
 */

import { type Counters, START_POSITION, searchCounted } from "./search.ts";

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
  const { shortlist, counters } = searchCounted(fen, { nodes: NODES });
  const ms = Date.now() - started;
  const nps = Math.round(shortlist.nodes / (ms / 1000));
  const quiescence = Math.round((counters.qnodes / Math.max(counters.nodes, 1)) * 100);

  console.log(
    `${name}: depth ${shortlist.depth}, ${shortlist.nodes} nodes in ${ms}ms (${nps} nodes/s), ` +
      `${counters.qnodes} in quiescence (${quiescence}%)`,
  );
  // What each ply cost, and the effective branching factor: this iteration's
  // own nodes over the previous iteration's own nodes. **Marginal over
  // marginal** — dividing by the cumulative count instead would mix two
  // denominators and understate every ratio. A well-ordered alpha-beta search
  // is single digits where the generator's own branching factor is near 35.
  console.log(`  ${branching(counters)}`);
  console.log(`  ${shortlist.moves.map((move) => `${move.san} ${JSON.stringify(move.score)}`).join(", ")}`);
}

/** Each completed iteration's own cost, and that over the previous
 *  iteration's own cost — the effective branching factor.
 *
 * `Counters.iterations` records the running total at the end of each
 * iteration, so a single iteration's own cost is the difference between
 * consecutive entries, and the ratio is of two such differences.
 */
function branching(counters: Counters): string {
  const spent = counters.iterations.map(
    (iteration, index) => iteration.nodes - (counters.iterations[index - 1]?.nodes ?? 0),
  );

  return counters.iterations
    .map((iteration, index) => {
      const before = spent[index - 1] ?? 0;
      const own = spent[index] ?? 0;
      const ebf = index === 0 || before === 0 ? null : own / before;
      return `d${iteration.depth} ${own}${ebf === null ? "" : ` (x${ebf.toFixed(1)})`}`;
    })
    .join("  ");
}
