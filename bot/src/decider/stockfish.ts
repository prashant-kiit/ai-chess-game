/** A Decider that is an **Engine**: Stockfish, searching the Position itself.
 *
 * It reaches no **Gateway**, knows no model and asks nothing over a network.
 * The npm `stockfish` package ships the engine as WASM with its NNUE weights
 * embedded, and this spawns it as a **child process speaking UCI over stdio** —
 * which is what the package's own `bin` does.
 *
 * **Not in-process.** A WASM search runs on whatever event loop it is given, so
 * an in-process engine would mean that for as long as it thinks, nothing reads
 * the board, nothing answers Playwright and nothing notices the socket being
 * displaced. A child process also dies under the SIGTERM `make bot-logout`
 * sends, which an instance mid-search does not.
 *
 * **The Clocks are ignored.** `choice.clocks` is right there and this asks for a
 * fixed depth, never `go wtime … btime …`. A **Baseline** is a reference, and a
 * reference that searches by wall-clock plays a different Move on a loaded
 * laptop than on an idle one — same Position, different answer, for reasons that
 * have nothing to do with chess.
 *
 * **It is not reproducible, and that is `Skill Level` working as designed.** The
 * setting weakens the engine by picking at random among near-best moves, so the
 * same Position does not give the same Move twice: asked from the start Position
 * at skill 0, the search reported `pv e2e4` and the engine answered
 * `bestmove e2e3`. Said out loud rather than papered over, as `llm.ts` says it
 * sends no `temperature` and is not reproducible across Moves either.
 *
 * **It never defers to another Decider.** A run has one, and this file reaches
 * for no second opinion when the engine will not answer: an unusable answer is
 * asked again of this engine, and a dead process is replaced by another of the
 * same
 * (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`).
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createRequire } from "node:module";

import type { DeciderConfig } from "../config.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import { Transient, Unusable } from "./failures.ts";
import { offeredMove } from "./offered.ts";
import type { Choice, Decider } from "./types.ts";
import { bestmoveFrom } from "./uci.ts";

/** Which of the package's builds to run.
 *
 * Named, not `findEngine()` bare: bare it answers `stockfish-19.js`, the
 * threaded build with a 99 MB `.wasm` beside it. The lite single-threaded one is
 * 1.8 MB, wants no `--experimental-wasm-threads` and no cross-origin isolation,
 * and buys up the search speed this Decider has no use for.
 */
const ENGINE_FILE = "stockfish-19-lite-single.js";

/** How deep to search, every Move.
 *
 * A constant and deliberately not a key. `Skill Level` is the one strength dial
 * in `.env`, because two interacting dials make a run's strength unreportable —
 * "skill 7 at depth 4" is not a number anybody can compare to anything
 * (`.scratch/stockfish-decider/spec.md#how-strong-it-plays`). Eight is some tens
 * of milliseconds on the lite build and far past what skill 0 can exploit.
 */
const DEPTH = 8;

/** How long the handshake gets, separately from a search. A process that has
 *  not said `uciok` in this long has not started. */
const HANDSHAKE_MS = 20_000;

type StockfishConfig = Extract<DeciderConfig, { kind: "stockfish" }>;

export function stockfishDecider(config: StockfishConfig): Decider {
  // One engine per run, built on the first Move and reused. One process per
  // Move would pay the NNUE load on every Turn.
  let engine: Engine | null = null;

  return {
    name: `stockfish (skill ${config.skill})`,

    async move(choice) {
      engine ??= await start(config.skill);

      try {
        return await ask(engine, choice, config.timeoutMs);
      } catch (error) {
        // The answer was unusable but the engine is not: keep it, and let
        // `playGame` ask again.
        if (error instanceof Unusable) throw error;

        // Anything else is the process itself. Forget it, so the next Move
        // starts a fresh one, and call the Turn Transient.
        engine.kill();
        engine = null;
        throw error instanceof Transient ? error : new Transient(messageOf(error));
      }
    },
  };
}

/** One search: the Position in, a Move of ours out. */
async function ask(engine: Engine, choice: Choice, timeoutMs: number): Promise<string> {
  await engine.beginGameIfNew(choice.position);

  engine.send(`position fen ${choice.position}`);
  engine.send(`go depth ${DEPTH}`);

  // `bestmoveFrom` answers `null` for the dozens of `info` lines a search
  // reports on its way, and throws `Unusable` for an engine that says it has no
  // Move in a Position where we were offered several.
  const best = await engine.expect((line) => bestmoveFrom(line) ?? undefined, timeoutMs);

  return offeredMove(best, choice.moves);
}

/** Start the engine and complete the UCI handshake.
 *
 * Each step waits for its acknowledgement before the next is written. Writing
 * the whole sequence at once produces nothing at all — the engine answers
 * `uciok` and `readyok` precisely so a caller knows when it may continue.
 */
async function start(skill: number): Promise<Engine> {
  const engine = new Engine(enginePath());

  await engine.handshake(skill);
  log(`engine ready at skill ${skill}, searching to depth ${DEPTH}`);
  return engine;
}

/** Where the package put the build we want.
 *
 * A `Fatal` and not a retry, for the reason a missing **Gateway** is one: it is
 * the operator's premise turning out to be wrong, and asking again can only
 * re-establish that. `make bot-deps` skips `npm install` on a tree that already
 * has `node_modules`, so this is the likeliest first thing a person sees.
 */
