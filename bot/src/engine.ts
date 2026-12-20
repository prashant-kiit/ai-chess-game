/** A Stockfish child process speaking UCI, and nothing about **Games**.
 *
 * Lifted out of `decider/stockfish.ts` whole, because a **Judge** needs exactly
 * this and must not have the rest. The spawn, the line reader, the single
 * waiter, `expect`, the handshake and `kill` are the same plumbing whether the
 * answer being waited on is a **Move** to play or a value to grade with; the
 * fullmove rule that decides when a new Game began is a Decider's concern and
 * stayed behind (`.scratch/eval-harness/spec.md#the-plumbing-is-lifted`).
 *
 * At `src/` and not in `decider/` or `eval/` on purpose: it belongs to neither.
 * A Decider importing from `eval/` would make the harness a dependency of
 * playing, and a Judge importing from `decider/` would put it one line from the
 * registry it is defined by being outside of.
 *
 * **Not in-process.** A WASM search runs on whatever event loop it is given, so
 * an in-process engine would mean that for as long as it thinks, nothing reads
 * the board, nothing answers Playwright and nothing notices the socket being
 * displaced. A child process also dies under the SIGTERM `make bot-logout`
 * sends, which an instance mid-search does not.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createRequire } from "node:module";

import { Transient } from "./decider/failures.ts";
import { Fatal } from "./fatal.ts";
import { messageOf } from "./log.ts";

/** Which of the package's builds to run.
 *
 * Named, not `findEngine()` bare: bare it answers `stockfish-19.js`, the
 * threaded build with a 99 MB `.wasm` beside it. The lite single-threaded one is
 * 1.8 MB, wants no `--experimental-wasm-threads` and no cross-origin isolation,
 * and buys up the search speed this Decider has no use for.
 */
export const ENGINE_FILE = "stockfish-19-lite-single.js";

/** Which `stockfish` the file above came out of, read off the installed
 *  package.
 *
 * **`ENGINE_FILE` names a file and not a build.** A different release can put a
 * different search behind the same filename, which is invisible everywhere a
 * **Judge** is recorded by that name — so the version goes in the **Verdict**
 * cache's key, and `package.json` pins it exactly rather than by a range
 * (ADR-0022).
 */
export const ENGINE_VERSION: string = engineVersion();

function engineVersion(): string {
  const require = createRequire(import.meta.url);
  try {
    return (require("stockfish/package.json") as { version: string }).version;
  } catch (error) {
    // The same `Fatal` `enginePath` raises, and for the same reason: an engine
    // the harness cannot identify is an operator premise that turned out to be
    // wrong, and a cached Verdict keyed on "unknown" is one that outlives the
    // build that produced it.
    throw new Fatal(
      `cannot read the stockfish package version (${messageOf(error)}) — run cd bot && npm install`,
    );
  }
}

/** How long the handshake gets, separately from a search. A process that has
 *  not said `uciok` in this long has not started. */
const HANDSHAKE_MS = 20_000;

/** What a line is worth to whoever is waiting: a value ends the wait,
 *  `undefined` means keep reading, and a throw fails the wait. */
export type Read<T> = (line: string) => T | undefined;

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
export class Engine {
  private readonly child: ChildProcessWithoutNullStreams;
  /** Whatever has arrived since the last newline. */
  private partial = "";
  private waiter: Waiter | null = null;
  /** Set once the process is gone, so a later `expect` fails at once rather
   *  than waiting out its timeout against a corpse. */
  private dead: Error | null = null;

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

  /** `isready` → `readyok`. Public because a caller that has just sent an
   *  option or a `ucinewgame` is the only thing that knows it has to wait. */
  async ready(): Promise<void> {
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
        // not the engine being broken. The caller keeps the process for that
        // one.
        waiter.fail(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private died(error: Transient): void {
    this.dead ??= error;
    this.waiter?.fail(this.dead);
  }
}

/** Where the package put the build we want.
 *
 * A `Fatal` and not a retry, for the reason a missing **Gateway** is one: it is
 * the operator's premise turning out to be wrong, and asking again can only
 * re-establish that. `make bot-deps` skips `npm install` on a tree that already
 * has `node_modules`, so this is the likeliest first thing a person sees.
 */
export function enginePath(): string {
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

