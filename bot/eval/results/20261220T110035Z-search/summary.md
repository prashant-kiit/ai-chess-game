# Assessment: search over main-800

One pass of one **Decider** over one **Suite**. It measures how well a
Decider *chose*, never how a **Game** ended: it contains no Games, no
**Players** and no **Results**, and it says nothing about the **Bot** the
Decider would be inside — not a **Move** the server refuses, not a displaced
socket, not a **Clock** running out. `make bot-login` is still the only
thing that says otherwise.

## Provenance

| | |
| --- | --- |
| suite | main-800 |
| suite hash | `sha256:89cd6b31326033cd540be3dc2d8d0208d0720bd4c60a4929d48d8a71d58b33d7` |
| positions | 800 |
| source | 1548 over-the-board classical games from 73 finished rounds of tournaments broadcast on Lichess (https://lichess.org/api/broadcast), fetched 2026-12-19. National team leagues (Schachbundesliga 2026/27, 1. Frauenbundesliga 2026/27, 1. Bundesliga AUT 2026/27, Allsvenskan 26/27, Eliteserien 2026/27, 4NCL 2026-2027, sachy.cz Extraliga 2026/27), the Bonabanco Wroclaw and Sunway Sitges 2026 Swiss opens, and several smaller round-robins and opens. Blitz, bullet, rapid and Chess960 broadcasts excluded, including rapid tiebreak rounds inside otherwise classical tournaments. |
| sampling | One position per game, drawn uniformly at random from the plies after ply 16 and before the last 4, games taken in file order with a fixed seed. Kept only if it offers at least 2 legal moves and the judge scores it within ±500 centipawns for either side; mates and already-decided positions are excluded. Filled to 400 positions with white to move and 400 with black, so a decider is not assessed as one colour. |
| decider | search |
| model | — |
| skill | — |
| judge | stockfish-19-lite-single.js at skill 20, depth 16 |
| config block | PART=candidate |
| repo | `413a825-dirty` |
| chess.js | 1.4.0 |
| started | 2026-12-20T11:00:35.492Z |

## Metrics

| | |
| --- | --- |
| mean cost (`acpl`) | 17.0 cp |
| 95% interval | 13.8 – 20.3 cp |
| median cost | 0.0 cp |
| blunder rate (cost > 300) | 0.8% |
| unusable rate | 0.0% |
| transient rate | 0.0% |
| median latency | 16381 ms |
| top-1 match (secondary) | 59.6% |

Answered 800 of 800 Positions with an offered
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
| positions with a shortlist | 800 |
| positions with more than one move in it | 597 |

This Decider plays the head of the Shortlist by construction, so there is
nothing here to ratify, disagree with or cost against the head — those
figures belong to a `guided` Assessment. What the two counts say is how much
room a chooser would have had: on 597 of 800 positions the
**Search** could not separate more than one **Move**, and on the rest there
was nothing to choose between.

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
