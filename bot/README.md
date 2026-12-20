# bot

A **Bot** that plays as a second **User** by driving the real UI in a headful
browser. It logs in, plays legal **Moves** on its **Turn**, and goes back to
watching when the **Game** is **Finished**. How it chooses a **Move** is its
**Decider**, and there are four: an **Engine** — Stockfish — by default, this
repo's own **Search** (`search/`), an LLM, or that Search shortlisting with an
LLM choosing from the **Shortlist** — see *Deciders* below.

How a **Game** begins is its **Part**, and there are two. The **Candidate**
waits for an **Invite** and always **Accepts** — which is what every Bot did
before there was a second Part. The **Baseline** finds the Candidate in the
lobby and **Invites** it. Run one of each and two programs play each other with
no person in the **Game**; run the Candidate alone and Invite it from your own
browser, exactly as before. `BOT_PART` names the Part and `candidate` is the
default, so every command that worked before still works and means the same
thing.

A Part is a property of a *run* and of nothing else. No **User**, **Player** or
**Game** carries one, and neither the server nor an **Opponent** can tell either
Bot from a person — which is why a Bot-vs-Bot Game needs no backend change at
all.

Throwaway: the whole thing deletes with `rm -rf bot/`. The specs are
[`.scratch/playwright-bot/spec.md`](../.scratch/playwright-bot/spec.md) and
[`.scratch/bot-vs-bot/spec.md`](../.scratch/bot-vs-bot/spec.md).

## It only ever uses the UI

No `POST /api/auth/login`, no WebSocket client of its own, no database read, no
reading or writing `localStorage`, no script injected into the app's stores.
Every fact the Bot acts on is read off the rendered page, and everything it
does, it does by clicking what a person clicks.

That is the entire point. A Bot that shortcut the API would stop being a second
real **Player** and would stop exercising the thing under test. The same reason
gives it a **fresh browser context on every start**: a persistent profile would
keep `chess.token`, `RedirectIfAuthed` would skip `/login`, and the login screen
would never be exercised again.

## Running it

The Bot runs on the host, not in a container — headful needs a display.

```sh
cd bot
npm install
npx playwright install chromium   # once
```

Then, with `docker compose up` running and both Bots' **Users** seeded:

```sh
docker compose exec backend python -m scripts.seed_bot   # once, from the repo root
cd bot && npm start
```

A browser window opens, logs in, and sits in the lobby. **Invite** it from
another browser and it plays. `Ctrl-C` stops it — see *Stopping it* below.

The make targets wrap all of it, from the repo root. They install `bot/`'s
dependencies and Chromium on first use, and they are the throwaway block at the
end of the root `Makefile`:

| Target | Does |
| --- | --- |
| `make seed-bot` | creates **both** Bots' **Users**, in the backend container |
| `make bot-login` | runs the Bot in the foreground, on the host |
| `make bot-logout` | `SIGTERM` to `bot/.run/<part>.pid` — it clicks **Log out** and exits |
| `make bot-resume` | `bot-login`, asserting a **Game** In Progress was found |
| `make gateway-up` | starts the **Gateway**, for the LLM **Decider** |
| `make ollama-check` | says whether Ollama is serving the model the **Gateway** will ask for |
| `make bot-login-llm` | `bot-login` with the LLM **Decider** instead of what `.env` says |
| `make bot-login-stockfish` | `bot-login` with the Stockfish **Decider** instead of what `.env` says |
| `make bot-login-search` | `bot-login` with this repo's own **Search** instead of what `.env` says |
| `make bot-login-guided` | `bot-login` with the **Search** shortlisting and an LLM choosing |

`PART=` goes on the nine targets that are about *a* Bot — `bot-login`,
`bot-logout`, `bot-resume`, `bot-login-llm`, `bot-login-stockfish`,
`bot-login-search`, `bot-login-guided`, `ollama-check` and `vllm-check` —
and defaults to `candidate`: `make bot-logout PART=baseline` signals the
Baseline's pidfile, `make ollama-check PART=baseline` greps the Baseline's model
out of `.env`. `seed-bot` takes none because it seeds both, and `gateway-up`
takes none because one **Gateway** serves either Part. There is no
`baseline-login` family — it would be the same copy-paste the **Part** seam
exists to avoid, one layer down.

`bot-logout` with no pidfile, or a stale one, says so and exits zero: logging
out something that is not running is not an error.

### Bot vs Bot

Three commands, two terminals:

