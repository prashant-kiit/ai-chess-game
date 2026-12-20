# An Assessment may be sharded, and a sharded one measures no latency

`main-800` is 800 **Positions**, and the bench walks them one at a time: one ask
of the **Decider**, then one **Judge** search at depth 16, then the next
Position. An Assessment is tens of minutes, and the comparison it feeds — two
Deciders, paired, over the same Suite — needs two of them.

So an Assessment may be cut into **Shards**: `make assess SHARDS=8` runs eight
processes over one Suite, strided, each writing its own `rows.<i>.jsonl` into one
results directory. The parent spawns them, waits, reads every row back and writes
the one `summary.md`. `SHARDS=1` is the single process this always was, down to
the file it writes. It is one **Assessment** either way — the same Decider over
the same Suite, which is what the word means — and nothing ever compares two
Shards.

**A sharded Assessment reports no latency.** Eight `search` processes compete for
the same cores, so `medianLatencyMs` would describe the contention and not the
Decider. `assess.ts` has said so since it was written, and the answer is the one
`compare.ts` already takes to a difference the numbers do not establish: the
summary prints `—` rather than a caveated number, because a caveat printed under
a number is read as a number. Every row keeps its own `latencyMs` — it is still
what that ask took — and the provenance records the Shard count, so nobody reads
an eight-Shard Assessment's silence as a one-Shard Assessment's number.

**A Shard count must change nothing else, and once it did.** Positions are
independent, so eight Shards are the same 800 asks in a different order — unless
the Decider carries state from one Position to the next, and the `stockfish` one
did: `GameEngine` started a new game only when the FEN's fullmove number rose,
which within a **Game** is correct and over a **Suite** fires on roughly half the
Positions arbitrarily, carrying a transposition table across unrelated Positions
the rest of the time. Striding changed which Positions shared one, so the same
Assessment of `main`'s first forty Positions scored `acpl` 8.8 in one process and
5.7 across eight, reproducibly. An Assessment is therefore one `ucinewgame` per
Position — exactly the rule `judge.ts` already holds, for exactly this reason —
and a Game keeps the rule it was written for. Every Shard count now scores 5.2 on
those Positions, and that third number is the honest one: the first two were each
a measurement of which Positions happened to precede which.

The **Oracle** reports `—` whatever the Shard count. Its `decider.move()` is
several Judge searches, so its latency was never a claim about a chooser
thinking, and once the Judge has a cache (ADR-0022) the number is a cache-hit
rate.

## Considered Options

- **Concurrency inside one process** — several Positions in flight against one
  Judge and one Decider. Rejected because it ruins the same metric for less: the
  Decider under assessment may be an Ollama serving four sequences at once, and
  the single-waiter `Engine` would need a queue, which is the plumbing
  `engine.ts` exists without.
- **Contiguous slices rather than strided.** Rejected on a fact about the Suite
  rather than taste: `build.ts` assembles one as `[...kept.w, ...kept.b]`, so
  Positions 0–399 of `main-800` are all White to move. Shard 0 of a contiguous
  split is 100 Positions of one **Colour**, and a Shard that dies leaves a
  colour-skewed hole. Strided Shards are balanced for free.
- **A Makefile fan-out** with `&` and `wait`. Rejected because something has to
  own the barrier: a shell cannot write the summary after the last Shard, name
  which Shard died, or keep the exit code honest.
- **Resuming a dead Shard**, or summarising what arrived. Rejected as the thing
  this harness refuses everywhere else — a mean over "the Positions that
  finished" has a denominator nobody chose. A Shard exiting non-zero means no
  `summary.md`, a non-zero exit and one line naming the Shard. The rows stay on
  disk, and a re-run is a re-run.

## Consequences

- **The `stockfish` Decider's numbers moved once.** Any `acpl` recorded against
  it before this change measured a transposition table as much as a **Position**,
  so a comparison that spans the change is not one. The `search`, `guided` and
  `oracle` Deciders are unaffected: `Searcher` is built per search and clears its
  ordering, and a Judge was already `ucinewgame` per Position.
- A Decider added later that keeps state between **Moves** has to say so in its
  `Setting`, or sharding will silently measure the state. That is now a thing
  `deciderFrom` hands every Decider and not a thing one Decider remembers.
- `medianLatencyMs` is absent from files whose rows plainly carry `latencyMs`.
  That is the decision above and not a bug, which is the sentence this ADR exists
  to be.
- Latency is now measurable only at `SHARDS=1`, so an Assessment run for latency
  and an Assessment run for `acpl` are two different runs.
- `compare.ts` is untouched: it pairs by `row.index` and never by file order, so
  rows arriving in eight files in no particular order cost it nothing.
