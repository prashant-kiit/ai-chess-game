# search

This repo's own chess program: a board, a move generator verified against
published perft counts, and an alpha-beta **Search** that answers a **Position**
with a **Shortlist**.

It is **not** a **Decider** and it never chooses
([ADR-0015](../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)). It
says which **Moves** it could not separate — every Move within 50 centipawns of
its best, at most five, ordered best first — and something else picks one:
`bot/src/decider/search.ts` plays the head, and `bot/src/decider/guided.ts` shows
the lines to an LLM and plays the Move it names. Both ask through
`bot/src/decider/searching.ts`, which is the one module in `bot/` that imports
this package.

It owns no browser, no network and no Playwright, it depends on nothing in npm
but `typescript`, `tsx` and `@types/node`, and it survives `rm -rf bot/`.

## Why its own board

`chess.js` allocates an object per generated Move and keys squares by string.
This one is a flat 0x88 array with make/unmake, a packed integer per Move and
nothing allocated in the hot path, which is one to two orders of magnitude
faster — four or five plies at the same budget, worth more than every
move-ordering heuristic and evaluation term in the feature put together
([ADR-0016](../docs/adr/0016-own-move-generation-not-chess-js.md)).

The price is that the rules in here are this repo's to get right, and the price
is paid with perft.

## What is in it

| | |
| --- | --- |
| `pieces.ts`, `move.ts` | what a piece, a square and a **Move** are, as numbers |
| `board.ts` | the board: FEN both ways, `make`/`unmake`, legal move generation |
| `perft.ts`, `positions.ts` | node counts per depth, and the published figures to check them against |
| `nnue.ts`, `nets/` | the learned **Evaluation**: the `LCNNUE01` reader, the encoder, and the incremental first layer |
| `evaluation.ts` | what a leaf node is worth, and the bound that keeps it from reading as a mate |
| `ordering.ts` | the principal variation, static exchange, killers, history, counter-moves |
| `search.ts` | iterative deepening alpha-beta with quiescence, and the cut |
| `worker.ts`, `worker-entry.mjs` | the same Search on a worker thread, for a caller with an event loop to keep |

## Commands

```sh
npm test          # the suite, perft's shallow depths included — a couple of seconds
npm run perft     # every published perft count, the deep ones too — about a minute
npm run bench     # nodes per second and the depth reached at a 2M-node budget
npm run typecheck
```

`npm run perft` is the one that matters after any change to `board.ts`. Every
count must match **exactly** — not close.

## What it is not

No neural network, no opening book, no tablebase, no transposition table beyond
move ordering, no pondering and no threads beyond the one shell. How much it may
search is always set by whoever asks
([ADR-0019](../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)), and
it has no strength dial of its own.