```sh
make seed-bot                      # once — creates both Users
make bot-login                     # terminal 1: the Candidate, waiting
make bot-login PART=baseline       # terminal 2: the Baseline, which Invites it
```

Either order. The Baseline waits for the Candidate's row in the lobby **for
ever**, logging once a minute, so a Candidate that is not up yet is not an
error and start order is not load-bearing.

They play **one Game**. When it is **Finished** both go back to watching and the
Baseline does not Invite again: a series — N Games, **Colours** swapped, a score
— needs things that do not exist, and nothing here records a **Result** per
matchup. Restart the Baseline for another Game.

How well a Decider *chooses* is measured without playing a Game at all, by
`make assess` below. It delivers a number and never a win rate —
[ADR-0014](../docs/adr/0014-a-decider-is-measured-against-a-judge.md) is why.

There is deliberately **no `make bot-vs-bot`** that starts both. A backgrounded
Bot that dies quietly is indistinguishable from a slow one, and under
[ADR-0008](../docs/adr/0008-every-game-is-played-on-a-clock.md) a Bot that stops
without saying so loses the **Game** on its **Clock**. Backgrounding both also
throws away the log you started them to watch.

Two headful browsers land wherever the OS puts them, and you move one.
`BASELINE_BOT_HEADFUL=false` is the answer when you only want to see the
Candidate.

## Config

The `BOT_*` block of the repo's `.env`, which `make seed-bot` reads too, so the
seeded credentials and the login credentials cannot drift. `.env.example` has
the block and the defaults. A value in the environment overrides the file, so
`BASELINE_BOT_HEADFUL=false npm start` works without editing anything.

The block is in two halves. The keys that **are** the Part carry a Part prefix —
`CANDIDATE_BOT_*` and `BASELINE_BOT_*` — and have no shared fallback:

| Key | |
| --- | --- |
| `<PART>_BOT_USERNAME`, `<PART>_BOT_PASSWORD` | no defaults; the Bot refuses to start without them |
| `<PART>_BOT_DECIDER` | `llm`, `search`, `guided` or `stockfish`, default `stockfish`, **per Part**: the Baseline may be `stockfish` while the Candidate is `search`. Any Part may consult any Decider |
| `<PART>_BOT_DECIDER_BASE_URL`, `_MODEL`, `_KEY` | that Part's gateway; required when its Decider is `llm` or `guided`, unread otherwise |
| `<PART>_BOT_DECIDER_SKILL` | Stockfish's `Skill Level`, `0`-`20`, default `0`; refused outside that range |
| `<PART>_BOT_DECIDER_TIMEOUT_MS` | how long that Part's Decider gets to answer: `20000` for `llm` and `guided`, `10000` for `stockfish`, unread for `search` |

Four keys stay **unprefixed and shared**, because they describe the machine and
the person watching it rather than a Part: `BOT_APP_URL`, `BOT_HEADFUL`,
`BOT_SLOWMO_MS`, `BOT_MOVE_DELAY_MS`. Each takes a per-Part override, read when
present — `BASELINE_BOT_HEADFUL=false`. Prefixing all twelve is symmetric and
makes `.env` carry the app URL and the slow-mo twice, free to drift into two
Bots animating at different speeds.

`CANDIDATE_BOT_USERNAME` is read whichever Part is running: it is the Candidate's
own login *and* the one **User** the Baseline Invites. There is no
`BASELINE_BOT_OPPONENT` — a second source of truth for the same name, whose
symptom when the two disagree is a Baseline waiting for ever for a row that will
never appear.

`BOT_PART` and `BOT_EXPECT_GAME` are the two unprefixed per-run values, and
`make bot-login PART=...` sets the first.

**The rename.** `BOT_USERNAME`, `BOT_PASSWORD` and the `BOT_DECIDER*` keys are
now the Candidate's and are prefixed. An old `.env` does not silently fall back:
each renamed key gets its own message, naming the rename rather than reporting
the new key absent.

```
BOT_USERNAME was renamed to CANDIDATE_BOT_USERNAME — see .env.example
```

It says `CANDIDATE_` whichever Part you were starting: an un-migrated `.env` has
not migrated either half, and naming the Part you happen to be starting would
send you to the wrong one.

`LITELLM_MASTER_KEY` is the **Gateway**'s own key — it refuses to boot
without one, since it publishes a port on the host. Each Part's
`DECIDER_KEY` must hold that same value, because it is what the Bot sends.

