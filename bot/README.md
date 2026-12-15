# bot

A **Bot** that plays as a second **User** by driving the real UI in a headful
browser. It logs in, waits for an **Invite**, always **Accepts**, plays legal
**Moves** on its **Turn**, and goes back to watching when the **Game** is
**Finished**. How it chooses a **Move** is its **Decider**: random by default,
or an LLM — see *Deciders* below.

Throwaway: the whole thing deletes with `rm -rf bot/`. The spec is
[`.scratch/playwright-bot/spec.md`](../.scratch/playwright-bot/spec.md).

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

Then, with `docker compose up` running and the Bot's **User** seeded:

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
| `make seed-bot` | creates the Bot's **User**, in the backend container |
| `make bot-login` | runs the Bot in the foreground, on the host |
| `make bot-logout` | `SIGTERM` to `bot/.run/bot.pid` — it clicks **Log out** and exits |
| `make bot-resume` | `bot-login`, asserting a **Game** In Progress was found |
| `make gateway-up` | starts the **Gateway**, for the LLM **Decider** |
| `make ollama-check` | says whether Ollama is serving the model the **Gateway** will ask for |
| `make bot-login-llm` | `bot-login` with the LLM **Decider** instead of random |

`bot-logout` with no pidfile, or a stale one, says so and exits zero: logging
out something that is not running is not an error.

## Config

The `BOT_*` block of the repo's `.env`, which `make seed-bot` reads too, so the
seeded credentials and the login credentials cannot drift. `.env.example` has
the block and the defaults. A value in the environment overrides the file, so
`BOT_HEADFUL=false npm start` works without editing anything.

`BOT_USERNAME` and `BOT_PASSWORD` have no defaults and the Bot refuses to start
without them. `BOT_DECIDER_BASE_URL` and `BOT_DECIDER_MODEL` have none either,
but are only required when `BOT_DECIDER` is not `random` — a missing model with
the LLM selected refuses to start rather than failing at the first **Move**.
`OPENAI_API_KEY` is read by the gateway container and never by the Bot, and is
optional while `BOT_DECIDER_MODEL` names the local model: only the hosted
entries in `bot/gateway/config.yaml` need it, and nothing points at those.
`LITELLM_MASTER_KEY` is the **Gateway**'s own key — it refuses to boot without
one, since it publishes a port on the host. `BOT_DECIDER_KEY` must hold that
same value, because it is what the Bot sends.

`BOT_EXPECT_GAME=1`, which is the only difference `make bot-resume` makes, is a
per-run flag rather than config, so it is not in `.env.example`. With it set,
finding no "Back to your game" link logs `expected a game in progress, found
none` and exits non-zero instead of settling into the lobby.

## Deciders

A **Decider** is what the Bot consults to choose its **Move**. `BOT_DECIDER`
names it, and **exactly one is active for a run**:

| `BOT_DECIDER` | Chooses by |
| --- | --- |
| `random` (default) | picking uniformly among the legal **Moves** |
| `llm` | asking an LLM through a gateway, once, with every legal **Move** in front of it |

There is **no fallback**. With `llm` selected, a gateway that is down means
the Bot waits and keeps asking — it never answers with a random **Move**. A
Decider that fell back would make every run a mixture nobody chose, and the
question the LLM is here to answer would be answered by that mixture.

No **Decider** adjudicates legality. It answers with one of the **Moves** it
was given, and those came from `chess.js` running over the **Position**
([ADR-0013](../docs/adr/0013-the-bot-predicts-legality-with-its-own-chess-js.md)).
The server is still the authority ([ADR-0002](../docs/adr/0002-server-authoritative-chess-rules.md)):
a **Move** it refuses is excluded for that **Position** and the Decider asked
again.

What a **Decider** is shown is a `Choice`: the whole **Position** as FEN, which
**Colour** it is, both **Clocks** as the header renders them, every legal
**Move**, and every **Move** the **Opponent** could reply with. The FEN comes
from `data-fen` on the board, which the app renders for the Bot and nobody else.
The **Moves** played so far are the one thing still unknown — nothing renders a
move list, and reading the app's store is the one thing the Bot may not do — so
the prompt says so rather than letting the model assume it can count repetition.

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

### The model

`BOT_DECIDER_MODEL` defaults to **`llama3.2:3b`, served locally by Ollama** on
this machine, which is why playing costs no provider key. The hosted models are
still in `bot/gateway/config.yaml` and still work — point `BOT_DECIDER_MODEL`
at one and set `OPENAI_API_KEY` — but nothing points at them.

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
disk before it answers. Later Moves are not. This is also why
`BOT_DECIDER_TIMEOUT_MS` stays at 60s, which is far more than the local model
needs — the timeout is sized for the slowest model the **Gateway** can route
to, and a timeout that fires throws away a whole generation.

### Adding one

`bot/src/decider/` — a file implementing `Decider` (one method, `move`), plus
one line in `decider/index.ts`. Nothing else moves. A
different model or provider is not even that: it is an entry in
`bot/gateway/config.yaml` and a `BOT_DECIDER_MODEL` pointing at it, because the
Bot only speaks OpenAI-compatible HTTP to one address and knows no provider's
name. The local model was added that way and changed no TypeScript.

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

`bot/.run/bot.pid` doubles as a lock. A second start refuses with
`bot already running (pid N)` while that pid is alive — two Bots on one account
would only displace each other's socket.

## Layout

| Path | Contents |
| --- | --- |
| `src/main.ts` | the lifecycle: lock, browser, signal handlers, retry with backoff |
| `src/bot.ts` | log in, resume-or-watch, accept, play, repeat |
| `src/play.ts` | inside a **Game**: **Turns**, **Moves**, the **Result** |
| `src/decider/` | the **Deciders** and the registry. Knows no selectors. |
| `gateway/` | the LiteLLM config the `llm` compose profile mounts |
| `src/page/` | one module per thing the Bot reads or does on the page. **Every selector in the Bot is in here** — nothing above this layer knows a class name. |
| `src/decider/rules.ts` | the only module that imports `chess.js`. Pure. |
| `src/reading.ts` | the wording of a **Result**, which is all the reading left outside `decider/` |
| `src/fatal.ts` | the one failure that is not retried: a wrong premise |
| `src/config.ts` | the `BOT_*` block |
| `.run/` | pidfile, screenshots and page dumps. Gitignored. |

There is no build: `npm start` is `tsx src/main.ts`, which strips the types and
runs. `npm run typecheck` is `tsc --noEmit` and emits nothing. There is no
`@playwright/test` either — this is a daemon, and a test runner's timeouts are
the opposite of what it needs. `npm test` runs the pure modules — `decider/rules.ts`,
`decider/parse.ts` and `reading.ts` — under `node:test`, which is built in. `typescript` and `@types/node` are the only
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
  under `src/page/`, so no code path can reach one.
