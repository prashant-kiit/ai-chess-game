# bot/eval

**Suites** and **Assessments**, both tracked, and both deleted by `rm -rf bot/`.

| Path | Contents |
| --- | --- |
| `suites/<name>.json` | one **Suite**: the fixed **Positions**, each with the **Judge**'s cached verdict |
| `results/<stamp>-<decider>/` | one **Assessment**: `rows.jsonl` and `summary.md`, or `rows.<i>.jsonl` per **Shard** |
| `verdicts/<judge>.jsonl` | every **Verdict** this **Judge** has given, reused by every Assessment after |

Tracked on purpose, and `.scratch/` was not an option: it is gitignored, a Suite
has to be tracked or two people cannot run the same one, and Assessments have to
be tracked or they vanish on a fresh clone. Inside `bot/` is the honest place —
the numbers describe a **Decider** that the delete takes with it, so numbers
outliving it would describe nothing.

The code is in `../src/eval/`, and `bot/README.md#assessing-a-decider` is how to
run it.

## `main`, the Suite that ships

200 Positions — **exactly 100 with White to move and 100 with Black** — sampled
one per game from 1822 over-the-board classical games, taken from 75 finished
rounds of tournaments broadcast on Lichess: national team leagues
(Schachbundesliga, 1. Bundesliga AUT, Allsvenskan, Eliteserien), two Swiss opens
(Bonabanco Wroclaw, Sunway Sitges 2026) and a junior championship. Blitz, bullet,
rapid and Chess960 broadcasts were excluded, because a bullet game is a real game
and a bad **Position**: it is full of time-scramble blunders that measure the
**Clock** rather than the chess.

The file records its own source and sampling rule, and both are inside the hash.
As built, no cached verdict is a mate and the Judge scores every Position within
±495 centipawns, with a median of 45 — these are Positions with something to
choose in, which is the whole point of the filters.

## `verdicts/`, what the Judge already knows

One file per **Judge**, named for the Judge — `stockfish-19-lite-single-d16-s20-v19.0.2.jsonl`
— holding one line per **Position** it has valued
([ADR-0022](../../docs/adr/0022-the-judges-verdicts-are-cached-across-assessments.md)).
Every **Assessment** reads it, `build-suite` reads it, and so does the `oracle`
**Decider**'s own Judge, which is the one that gains most: it values every
**Shortlisted** Move of every Position, so its second Assessment is nearly free.

**The filename is the key.** Engine build, depth, skill and the `stockfish`
release, because `ENGINE_FILE` names a file and not a build — a different release
can put a different search behind the same name, which is invisible everywhere a
Judge is recorded by that name. `package.json` pins the version exactly for the
same reason. A new Judge starts a new file rather than mixing with the old one.

**It changes no number.** A cached Verdict is the answer the search would have
given, not an approximation of it — the key is what makes that true.

Tracked, so the first run pays for everyone, exactly as a **Suite**'s own cached
verdicts are. Derived, so `rm -rf verdicts/` costs only time. A **Shard** appends
its misses to a `.pending-*` file of its own and the parent folds them in when
the run ends, so the tracked file has one writer, ever; a pending file left by a
crash is folded in by the next run. A line that will not parse is refused rather
than skipped, and the message says to delete the file.

## Building another one

```sh
cd bot
npm run build-suite -- --name <name> --pgn games.pgn --source "where these games came from"
```

It needs **a PGN of real games**, which the builder does not generate: a puzzle
set measures tactical sharpness and reports it as strength
([ADR-0014](../../docs/adr/0014-a-decider-is-measured-against-a-judge.md)), and
engine self-play is not real games either. One game yields at most one Position,
and the ±500 filter and the **Colour** balance together dropped about one
candidate in seven when `main` was built — so twice as many games as you want
Positions is a comfortable margin, and `main` took 232 candidates to fill 200.

`--source` has no default, because it is the sentence that makes "sampled from
real games" checkable by somebody reading the Suite a year later.

That run searches every candidate Position at depth 16 and takes a few minutes.
It is paid once: the verdicts are cached in the file, which halves the Judge's
work in every Assessment after it. It **refuses to overwrite** an existing Suite,
and checks that before it searches anything.

## A Suite is never edited in place

Append to it, or replace it under a new name. Every Assessment records the
Suite's name **and a hash of its file**, so an edited Suite cannot be passed off
as the one last month's number came from. That is the whole enforcement: the rule
is this sentence, and the hash is what makes it true.

`make assess-compare` reads the hash out of both Assessments and declines to
compare two Suites at all, however close the numbers look.

Changing the Judge changes the hash too — its engine build, depth and skill are
all recorded inside the file — which makes it a new Suite under a new name rather
than a quiet reinterpretation of old numbers. `make assess` refuses a Suite whose
recorded Judge is not the one it is about to run.

## `main-800`, the Suite that can resolve a ply

800 Positions — **exactly 400 with White to move and 400 with Black** — sampled
one per game from 1548 over-the-board classical games, taken from 73 finished
rounds of tournaments broadcast on Lichess and fetched 2026-12-19: national team
leagues (Schachbundesliga, 1. Frauenbundesliga, 1. Bundesliga AUT, Allsvenskan,
Eliteserien, 4NCL, sachy.cz Extraliga), the Bonabanco Wroclaw and Sunway Sitges
2026 Swiss opens, and several smaller round-robins and opens.

Same Judge, same filters, same fixed seed as `main`, and a new name because a
Suite is never edited in place. 934 candidates filled it.

**Why it exists.** `main`'s paired interval is about ±3 cp, and the changes
`.scratch/stronger-search/` wanted to measure are that size or smaller, so they
could not be told from nothing
([`10`](../../.scratch/stronger-search/issues/10-the-suite-cannot-resolve-a-ply.md)).
Resolution improves with the square root of the count: four times the Positions
halves the interval, and one run's own interval went from ±9.6 cp on `main` to
±4.9 cp here. **Use this one for comparing two Deciders**; `main` is kept for
every number already recorded against it.

Four times the Positions is also four times the wall time, which is what
`make assess SHARDS=8` and the **Verdict** cache above are for
([ADR-0021](../../docs/adr/0021-an-assessment-may-be-sharded-and-a-sharded-one-measures-no-latency.md)).
Shards are **strided** — every `n`th Position — and not contiguous, because a
Suite is assembled as all the White-to-move Positions and then all the Black: a
contiguous eighth of `main-800` would be 100 Positions of one **Colour**.

**Rapid rounds hide inside classical tournaments.** A Lichess broadcast whose
tour is `fideTC: standard` can still carry rapid or blitz tiebreak rounds, which
are the time-scramble Positions these filters exist to exclude. Filtering tours
by time control is not enough — filter rounds by name too.

### `--count`

```sh
npm run build-suite -- --name <name> --count 800 --pgn games.pgn --source "..."
```

Even integers only: the Suite is filled half and half by **Colour**, and an odd
count fills one side short. It defaults to 200, so `main` stays buildable by the
command that built it.