`BOT_EXPECT_GAME=1`, which is the only difference `make bot-resume` makes, is a
per-run flag rather than config, so it is not in `.env.example`. With it set,
finding no "Back to your game" link logs `expected a game in progress, found
none` and exits non-zero instead of settling into the lobby. It asserts about
whichever **Part** the run is.

## Deciders

A **Decider** is what the Bot consults to choose its **Move**.
`<PART>_BOT_DECIDER` names it, and **exactly one is active for a run** — one per
Part, so a Bot-vs-Bot Game need not be a mirror match:

| `<PART>_BOT_DECIDER` | Chooses by |
| --- | --- |
| `stockfish` (default) | an **Engine**: Stockfish, searching the **Position** itself |
| `search` | this repo's own **Search** (`search/`), playing the head of its **Shortlist** |
| `llm` | asking an LLM through a gateway, once, with every legal **Move** in front of it |
| `guided` | the same **Search** shortlisting, and an LLM choosing from the **Shortlist** |

There is **no fallback**, and no **Decider** defers to another. With `llm`
selected, a gateway that is down means the Bot waits and keeps asking that same
gateway, for ever. A Decider that fell back would make every run a mixture
nobody chose, and the question the run exists to answer would be answered by
that mixture instead. A stalled **Turn** is the honest outcome, and it is the
same shape as the offline **Opponent** that
[ADR-0007](../docs/adr/0007-disconnecting-does-not-forfeit-a-game.md) already
makes a **Game** wait for.

No **Decider** adjudicates legality. It answers with one of the **Moves** it
was given, and those came from `chess.js` running over the **Position**
([ADR-0013](../docs/adr/0013-the-bot-predicts-legality-with-its-own-chess-js.md)).
The server is still the authority ([ADR-0002](../docs/adr/0002-server-authoritative-chess-rules.md)):
a **Move** it refuses is excluded for that **Position** and the Decider asked
again.

What a **Decider** is shown is a `Choice`: the whole **Position** as FEN, which
**Colour** it is, every legal **Move**, and every **Move** the **Opponent** could
reply with. **No Clock**: nothing a Decider sees says what is left on one
([ADR-0019](../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)). The FEN comes
from `data-fen` on the board, which the app renders for the Bot and nobody else.
The **Moves** played so far are the one thing still unknown — nothing renders a
move list, and reading the app's store is the one thing the Bot may not do — so
the prompt says so rather than letting the model assume it can count repetition.
`Choice` does not carry them either: the `search` **Decider** reconstructs them
for itself from the Positions the page paints, because it is the only one that
wants them
([ADR-0017](../docs/adr/0017-the-move-history-is-reconstructed-from-painted-positions.md)).

```sh
ollama serve &                 # once; brew install ollama if you have none
ollama pull llama3.2:3b        # once, ~2GB
make ollama-check              # says whether both of the above are done
make gateway-up                # once
make bot-login-llm
```

`bot-login-llm` does not start the **Gateway** for you, and `ollama-check`
installs and pulls nothing. If the **Gateway** is not there, the Bot says so
and exits non-zero rather than retrying an address that is wrong.

### Stockfish

```sh
make bot-login-stockfish PART=baseline
```

Nothing to start and nothing to pull: the engine is the npm `stockfish` package,
it arrives with `make bot-deps`, and it reaches no **Gateway** — which is most of
the point of having one. The Bot runs the lite single-threaded WASM build as a
child process speaking UCI, so a search never blocks the loop that is watching
the board. A missing engine says so and names `cd bot && npm install`: `bot-deps`
skips `npm install` on a tree that already has `node_modules`, so that is the
likeliest first thing you see.

`stockfish` is the default for **both Parts**, so a fresh clone gets a
Bot-vs-Bot **Game** with no gateway and no model at all: Stockfish 0 against
Stockfish 0, a mirror match that proves the harness rather than the chess. The
**Candidate** is what you then point at a gateway.

One thing that reads as a bug in a **Game** log and is not:

- **It is not reproducible.** `Skill Level` weakens the engine by picking at
  random among near-best moves, so the same **Position** does not give the same
  **Move** twice. At skill 0 from the start Position the search reported
  `pv e2e4` and the engine answered `bestmove e2e3`.

`SKILL` is the only strength dial and defaults to `0`, its floor. Even there it
beats a 3B model convincingly, and a **Baseline** that wins every Game in fifteen
**Moves** measures a **Candidate** as precisely as a wall does.

### The Search

```sh
make bot-login-search PART=candidate
```