function enginePath(): string {
  const require = createRequire(import.meta.url);
  try {
    const stockfish = require("stockfish") as { findEngine(file: string): string };
    return stockfish.findEngine(ENGINE_FILE);
  } catch (error) {
    throw new Fatal(
      `cannot find the stockfish engine (${messageOf(error)}) — run cd bot && npm install`,
    );
  }
}

/** What a line is worth to whoever is waiting: a value ends the wait,
 *  `undefined` means keep reading, and a throw fails the wait. */
type Read<T> = (line: string) => T | undefined;

type Waiter = {
  read: Read<unknown>;
  settle(value: unknown): void;
  fail(error: Error): void;
};

/** The process, and the one thing reading its output.
 *
 * UCI is line-oriented and strictly ordered: one question, then its answer
 * somewhere in the lines that follow. So there is at most one waiter at a time
 * and `expect` is the only reader — no queue, and nothing racing for `bestmove`.
 */
class Engine {
  private readonly child: ChildProcessWithoutNullStreams;
  /** Whatever has arrived since the last newline. */
  private partial = "";
  private waiter: Waiter | null = null;
  /** Set once the process is gone, so a later `expect` fails at once rather
   *  than waiting out its timeout against a corpse. */
  private dead: Error | null = null;
  /** The fullmove number of the Position last searched — see
   *  `beginGameIfNew`. */
  private fullmove = 0;

  constructor(path: string) {
    // `node <engine file>`, which is exactly what the package's own `bin` runs.
    this.child = spawn(process.execPath, [path], { stdio: ["pipe", "pipe", "pipe"] });

    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.took(chunk));
    // Read and dropped on purpose: an unread stderr fills its pipe and stalls
    // the process. Nothing here is a UCI answer.
    this.child.stderr.resume();

    this.child.on("error", (error) => this.died(new Transient(`engine ${error.message}`)));
    this.child.on("exit", (code, signal) =>
      this.died(new Transient(`engine exited (${signal ?? code ?? "unknown"})`)),
    );
  }

  /** `uci` → `uciok`, the skill, then `isready` → `readyok`. */
  async handshake(skill: number): Promise<void> {
    this.send("uci");
    await this.expect((line) => (line.trim() === "uciok" ? true : undefined), HANDSHAKE_MS);

    this.send(`setoption name Skill Level value ${skill}`);
    await this.ready();
  }

  /** Tell the engine a different **Game** has started, when it has.
   *
   * There is no move history to compare — the app renders no move list, and
   * reading its store is the one thing the Bot may not do — so this goes by the
   * FEN's fullmove number. Within a Game it only ever rises; a Position whose
   * number has not risen is a Game that began again, which is what a run that
   * plays a second Game looks like from in here.
   *
   * Getting this wrong costs search quality and never correctness: a stale
   * transposition table is keyed by Position, so its entries are about
   * Positions, not about which Game they were reached in.
   */
  async beginGameIfNew(position: string): Promise<void> {
    const fullmove = fullmoveOf(position);
    if (fullmove > this.fullmove) {
      this.fullmove = fullmove;
      return;
    }

    this.fullmove = fullmove;
    this.send("ucinewgame");
    await this.ready();
  }

  /** Write one command. Fire-and-forget: every answer worth having comes back
   *  through `expect`. */
  send(command: string): void {
    if (this.dead !== null) throw this.dead;
    this.child.stdin.write(`${command}\n`);
  }

  /** Read lines until one is worth something, the timeout passes, or the
   *  process dies. */
  expect<T>(read: Read<T>, timeoutMs: number): Promise<T> {
    if (this.dead !== null) return Promise.reject(this.dead);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new Transient(`engine said nothing usable in ${timeoutMs}ms`));
      }, timeoutMs);

      const done = (settle: () => void): void => {
        clearTimeout(timer);
        this.waiter = null;
        settle();
      };

      this.waiter = {
        read: read as Read<unknown>,
        settle: (value) => done(() => resolve(value as T)),
        fail: (error) => done(() => reject(error)),
      };
    });
  }

  /** Stop the process. Safe to call twice, and on one that has already gone. */
  kill(): void {
    this.dead ??= new Transient("engine was stopped");
    this.child.kill();
  }

  private async ready(): Promise<void> {
    this.send("isready");
    await this.expect((line) => (line.trim() === "readyok" ? true : undefined), HANDSHAKE_MS);
  }

  /** Split what arrived into lines and offer each to whoever is waiting. */
  private took(chunk: string): void {
    this.partial += chunk;
    const lines = this.partial.split("\n");
    // The last piece has no newline yet: it is the start of the next line.
    this.partial = lines.pop() ?? "";

    for (const line of lines) {
      const waiter = this.waiter;
      if (waiter === null) continue;

      try {
        const value = waiter.read(line);
        if (value !== undefined) waiter.settle(value);
      } catch (error) {
        // `Unusable` from `bestmoveFrom`, which is the answer being wrong and
        // not the engine being broken. `move` keeps the process for that one.
        waiter.fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private died(error: Transient): void {
    this.dead ??= error;
    this.waiter?.fail(this.dead);
  }
}

/** The FEN's sixth field, the fullmove number. `1` for anything unreadable,
 *  which makes an unparseable Position look like a new Game — the safe way to
 *  be wrong, since `ucinewgame` only ever costs a cleared hash. */
function fullmoveOf(position: string): number {
  const field = position.trim().split(/\s+/)[5];
  const value = Number(field);
  return Number.isInteger(value) && value > 0 ? value : 1;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
