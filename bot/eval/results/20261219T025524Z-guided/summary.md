# Assessment: guided over main

> **Superseded, and not comparable with later `guided` runs.** This Assessment
> predates `1e3d7f3 fix: normalize uci and san`. Before that commit the LLM's
> SAN replies (`Nf3` for `g1f3`) were not recognised as Shortlisted Moves, so
> an answer naming a Move in the notation the prompt itself showed spent the
> corrections and was discarded. Its override count (96 of 167) and its
> `acpl` (53.3 cp) are substantially a measurement of that bug and not of a
> chooser. Superseded by `20261219T080954Z-guided` (35.7 cp, 52 overrides) on
> the same Suite.
>
> Kept rather than deleted: deleting a result hides that the bug happened, and
> `compare.ts` deliberately reads a `summary.md` written by any version of
> this harness.
>
> **This note is an edit to a past Assessment**, which
> [ADR-0019](../../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)
> says not to make: *past Assessment summaries are left exactly as written. No
> backfill and no migration.* That rule is about **numbers** — it exists so a
> missing field stays the signal that a run predates something, rather than
> being filled in from a guess. Nothing below is changed, no field is filled,
> and the `—` in the `model` row is left exactly as it was. What is added is a
> warning that the numbers mean less than they appear to, which is the opposite
> of a backfill.
>
> It also records `| model | — |`, as every `guided` run before
> `.scratch/stronger-search/issues/02` did. The model is not recoverable from
> these files.

One pass of one **Decider** over one **Suite**. It measures how well a
Decider *chose*, never how a **Game** ended: it contains no Games, no
**Players** and no **Results**, and it says nothing about the **Bot** the
Decider would be inside — not a **Move** the server refuses, not a displaced
socket, not a **Clock** running out. `make bot-login` is still the only
thing that says otherwise.

## Provenance

| | |
| --- | --- |
| suite | main |
| suite hash | `sha256:74b5664801c9cab6a32481ff23aa65fc59d2a2e823cd9ab6800d14b6a2dc785e` |
| positions | 200 |
| source | 1822 over-the-board classical games from 75 finished rounds of tournaments broadcast on Lichess (https://lichess.org/api/broadcast), fetched 2026-12-17. Mostly national team leagues — Schachbundesliga 2026/27, 1. Bundesliga AUT 2026/27, Allsvenskan 26/27, Eliteserien 2026/27 — plus the Bonabanco Wroclaw Chess Festival and Sunway Sitges 2026 Swiss opens and the XXI Campeonato Sudamericano Sub-20. Blitz, bullet, rapid and Chess960 broadcasts excluded. |
| sampling | One position per game, drawn uniformly at random from the plies after ply 16 and before the last 4, games taken in file order with a fixed seed. Kept only if it offers at least 2 legal moves and the judge scores it within ±500 centipawns for either side; mates and already-decided positions are excluded. Filled to 100 positions with white to move and 100 with black, so a decider is not assessed as one colour. |
| decider | guided |
| model | — |
| skill | — |
| judge | stockfish-19-lite-single.js at skill 20, depth 16 |
| fabricated clock | 15:00 both sides |
| config block | PART=candidate |
| repo | `ec408e3-dirty` |
| chess.js | 1.4.0 |
| started | 2026-12-19T02:55:24.193Z |

## Metrics

| | |
| --- | --- |
| mean cost (`acpl`) | 53.3 cp |
| 95% interval | 40.6 – 67.2 cp |
| median cost | 18.5 cp |
| blunder rate (cost > 300) | 3.0% |
| unusable rate | 0.0% |
| transient rate | 0.0% |
| median latency | 4215 ms |
| top-1 match (secondary) | 31.5% |

Answered 200 of 200 Positions with an offered
**Move**. The Cost metrics are over those; the unusable and transient rates
are over all of them, because an answer that was not a Move is a thing the
Decider did and not a Position that went missing.

**Top-1 match is secondary on purpose.** Many Positions have several
near-equal best **Moves**, so a Decider can post a **Cost** of zero while
matching nothing, and reading the match rate as the headline would call that
Decider worse than it is.

## The Shortlist

| | |
| --- | --- |
| positions with a shortlist | 200 |
| positions the LLM was asked about | 167 |
| ratification rate | 0.0% |
| disagreement rate | 57.5% |
| positions it overrode the head on | 96 |
| `acpl` over those positions | 68.9 cp |
| `acpl` the head would have scored there | 33.4 cp |

The LLM overrode the Search on 96 of 200 positions, costing 68.9 acpl against the head's 33.4 on the same positions — 35.5 cp worse than the head on the positions it disagreed about.

**A ratification is the LLM not answering**, after the corrections in
`llm.ts` are spent: the head is played, the Move counts, and the rate is
reported rather than hidden. An Assessment in which the LLM failed to answer
half the time reads as the failure it is. The two rates are over the
positions the LLM was **asked** about, which are the ones whose Shortlist
held more than one **Move** — a position with one sound Move is played
unasked and is not a position the LLM answered.

## Reading this against another Assessment

**Cost is heavy-tailed** — a handful of blunders dominate the mean — so two
Assessments of the *same* Decider differ. **A difference is not real when
the two intervals overlap.** Two Assessments over different Suites are not
comparable at all, whatever the numbers look like: check the hash above
before comparing anything.

The interval describes **sampling error across Positions** and not
run-to-run wobble. Both Deciders are non-deterministic — `Skill Level` picks
among near-best Moves and `llm.ts` sends no `temperature` — so the first
thing to do with this harness is run `make assess` twice on an unchanged
Decider and look at the two numbers. If that wobble swamps the interval, the
answer is a larger Suite, not repeats of a small one.

**The Clock above is fabricated and is a known distortion.** `llm.ts` puts
both Clocks into the prompt verbatim and tells the model to answer quickly
when its own is low, so a fixed Clock on a Position at move 40 is something
the model can read and the **Engine** cannot see at all.
