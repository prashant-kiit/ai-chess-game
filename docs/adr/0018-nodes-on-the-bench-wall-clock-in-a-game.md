# Nodes on the bench, wall-clock in a Game

The **Search** takes a budget that is a node count **or** a wall-clock duration, never both, and which of the two it is depends on what the run is. An **Assessment** gives it **2,000,000 nodes** per **Position**. A **Game** gives it a thirtieth of what is left on the **Clock**, capped at ten seconds a **Turn**. Both numbers are fixed in `bot/src/decider/searching.ts` and neither is a key.

Two budgets, because the two runs are asking different questions. An Assessment produces `acpl`, a number whose whole purpose is to be compared with the `acpl` of another Decider or of the same Decider last week; a wall-clock budget would make it depend on what else the laptop was doing, so two Assessments of one unchanged Decider would differ for reasons that are not chess. A Game is played against an **Opponent** on a **Clock** that can be lost ([ADR-0008](0008-every-game-is-played-on-a-clock.md), [ADR-0009](0009-a-late-move-loses-even-a-mating-one.md)); a node budget there is a Bot that spends the same 1.5 seconds a Move whether it has twenty minutes or four seconds left, which either throws the Game away on time or throws away the time it had.

Never both at once, because "2M nodes or ten seconds, whichever came first" is not a thing two Assessments can be compared on: the number that bounded the search would be a property of the machine on some rows and of the search on others, and no row would say which.

## Considered Options

- **Nodes everywhere.** One budget, reproducible, and the **Baseline** stance `bot/src/decider/stockfish.ts` already takes with its fixed `DEPTH`. Rejected for **Games**: Stockfish at depth 8 answers in tens of milliseconds and cannot lose on time, and a 2M-node search is one to two seconds — on a Clock that is nearly out, that is a forfeit, and on a fresh one it is a Search playing far below what it was given.
- **Wall-clock everywhere.** One budget, and the thing a chess program normally takes. Rejected for the bench: it makes `acpl` a measurement of the laptop, and the harness exists to compare Deciders.
- **A key for it.** `<PART>_BOT_DECIDER_NODES`, so a run can be slowed down or sped up. Rejected for the reason `Skill Level` is the only dial Stockfish gets: a run's strength has to stay reportable as the Decider's name alone, and "search at 500k nodes" is a different player that every past Assessment would silently be compared against.
- **Depth, as `stockfish.ts` uses.** Reproducible and simple. Rejected because a fixed depth in a search with quiescence costs wildly different time per Position — a quiet endgame and a Position with six captures hanging are two orders of magnitude apart — so it is neither a time budget nor a work budget.

## Consequences

- The Decider's `name` says which budget was in force: `search (2M nodes)` on the bench, `search (clock-derived)` in a Game. A reader of a log line or an **Assessment** summary should never have to guess.
- `deciderFrom` takes which of the two the run is, rather than reading it from the environment. The bench and the Bot are two call sites, not two configurations, and a key for it would be a third source of truth about something neither of them chose.
- An **Assessment** of the `search` Decider costs roughly a second or two of search per Position — a few minutes for the 200-Position `main` **Suite**, on top of the **Judge**'s own searches.
- A Decider with something else to pay for out of the same Turn takes a **share** of that wall-clock budget rather than a budget of its own: the `guided` Decider searches on half the Turn's allowance and asks its LLM out of the other half, because a ten-second Turn is ten seconds of searching *and* asking, not ten of each. On the bench the share does nothing — there is no Clock for a second thing to come out of, and scaling the node budget by who was asking would make two Assessments of one Search incomparable, which is the whole of this decision.
- The Clock share is a Turn's and not a Move's: a Turn asked again after a refused **Move** gets another share of a Clock that has moved on, which is the right way round — the Clock is what it is, whatever the server made of the last answer.
