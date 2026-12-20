# The Evaluation is learned and not written

A leaf node's **Evaluation** is now computed from trained weights, read from a
committed file — `search/nets/nnue_full_h512.bin`, an `LCNNUE01` net — and not
from the 476 lines of material, piece-square tables, mobility, king safety and
pawn structure that `search (2M nodes, v2)` was assessed with. Those are deleted. The net scored **−16.8 cp per Position
over `main-800`, 95% interval −21.6 – −11.7** against them — 33.8 cp of mean
**Cost** down to 17.0, blunders 1.5% to 0.8%, top-1 agreement with the **Judge**
43.1% to 59.6%. It is the largest measured improvement this repo has made to the
**Search**, by a factor of three over the next one.

It is written after the measurement and not before. The rule it had to clear was
pre-registered in `.scratch/nnue-evaluation/issues/05-the-paired-comparison.md`
— *beat `v2` by more than the Suite's ±3.5 cp resolution, or it is a bug and not
a tie* — and the interval's near bound cleared it by better than threefold, so
none of the fallback readings in that issue were needed.

Both **Evaluations** existed side by side for exactly one release, which is what
made the paired comparison possible at all, and the commit that records the
result is the commit that deletes the hand-written one. **A permanent fallback
is a permanent ambiguity about which player was assessed**, which is the whole
of what [ADR-0019](0019-the-search-spends-nodes-and-never-the-clock.md) exists
to prevent; Stockfish deleted its own classical evaluation in v16 for the same
reason, once the net won everywhere.

**What is lost is real.** Mobility, king safety and pawn structure are the only
other measured result this repo has from a change to the Search — **−4.9 cp, 95%
interval −8.8 – −1.0** — and three of its four terms were individually
unresolvable at this Suite size and kept anyway, on an argument that
`evaluate.ts`'s docstring was the record of. That docstring goes with the file.
The three point estimates it carried (mobility −2.8 cp, pawn structure −1.9,
king safety −1.1) are preserved in `searching.ts`'s version table and in
`.scratch/stronger-search/`, and nothing else of it survives.

## Considered Options

- **Keep both permanently, behind a name or a key.** Rejected for ADR-0019's
  reason, which is the same reason there is no key for the node count: a run's
  strength has to stay reportable as the **Decider**'s name alone. Two
  Evaluations under one name are two players, and every past **Assessment**
  would be silently compared against whichever happened to be in force. A key
  per Evaluation would make that visible and would still make strength a
  setting of the run, which ADR-0019 refuses outright — so the two arms of the
  comparison were run as two source states rather than as a flag, following
  `.scratch/stronger-search/`'s precedent.
- **A Stockfish `nn-*.nnue` net.** The strongest nets in existence, freely
  downloadable, and the obvious thing to reach for. Rejected on **licence**:
  Stockfish's nets are GPLv3 and this repo is MIT, and a GPLv3 weight file
  vendored into an MIT repo relicenses the repo. This was not a close call and
  it is the single constraint that decided which net is in the tree — see
  `search/nets/README.md`. ChessAI4F's `LCNNUE01` net is the one candidate
  found that licenses its **weights** MIT, and its `LICENSE.ChessAI4F` travels
  beside the bytes because MIT requires the notice to.
- **Train our own net.** No licence question at all, a net matched to this
  repo's own **Suite**, and the thing to do if the vendored net had turned out
  weak. Rejected as the *first* step rather than on the merits: it is weeks of
  work and a training pipeline this repo has no other use for, against an
  afternoon of reading a documented file format. It stays the answer if the net
  ever has to be replaced rather than swapped.
- **Leave the tables alone.** The honest null option, and the one the
  pre-registered rule was written to stop being argued for after a bad result.
  Rejected by the measurement.
- **A bigger net, `nnue_v4_h768.bin`.** Available from the same source under the
  same licence. Not taken, because the comparison resolved decisively at 512
  hidden and a second net is a second thing to argue about; it is the first
  thing to try if the net is ever the bottleneck.

## Consequences

- **The net is a committed artifact, and swapping it bumps `v<n>`.** Six
  megabytes in the tree, byte-for-byte as published. Two runs of `v3` with
  different nets would be two players under one name — ADR-0019's failure
  exactly — so the net's identity is part of what the version means, even
  though its filename is recorded in the Assessment's configuration rather than
  in the Decider's name.
- **A **Turn** costs 5.2× what it did**: 3.1 seconds to 16.4 at an unchanged 2M
  nodes, which is about 5× per node, and nodes per second fall from 636k to
  122k. ADR-0019 makes the budget nodes and never a clock, so this is not a
  strength change and does not touch the comparison — but it is wall-clock a
  **Game** has to find, and a 60-Move Game is now about 16 minutes of a
  30-minute Clock rather than three. A **Bot** that loses on time is still a
  legitimate **Result** and nothing stops it.
- **ADR-0019's worker deadline moved with it**, because against the net's rate
  the old divisor was no longer the absurd number that ADR-0019 asks for, and
  three of the 800 Turns in the winning Assessment ran past the timer. The
  figures are in that ADR's own consequence line and beside the constant in
  `searching.ts`, and not restated here.
- **The **Shortlist** window is unchanged at 50 cp**, measured and not assumed.
  `.scratch/nnue-evaluation/issues/06-the-shortlist-window.md` expected a net's
  score spread to be flatter, which would have made 50 cp mean something
  narrower and quietly changed what the `guided` **Decider**'s LLM is choosing
  between. It is not: head-to-tail 29.3 cp against the tables' 28.0 among the
  Shortlists holding more than one Move, and 21.8 against 22.3 over all 800 —
  the two conditionings disagree about the sign of a half-centipawn and agree
  there is nothing to call a difference. Shortlists are slightly *shorter* (3.54
  Moves to 3.25) and the five-Move cap binds less often rather than more.
  [ADR-0015](0015-the-search-shortlists-and-does-not-choose.md) is untouched and
  no past Assessment's Shortlist statistics have to be re-read.
- **`search/` still depends on nothing.** It reads a format it defines, in
  `search/src/nnue.ts`, with no inference library, no ONNX runtime and no new
  package — which is the same argument
  [ADR-0016](0016-own-move-generation-not-chess-js.md) makes for the move
  generator, and the reason a 6MB binary blob is a smaller commitment here than
  a dependency would be.
- **The endgame is weaker than the number suggests, and is untested.** `main-800`
  samples middlegames by construction — one Position per game after ply 16,
  judged within ±500 cp — so the Assessment says nothing about sparse
  Positions, and this net is visibly bad at them: KRvK, a rook up, evaluates to
  **+52** where the tables said about +500. The hand-written tables cannot be
  put back for it, and the remedies are a bigger net or our own. Anything that
  plays out endings should expect this.
- **`VALUES` survived the deletion and moved to `ordering.ts`.** MVV-LVA and the
  static exchange need to know a Queen outranks a Pawn whatever scores the
  leaves. It is not an Evaluation and no leaf node reads it: those numbers
  decide the order Moves are tried in, which changes the depth reached and never
  the score returned.
- **`evaluate(START) === 0` and `evaluate(black) === -evaluate(white)` are gone**
  with the tables that made them true. A net's two perspectives carry their own
  King buckets and their own mirroring, so the same Position with the other side
  to move scores 788 one way and −732 the other. What replaces them is weaker and
  real: the start Position scores inside ±50, and a Position and its
  colour-mirror — board turned around, **Colours** swapped, side to move swapped
  — score *identically*, which is a constraint on which net could have been
  chosen at all.
