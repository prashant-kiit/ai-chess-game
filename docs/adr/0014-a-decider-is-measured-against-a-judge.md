# A Decider is measured against a Judge, not by playing Games

How well a **Decider** chooses is measured by putting it through a **Suite** of fixed **Positions** and asking a **Judge** what each chosen **Move** **Cost**, rather than by playing a series of **Games** against a **Baseline** and counting wins. There is no win rate anywhere in this repo and no **Result** is recorded per matchup, which is the thing a reader will expect to find and will not.

Three facts in the app, none of them in `bot/`, make the series the harder measurement rather than the obvious one. **Colour** is assigned by a coin flip in `app/services/invites.py` and neither **User** chooses it, so **Games** cannot be played in matched pairs with the **Colours** swapped. `_new_game` writes `INITIAL_FEN`, so a **Baseline** cannot be handicapped by material odds — the only handicap left once `Skill Level` is already at its floor of `0`, where an **Engine** still beats a 3B model convincingly. And under [ADR-0008](0008-every-game-is-played-on-a-clock.md) every **Game** is played on a **Clock** of `APP_GAME_MINUTES` a side with no increment, so the hundred Games it takes to separate a 50% score from a 65% one is days of wall time for one number.

A Suite answers a narrower question in an hour, and answers it about a Decider that is losing — which a win rate pinned at `0/N` cannot. The trade is stated rather than hidden: an **Assessment** measures choosing and not playing, so it sees nothing of the **Clock**, nothing of a **Move** the server refuses, and nothing of a **Game** that was winnable until move 60.

## Considered Options

- **N Games, Colours swapped, a score**: the number people actually want, and the one `bot/README.md` says needs a harness that does not exist. It needs the server to let a **Game** start from a chosen **Position** or with a chosen **Colour**, which is a schema and API change in the backend — and every Bot spec to date has held that the **Bot** causes no server, API, schema or UI change. Rejected as the wrong first move, not as wrong: it is what the backend change would buy.
- **N Games at random Colours, no handicap**: no backend change at all, since the Baseline already Invites and the **Candidate** already Accepts. Rejected because the expected answer is `0/N` after many hours, and a measurement whose result is known in advance measures the **Candidate** as precisely as a wall does.
- **A puzzle set as the Suite**: cheap to obtain and sharply discriminating. Rejected because every **Position** in one has a single tactical answer, so it measures sharpness and reports it as strength — and a **Decider** that plays sensibly but not sharply scores worse than it plays.

## Consequences

- There is no Elo and no win rate, so a **Cost** is comparable only to another Cost over the same **Suite**. The only calibration point is an **Assessment** of the Stockfish **Decider** at a known `Skill Level`.
- A **Judge** is an **Engine** that never chooses a **Move**, which is a second role for a chess program in a repo whose glossary had one. The separation is load-bearing: a program that both graded and chose would be grading itself.
- An **Assessment** names a Decider and not a **Bot**. Everything the UI path exercises — a **Move** the server refuses, a displaced socket, a board that will not take a click — is invisible to it, and a Decider that assesses well can still fail as a Bot.
