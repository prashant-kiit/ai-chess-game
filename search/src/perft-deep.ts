/** `npm run perft`: every published count, including the deep ones.
 *
 * A couple of minutes, which is why it is a script and not part of `npm test`.
 * Run it when `board.ts` changes, and in CI if CI has the time.
 *
 * Exits non-zero on the first mismatch, with the divide printed.
 */

import { boardFrom } from "./board.ts";
import { divideText, perft } from "./perft.ts";
import { PERFT_CASES } from "./positions.ts";

let failed = false;

for (const { name, fen, counts } of PERFT_CASES) {
  for (const [index, expected] of counts.entries()) {
    const depth = index + 1;
    const board = boardFrom(fen);

    const started = Date.now();
    const nodes = perft(board, depth);
    const ms = Date.now() - started;
    const nps = ms === 0 ? "—" : `${Math.round(nodes / (ms / 1000) / 1000)}k/s`;

    if (nodes === expected) {
      console.log(`${name} depth ${depth}: ${nodes} ok (${ms}ms, ${nps})`);
      continue;
    }

    failed = true;
    console.log(`${name} depth ${depth}: ${nodes} NOT ${expected}`);
    console.log(divideText(fen, depth));
  }
}

process.exit(failed ? 1 : 0);
