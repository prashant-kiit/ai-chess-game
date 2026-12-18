# Own move generation, not chess.js

The `search/` package generates **Moves** with its own board representation —
a flat array, make/unmake on one mutable board, no allocation in the hot path —
rather than with `chess.js`, which every other part of this repo uses. It is the
fourth implementation of the rules of chess here, after
`backend/app/services/chess_rules.py`, `frontend/src/position.ts` and
`bot/src/decider/rules.ts`, and it arrives in a repo whose own doc comment says
"one module per copy so nothing else can start treating the library as an
authority".

The reason is plies. `chess.js` allocates an object per generated Move and keys
squares by string, which puts it somewhere around 30–80k nodes per second in
Node; a plain representation with make/unmake runs one to two orders of magnitude
faster. At the same budget that is **four or five additional plies**, and four
plies of search is worth more than every move-ordering heuristic and evaluation
term in `.scratch/search-decider/spec.md` put together. A **Search** limited to
`chess.js` speeds would be measured against Stockfish `Skill Level` 0 and lose for
a reason that has nothing to do with any decision in this project.

The price is that the rules in `search/` are this repo's to get right, and a
move generator that is subtly wrong produces a player that is merely mediocre
rather than one that crashes. That price is paid with **perft**: node counts at
each depth from a Position, compared against published values, which catch
castling through check, en passant discovered check, promotion counts and the
rest — the bugs that no game ever surfaces. Depth 6 from the start Position and
five standard test Positions, as the first issue of the feature and before any
search exists to use them. Without that suite this decision is not defensible;
with it, it is a well-trodden one.

`chess.js` keeps every job it has. The server still rules on every Move
([ADR-0002](0002-server-authoritative-chess-rules.md)), the UI still drives
itself from `position.ts`, and `bot/src/decider/rules.ts` still proposes what a
Decider may choose from and reconstructs the move history. `search/` is not a
fourth *authority* — it is a fourth *implementation*, and the one thing it may
never do is settle a legality question: a Move the server refuses is excluded and
the Search asked again, exactly as before
([ADR-0013](0013-the-bot-predicts-legality-with-its-own-chess-js.md)).

## Considered Options

- **`chess.js` throughout `search/`.** One rules implementation per runtime, no
  perft suite to write, and the Search is correct by construction on day one.
  Rejected on plies: the whole feature is gated on beating an engine, and this
  option loses that match on move-generation overhead alone.
- **`chess.js` for generation, own make/unmake.** Looks like a middle path.
  Rejected because it is not one: generation is the cost, and a hybrid keeps it
  while adding the state-consistency bugs of a second board.
- **A WASM move generator from npm.** Fast and someone else's correctness.
  Rejected because it is the same class of dependency as the Stockfish package
  this feature exists to not use, and because a generator fast enough to matter
  is usually bundled with a search, at which point the project is over.
- **Python in the backend, where NumPy lives.** Rejected outright: the Search is
  the **Bot**'s, and every Bot spec to date holds that the Bot causes no server,
  API, schema or UI change.

## Consequences

- A perft suite is load-bearing, not a nicety. It runs in CI with the rest of
  `bot/`'s tests, and a failing perft blocks everything downstream of it —
  because every strength number this feature produces is meaningless if the
  generator is wrong.
- The rules of chess are now written four times in this repo, and they will
  drift. The containment is that only one of the four is an authority and the
  other three say so in their doc comments.
- `search/` is a top-level package and not part of `bot/`, which
  `bot/package.json` declares throwaway. It owns no browser, no network and no
  Playwright, and it survives `rm -rf bot/`.