This repo's own chess program: `search/`, a top-level package with a board and a
move generator of its own, verified against published perft counts
([ADR-0016](../docs/adr/0016-own-move-generation-not-chess-js.md)). It reaches
no **Gateway**, knows no model, and uses no Stockfish, no neural network, no
opening book and no tablebase — everything it plays comes out of an alpha-beta
search with quiescence, material and piece-square evaluation, and the move
ordering in `search/src/ordering.ts`.

A **Search** answers with a **Shortlist** and never with a **Move**: the Moves
it could not separate, within 50 centipawns of its best, at most five, ordered
best first ([ADR-0015](../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
This Decider plays the head of it. The one exception is a head the *server* has
already refused this **Turn** — the Search is never told about a refusal, so it
would answer the same **Move** for ever; the Decider walks on to the next
Shortlisted Move instead, and a Shortlist with nothing offered left in it is an
`Unusable` answer.

Three things to know from a log line:

- **It takes no keys.** Not a depth, not a node count, not a window: its budget
  is fixed in `src/decider/searching.ts`, for the reason `SKILL` is the only dial
  Stockfish gets.
- **It reads no Clock.** 2,000,000 nodes a **Position**, in a **Game** and in an
  **Assessment** alike, because a budget that varied would make `acpl` depend on
  what else the laptop was doing — and a Game wants that comparability for the
  same reason the bench does
  ([ADR-0019](../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
  The log says it: `search (2M nodes)`, always. A **Bot** nearly out of time
  searches no faster and may lose on **Timeout**, which is accepted and not
  guarded.
- **It runs on a worker thread.** A synchronous search of a second or two would
  block the loop that is watching the board, the socket and the **Game**
  finishing.

It also keeps a **move history** of its own, reconstructed from the Positions
the page paints, so that threefold repetition and the fifty-move rule exist for
it ([ADR-0017](../docs/adr/0017-the-move-history-is-reconstructed-from-painted-positions.md)).
It is best-effort and says so: on any mismatch it is discarded, the board is
reset to what was painted, and the line `move history reset at <fen>` is logged
with the rate so far. A Bot joining a **Game** in progress, a reload and a
missed paint are all the same case — the Search then runs with no repetition
knowledge rather than with false knowledge.

### The guided Decider

```sh
make gateway-up
make bot-login-guided PART=candidate
```

The other half of the Search, and the question this whole feature exists to
answer: **given the few Moves the Search could not separate, does an LLM
choosing between them do better than playing the head?**
([ADR-0015](../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)). It
is the same `search/` package, the same **Shortlist** and the same budget rule as
`search` above, and it differs in one thing: it asks.

It takes **no new keys**. The four `<PART>_BOT_DECIDER_*` gateway keys are the
`llm` Decider's, read unchanged, so a `.env` that can run `llm` can run `guided`
with one word changed — and a run's strength stays reportable as the Decider's
name alone, which is why there is no window key, no candidate count and no node
budget.

What the LLM is shown is in `src/decider/prompt.ts`, and what it is **not** shown
is the point:

- **Each Shortlisted Move, with six plies of its line in SAN**, and
  `describePieces` of the Position the line ends in — so it reads where the
  pieces ended up instead of replaying six plies in its head.
- **Not the score.** It is in the type and omitted from the prompt in exactly one
  place, which `prompt.test.ts` holds. Showing it would make the LLM an expensive
  `argmax`, since the Shortlist is already ordered best first; hiding the lines
  instead would make it guess.
- **Not the legal-move list, and not the opponent's replies.** The Shortlist has
  replaced the first as the thing being chosen from, and the second was a one-ply
  stand-in for exactly the lookahead the Search now does properly. `llm.ts`'s own
  question is unchanged — the `llm` Decider still asks what it always asked.

Two more things to know from a log line:

- **It asks the Search exactly as `search` does.** The Search spends its
  2,000,000 nodes and the ask is bounded by `<PART>_BOT_DECIDER_TIMEOUT_MS` and
  nothing else — there is no **Turn** budget for the two to split, which is what
  a work budget rather than a wall-clock one buys
  ([ADR-0019](../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
- **Ratification.** When the corrections in `llm.ts` are spent and the LLM has
  still not named a Shortlisted Move, the head is played, the line
  `ratifying the head` is logged, and the Move is counted as **ratified** in every
  **Assessment**. It does not throw: there is a perfectly good Move in hand, and
  handing the Turn back would throw the whole search away. A gateway that is
  *down* is a different thing and still stalls the Turn — quietly ratifying a 500
  would turn a broken gateway into a `search` run nobody asked for.

### The model

`<PART>_BOT_DECIDER_MODEL` defaults to **`llama3.2:3b`, served locally by
Ollama** on this machine, which is why playing costs no provider key.

Nothing stops both Parts pointing at the same gateway and model, and nothing is
provided for it either. With both on the EC2 box, both **Clocks** are spending
against one vLLM process serving two sequences, and ADR-0008 means a **Game**
can be lost to that queue. That is a real outcome of a real configuration, not a
bug, and the honest way to see it is the log.

Ollama runs on the **host**, not as a compose service: in a container on macOS
it gets no Metal and generates on the VM's CPU, which is slow enough to make a
**Game** unwatchable. So the **Gateway** reaches back out to
`host.docker.internal:11434` — see the note in `config.yaml` for Linux.

The model is small and not a reasoning one on purpose. A **Decider**'s whole
output is `{"to":"e4"}`, and `src/decider/parse.ts` takes bare JSON only — a
model that thinks out loud in `content` fails the parse and is retried, so
reasoning buys nothing here and costs seconds a call. It plays weakly. That is
expected: the **Decider** is the seam, not the chess.

**The first Move of a run is slow**, because Ollama is loading the model off
disk before it answers. Later Moves are not. That cold load is one of the two
things `.env.example` raises `CANDIDATE_BOT_DECIDER_TIMEOUT_MS` to 60s for —
well above the `20000` an `llm` run defaults to; the other is a queued vLLM
sequence on the EC2 box, whose CPU is the dev machine's rather than the
workload's
([ADR-0010](../docs/adr/0010-the-model-host-matches-the-dev-machine-not-the-workload.md)).
A timeout that fires throws away a whole generation, so it is generous rather
than tight.

### Adding one

`bot/src/decider/` — a file implementing `Decider` (one method, `move`), plus a
name in `KINDS` and a case in `deciderFrom`, both in `decider/index.ts`. If it
needs config of its own, an arm on `DeciderConfig` in `config.ts`; `KINDS` is a
record over that union's `kind`, so a Decider nobody named and a name that is
not a Decider are both compile errors. Nothing else moves. A
different model or provider is not even that: it is an entry in
`bot/gateway/config.yaml` and a `<PART>_BOT_DECIDER_MODEL` pointing at it, because the
Bot only speaks OpenAI-compatible HTTP to one address and knows no provider's
name. The local model was added that way and changed no TypeScript.
## Assessing a Decider

```sh
make assess                     # the Candidate's Decider, as .env configures it
make assess PART=baseline       # the Baseline's — Stockfish by default
make assess SUITE=main          # which Suite; `main` by default
make assess SHARDS=8            # eight processes over one Suite; 1 by default
```

A **Decider** is put through a **Suite** of fixed **Positions**, a **Judge** says
what each chosen **Move** **Cost**, and the **Assessment** is the pass plus
everything needed to know what was measured. No **Game** is played and no win
rate exists — [ADR-0014](../docs/adr/0014-a-decider-is-measured-against-a-judge.md)
is why, and `GLOSSARY.md` defines the four words.

**It needs no `docker compose up`, no seeded Users and no Gateway** unless the
Decider being assessed is the `llm` one. It opens no browser either: it builds a
`Choice` itself and calls `Decider.move()`.

**No new config.** It reads the Part's existing `DECIDER` block —
`<PART>_BOT_DECIDER`, `_MODEL`, `_BASE_URL`, `_KEY`, `_SKILL`, `_TIMEOUT_MS` — so
it assesses precisely the Decider that `make bot-login PART=...` would play with.
`PART=` names that block and nothing more: an Assessment logs nobody in, so
`<PART>_BOT_USERNAME` and `_PASSWORD` are read by neither it nor anything it
calls, and an Assessment has no **Part** in the glossary's sense.

Two files land in `eval/results/<stamp>-<decider>/`: `rows.jsonl`, one line per
Position as it goes, and `summary.md`, the provenance block and the six metrics —
plus, for a Decider that chose from a **Shortlist**, the four columns and the
section below.

**`main` is the Suite that ships**: 200 Positions, exactly half with each
**Colour** to move, sampled one per game from 1822 over-the-board classical games
broadcast on Lichess. `eval/README.md` says where they came from and how to build
another.

### It measures a Decider and never a Bot

The Bot's founding stance is that the UI is the only interface. **The harness
does not hold that stance, because it is not a Bot.** Everything the UI path
exercises is invisible to it: a **Move** the server refuses and excludes
([ADR-0013](../docs/adr/0013-the-bot-predicts-legality-with-its-own-chess-js.md)),
a displaced socket, a board that will not take a click, a **Clock** running out.
A Decider that assesses well can still fail as a Bot, and `make bot-login` is
still the only thing that says otherwise.

### What it records about a Shortlist

An Assessment of `search` or `guided` writes **four more columns** per row and
**one more section** in the summary. Every other Decider's rows are byte-identical
to what they were — the columns are absent, not null — so an `llm` Assessment
from before this existed still compares.

| Column | What it is |
| --- | --- |
| `shortlist` | the **Shortlist** it chose from: the **Moves** in order, best first, with what the **Search** valued each at |
| `chose` | which of them it played, as an index; `0` is the head |
| `ratified` | whether the LLM failed to name a Shortlisted Move and the head was played |
| `headCost` | what the head *would have* Cost, searched only on the Positions where the LLM played something else |

The summary then reports the ratification rate, the disagreement rate, and
`acpl` **over the Positions where the LLM overrode the head** beside what the
head would have Cost on those same Positions:

> The LLM overrode the Search on 34 of 200 positions, costing 41.0 acpl against
> the head's 28.0 on the same positions — 13.0 cp worse than the head on the
> positions it disagreed about.

That last pair is the verdict the feature was built to produce, and nothing else
in this harness can produce it: the head was not played, so no other row and no
other search can say what it would have Cost. It is the one reason the bench
asks the **Judge** twice on some Positions.

The two rates are over the Positions the LLM was **asked** about — the ones whose
Shortlist held more than one Move. A Position with one sound Move is played
unasked, and counting it as one the LLM answered would flatter a Decider whose
LLM never answers.

### Assessing the Engine is the harness's own check

```sh
make assess PART=baseline       # stockfish at Skill Level 0
```

Expected shape: **low but non-zero Cost, near-zero Unusable rate, near-zero
latency**. The harness can be wrong — a sign error in Cost, a **Colour** mix-up,
a FEN mis-parse — and an LLM scoring badly looks exactly like a harness scoring
everything badly. An **Engine** of known strength is the control that separates
the two: a Stockfish Assessment with a high Unusable rate is a harness bug and
never a chess result. It is also the only calibration point there is, since a
Suite yields no Elo.

### Reading two of them

```sh
make assess-compare A=bot/eval/results/<stamp>-<decider> B=bot/eval/results/<stamp>-<decider>
```

**Cost is heavy-tailed** — a handful of blunders dominate the mean — so two
Assessments of the *same* Decider differ, often by more than the change you are
trying to see. So this **declines rather than caveats**, three ways:

| It says | When |
| --- | --- |
| `different suites` | the two **Suites** disagree by name or by hash. No numbers are printed at all: two Suites are two sets of **Positions**, so their means are not two measurements of one thing. |
| `not a real difference` | the 95% intervals overlap. Whatever the two means are. |
| `real` | the intervals are disjoint. It names which Decider is better and by how much. |

A caveat printed under a number is read as a number, which is why the first two
are refusals and exit non-zero rather than hedged answers.

So the first thing to do with this harness is run `make assess` **twice on an
unchanged Decider** and compare those two — the gap between them is the wobble
every later comparison has to clear. Both Deciders are non-deterministic:
`Skill Level` picks among near-best Moves and `llm.ts` sends no `temperature`.
There is deliberately no `REPEATS` flag — if that wobble swamps the interval, the
answer is a larger Suite, not repeats of a small one.

### Sharding it, and what that costs

One process is strictly sequential: one Judge, one Decider, one ask at a time.
200 Positions at ~20s for a local 3B model is over an hour, `main-800` is four
times that, and the Judge's depth-16 search adds to both.

`SHARDS=8` cuts the **Suite** into eight **Shards** — one process each, over
every eighth Position — and they write one **Assessment** between them.
`SHARDS=1` is the default and is the single process this always was.

**A sharded Assessment measures no latency.** Eight `search` processes compete
for the same cores, so `median latency` is `—` in the summary rather than a
number about the contention; every row keeps its own `latencyMs` either way, and
the provenance records the Shard count
([ADR-0021](../docs/adr/0021-an-assessment-may-be-sharded-and-a-sharded-one-measures-no-latency.md)).
For a latency number, run one Shard. The `oracle` Decider reports `—` whatever
the Shard count: its ask is several Judge searches and never a chooser thinking.

**A Shard count changes nothing but the wall time.** It cannot, for a Decider
that carries no state between **Positions**, and the one that did — `stockfish`,
whose engine kept a transposition table across them — now starts a new game on
every Position of an Assessment, as the **Judge** always has. That moved its
numbers once: an `acpl` recorded against `stockfish` before this change is not
comparable to one after it.

**Strided and not contiguous**, because `eval/README.md`'s Suites are assembled
as all the White-to-move Positions and then all the Black: contiguous Shards
would each be one **Colour**.

**A Shard that dies means no `summary.md`.** The surviving `rows.<i>.jsonl` stay
on disk, the run exits non-zero naming the Shard, and nothing resumes — a mean
over the Positions that finished has a denominator nobody chose. A re-run is a
re-run.

### The Judge remembers

Every **Verdict** the Judge gives is cached under `eval/verdicts/`, keyed by the
Judge itself — engine build, depth, skill and the `stockfish` release, all in the
filename — and reused by every later Assessment, by `build-suite`, and by the
`oracle` Decider's own Judge
([ADR-0022](../docs/adr/0022-the-judges-verdicts-are-cached-across-assessments.md)).
A second Assessment of one Decider over one Suite is then nearly free of Judge
time, and two Deciders over the same Suite share the Positions they agree on.

It changes no number. A cached Verdict is not an approximation of the search that
would have produced it: the key pins the build, so the only thing a hit skips is
the seconds. `stockfish` is pinned to an exact version in `package.json` for that
reason — a range can put a different search behind the same filename.

The cache is tracked, derived, and safe to delete: `rm -rf bot/eval/verdicts` and
the next run searches again.

## Adding a Part

`bot/src/part/` — a file implementing `Part` (one method, `begin`), plus one
line in `part/index.ts`. The seam is deliberately isomorphic to `Decider`'s, and
for the same reason: only the step that brings a **Game** into being differs.
Logging in, `waitUntilConnected`, the resume path, `playGame`, the backoff and
the signal handlers are shared, and none of them learns what a Part is.

`begin` answers `"started"` or `"none"` and nothing more — not who it played,
and not whether the credential is still good. Authentication is the loop's to
read, because neither Part has anything to say about it.

## Stopping it

`SIGTERM` is the only thing that logs out, and the only thing that ends a
running Bot. The handler clicks **Log out** in the header and waits for
`/login` before closing the browser, because logging out is a UI act.

(The one other exit is a premise that was wrong before the Bot ever got going:
`BOT_EXPECT_GAME=1` with no **Game** In Progress, below. It closes the browser
without logging out and exits non-zero.)

`Ctrl-C` (`SIGINT`) closes the browser *without* logging out. That is a
disconnect, which [ADR-0007](../docs/adr/0007-disconnecting-does-not-forfeit-a-game.md)
makes a different thing: the **Game** stays In Progress, and starting the Bot
again walks back into it.

`bot/.run/<part>.pid` doubles as a lock, one per **Part**. A second start of the
same Part refuses with `candidate bot already running (pid N)` while that pid is
alive — two Bots on one account would only displace each other's socket. Two
Bots on two accounts each hold their own, which is what makes Bot vs Bot
possible.

`make bot-logout` signals one Part. Stopping the Candidate mid-**Game** leaves
the Baseline sitting in a Game whose **Clock** is still spending
([ADR-0008](../docs/adr/0008-every-game-is-played-on-a-clock.md)), so it will
eventually win on time — stop both if you are done.

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | the lifecycle: lock, browser, signal handlers, retry with backoff |
| `src/bot.ts` | log in, resume-or-watch, begin, play, repeat |
| `src/play.ts` | inside a **Game**: **Turns**, **Moves**, the **Result** |
| `src/decider/` | the **Deciders** and the registry. Knows no selectors. |
| `src/part/` | the **Parts** and the registry. Knows no selectors. |
| `gateway/` | the LiteLLM config the `llm` compose profile mounts |
| `src/page/` | one module per thing the Bot reads or does on the page. **Every selector in the Bot is in here** — nothing above this layer knows a class name. |
| `src/decider/rules.ts` | the only module that imports `chess.js`. Pure. |
| `src/reading.ts` | the wording of a **Result**, which is all the reading left outside `decider/` |
| `src/fatal.ts` | the one failure that is not retried: a wrong premise |
| `src/config.ts` | the `BOT_*` block, and which **Part** the run is |
| `src/eval/` | the bench, the **Judge**, the **Cost** arithmetic, the **Suite** loader, builder and comparison. Opens no browser. |
| `src/engine.ts` | a Stockfish child process speaking UCI, and nothing about **Games**. Shared by the Stockfish Decider and the Judge. |
| `eval/` | the **Suites** and the **Assessments**, both tracked. See `eval/README.md`. |
| `.run/` | a pidfile per **Part**, and `<part>/` for its screenshots and page dumps. Gitignored. |

There is no build: `npm start` is `tsx src/main.ts`, which strips the types and
runs. `npm run typecheck` is `tsc --noEmit` and emits nothing. There is no
`@playwright/test` either — this is a daemon, and a test runner's timeouts are
the opposite of what it needs. `npm test` runs the pure modules — `decider/rules.ts`,
`decider/parse.ts`, `reading.ts` and `config.ts` — under `node:test`, which is
built in, plus the pure half of the harness — `eval/cost.ts`, `eval/suite.ts` and
`eval/stats.ts`. **Nothing spawns an engine and nothing reaches a Gateway under
`npm test`**, which applies doubly to a Judge searching to depth 16. Everything
under `src/page/` is selector-bearing and untested by design. `typescript` and `@types/node` are the only
devDependencies, and neither is loaded at run time.

## Things that look like bugs and are not

- **The Bot runs its own `chess.js`, and the app renders a FEN for it.** Three
  copies of the rules now: the server decides, the browser powers the interface,
  and the Bot proposes what a **Decider** may choose from. None but the server
  is an authority, and a **Move** it refuses is excluded for that **Position**
  rather than retried
  ([ADR-0013](../docs/adr/0013-the-bot-predicts-legality-with-its-own-chess-js.md)).
  The pins in `bot/package.json` and `frontend/package.json` must stay in step:
  a skew is the one way the Bot's prediction and the server's ruling can
  realistically diverge.
- **The Bot no longer clicks a piece to find out where it can go.** It used to
  diff the inline style of all 64 squares to read the destinations the app lit
  up. Handing a **Decider** every **Move** in one question would have meant
  probing every own piece first — sixteen click, repaint, read, unclick cycles
  per **Turn** — and the interface can never show the **Opponent**'s replies at
  all, because it only lights up a piece its own **Player** can pick up.
- **The selection is still waited for.** One click selects, the next plays. The
  first returns before React has committed, and clicking the destination too
  early selects *that* square's piece instead, so `waitForRepaint` watches the
  one square's paint. The paint is not on `[data-square]`: `react-chessboard`
  v5 puts `squareStyles` on a `<div>` *inside* the square, so the square's own
  `style` never changes.
- **The Opponent's replies go missing in check.** Asking for them means handing
  `chess.js` the **Position** with the **Opponent** to move, and while the Bot
  is in check that **Position** is illegal — they could capture a king. The
  prompt says "unknown" rather than showing an empty list, which would claim the
  Opponent has no replies.
- **The LLM can underpromote.** `chess.js` offers all four promotions as
  separate **Moves**, so the fifth character of the answer is the Bot's to click.
  Overriding it with a Queen would put a **Move** on the board that nothing
  chose, which is the one thing the seam exists to prevent.
- **Waiting for an Invite and waiting for a Turn never time out.** Nobody may
  Invite the Bot for hours and an **Opponent** may be offline; the Game simply
  waits (ADR-0007). Short timeouts apply only to what the Bot itself just
  caused: the login form, a click landing, a navigation it triggered.
- **An Invite that arrives mid-Game is ignored.** The Bot does not look at the
  bell until the Game is over, and there is no queue — by then that Invite may
  have been **Cancelled**. Accepted behaviour, not a thing to work around.
- **It never Rejects and never Resigns.** Neither button is named anywhere
  under `src/page/`, so no code path can reach one. Nor does any **Part**
  Cancel.
- **The Candidate does not check who Invited it.** It Accepts the first
  **Invite**, from the Baseline or from you. "Nothing server-side knows a Bot
  from anyone else" would read oddly beside a Bot that refused to play people.
- **An Invite that is never answered is re-sent, and the old one is not
  withdrawn.** The Baseline does not click Cancel, so a Candidate that comes
  back may see more than one **Pending** Invite from it and Accept any of them.
  The rest are superseded, which is a **Cancelled** the server already does.
- **The Baseline waits for ever for a Candidate that is not running.** By
  design: failing fast on an absent **Opponent** would make start order
  load-bearing and turn a slow Candidate login into a crash. It says so once a
  minute.
