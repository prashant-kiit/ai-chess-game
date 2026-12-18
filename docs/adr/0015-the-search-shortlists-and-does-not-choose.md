# The Search shortlists and does not choose

The chess program this repo is building — a **Search** — answers a **Position**
with a **Shortlist**: every **Move** it values within 50 centipawns of its best,
at most five of them. It does not answer with a Move, it is not a **Decider**,
and `deciderFrom` cannot build one. Something else picks from the Shortlist: the
`search` Decider plays the head, and the `guided` Decider shows the Shortlist's
lines to an LLM and plays what the LLM names.

A reader who knows how search works will find this backwards, and the objection
is correct on its own terms: the head of the ordered Shortlist *is* the Search's
answer, so anything that picks differently picks something the Search valued
less. An LLM choosing from the Shortlist cannot beat the Search at the Search's
own measure, and it spends **Clock** to do it.

It is built this way because **the project exists to find out whether an LLM
adds anything to a search, and that question has no answer without the seam.**
A Search that chose would make the LLM unmeasurable: there would be no Shortlist
to disagree with, no index to record, and no way to compute `acpl` over just the
Positions where the LLM overrode the head. Splitting "which Moves are worth
choosing between" from "which one is played" is what turns the question into a
number. The `search` Decider exists precisely so the two are comparable on the
same **Suite** with the same **Judge**, and it is gated to beat Stockfish
`Skill Level` 0 before the `guided` Decider is written at all — so the baseline
the LLM must clear is a real player and not a straw one.

The 50-centipawn window, rather than a fixed count, is what keeps the seam from
being a liability. In a Position with one sound Move and thirty losing ones, a
fixed top-three hands two blunders to whatever chooses next; a window holds
exactly the one Move, the LLM is not consulted, and there is nothing to get
wrong. The LLM is asked only where the Search is genuinely undecided.

## Considered Options

- **A Search that answers with a Move, and an LLM nowhere near it.** The strongest
  player of the three options, and the ordinary design. Rejected because it
  answers a different question than the one asked: this repo already measures an
  LLM **Decider** and an **Engine** Decider separately, and what it cannot do is
  say whether the two together are worth more than the engine alone.
- **An LLM that chooses from every legal Move, with the Search's lines as
  context.** Keeps "exactly one Decider" cleanly — nothing cuts the list — and is
  what `llm.ts` does today with a one-ply reply list. Rejected because the
  blunders stay reachable: a 3B model handed thirty legal Moves plays a losing
  one often enough that the resulting `acpl` says more about hallucination than
  about chess.
- **A Search that chooses, with the LLM as a veto.** The LLM may reject the head
  and force the second choice. Rejected as the same seam with less information:
  a veto is a Shortlist of two, decided by the Search rather than by the score,
  and it cannot express "these four are equivalent to me".

## Consequences

- There are now two things in this repo that search a Position and are not the
  same kind of thing: a **Judge**, which values a Position and never chooses, and
  a **Search**, which shortlists and never chooses. Neither is in `KINDS`, and
  the only things in `KINDS` are Deciders.
- The **Shortlist**'s window and cap are fixed in code and not keys, so a run's
  strength remains reportable as the Decider's name alone. Changing either
  changes what every past **Assessment** meant, which is why they sit beside the
  Judge's `DEPTH` and not in `.env`.
- When the LLM cannot name a Shortlisted Move after its corrections, the head is
  played and the Move is counted as **ratified**. That is a Decider choosing
  without consulting its LLM, which is close enough to the thing
  `.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`
  forbids that it is reported in every Assessment rather than merely logged.
