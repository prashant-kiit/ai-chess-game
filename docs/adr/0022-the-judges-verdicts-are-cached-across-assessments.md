# The Judge's Verdicts are cached across Assessments

A **Judge** search at depth 16 is the bench's whole cost: one per Position where
the **Decider** did not play the best **Move**, one more per override for
`headCost`, and several per Position inside the **Oracle**, which consults a
Judge to choose. Across repeated **Assessments** of the same **Suite** those
searches repeat — different Deciders agree on most Positions, and a second
Assessment of one Decider re-searches nearly everything the first did.

So a Judge's **Verdicts** are cached on disk and reused. The cache is tracked, in
`bot/eval/verdicts/`, one file per Judge, and the Judge's identity is the
filename — engine build, depth, skill and the resolved `stockfish` package
version — so each line carries only a Position and its Verdict. A new Judge
starts a new file rather than mixing with the old one, and a stale cache is
deleted with `rm`.

**A cache inside the one component that exists to make Assessments comparable
wants justifying.** The justification is that a Verdict belongs to the Judge that
gave it: reusing one where the Judge is known to be the same is not an
approximation of a fresh search, it is the same number. The whole risk lives in
"known to be the same", so that is what the key is for — and why `stockfish` is
now pinned to an exact version instead of `^19.0.2`. A range can put a different
search behind the same filename on the next `npm install`, and a tracked cache
would then serve one build's Verdicts to another build's Assessment, silently,
which is the failure the Suite hash exists to prevent one file over.

The **Oracle** and `build-suite` read the same cache. The Oracle gains most — its
second Assessment is nearly free — and a Suite rebuilt after a filter change
re-searches only the candidates it has not seen.

## Considered Options

- **Not caching, and buying the time with Shards instead** (ADR-0021). Rejected
  because the two buy different things: Shards cut one Assessment's wall time by
  spending cores, and the cache makes the *second* Assessment cheap. The Oracle
  is the case neither alone solves well.
- **An untracked cache.** The ordinary choice for derived data, and it keeps the
  engine-build hazard local to whoever created it. Rejected because the value is
  in sharing it — the Suite file already tracks its cached Verdicts for exactly
  this reason — and a few thousand short lines is a file worth tracking.
- **Keying on the engine filename alone**, as `JUDGE.engine` does. Rejected
  above: `stockfish-19-lite-single.js` names a file, not a build.
- **Recording cache hits in the provenance, and refusing to compare a cached
  Assessment against an uncached one.** Rejected because there is nothing to
  refuse: a reused Verdict is the same Verdict, and a check here would imply the
  numbers are suspect — the caveat-shaped thing `compare.ts` was built to avoid.
  If the key is ever wrong, this is not where it should be caught.
- **One cache file written by every Shard.** Rejected to avoid the interleaving
  question for a gain near zero: Shards hold disjoint Positions, so two collide
  only where different Positions lead to the same Position after a Move. Each
  Shard appends its misses to its own pending file and the parent folds them in,
  so the tracked file has one writer, ever. A dead Shard's pending file is folded
  in too — its Verdicts are good even though its Assessment is not.

## Consequences

- `stockfish` is pinned exactly in `bot/package.json`. Upgrading it is now a
  deliberate act that starts a new cache file and, because the engine build is
  recorded inside a Suite, a new Suite under a new name.
- An Assessment's wall time now depends on what has been run before it, which is
  the point, and its numbers do not, which is the condition.
- Nothing in `summary.md` says whether a Verdict was cached, and `compare.ts` is
  unchanged.
