# Assessment: guided over main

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
| model | llama3.2:3b |
| skill | — |
| judge | stockfish-19-lite-single.js at skill 20, depth 16 |
| config block | PART=candidate |
| repo | `78c7afe-dirty` |
| chess.js | 1.4.0 |
| started | 2026-12-19T10:48:43.311Z |

## Metrics

| | |
| --- | --- |
| mean cost (`acpl`) | 39.7 cp |
| 95% interval | 29.8 – 51.7 cp |
| median cost | 6.5 cp |
| blunder rate (cost > 300) | 2.0% |
| unusable rate | 0.0% |
| transient rate | 0.0% |
| median latency | 3920 ms |
| top-1 match (secondary) | 39.0% |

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
| disagreement rate | 39.5% |
| positions it overrode the head on | 66 |
| `acpl` over those positions | 57.0 cp |
| `acpl` the head would have scored there | 46.6 cp |

The LLM overrode the Search on 66 of 200 positions, costing 57.0 acpl against the head's 46.6 on the same positions — 10.4 cp worse than the head on the positions it disagreed about.

**A ratification is the LLM not answering**, after the corrections in
`llm.ts` are spent: the head is played, the Move counts, and the rate is
reported rather than hidden. An Assessment in which the LLM failed to answer
half the time reads as the failure it is. The two rates are over the
positions the LLM was **asked** about, which are the ones whose Shortlist
held more than one **Move** — a position with one sound Move is played
unasked and is not a position the LLM answered.

## Reading this against another Assessment

**Cost is heavy-tailed** — a handful of blunders dominate the mean — so two
Assessments of the *same* Decider differ. **Do not compare the two means by
eye, and do not compare the two intervals either**: run
`make assess-compare`, which pairs the two Assessments *by Position* and
calls a difference real only when the 95% interval of the per-Position
difference excludes zero. Two Assessments over different Suites are not
comparable at all, whatever the numbers look like: check the hash above
before comparing anything.

**The interval below is not that test.** It describes this one
Assessment's own sampling error, and two of them can overlap by a hundred
centipawns while every Position moved the same way — which is exactly what
a small, real improvement to a Decider looks like.

The interval describes **sampling error across Positions** and not
run-to-run wobble. Both Deciders are non-deterministic — `Skill Level` picks
among near-best Moves and `llm.ts` sends no `temperature` — so the first
thing to do with this harness is run `make assess` twice on an unchanged
Decider and look at the two numbers. If that wobble swamps the interval, the
answer is a larger Suite, not repeats of a small one.
