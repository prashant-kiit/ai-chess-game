/** Asking this repo's own **Search** for a **Shortlist**, once per **Turn**.
 *
 * The half of a Search-backed **Decider** that is not a choice: the budget, the
 * worker thread, the reconstructed history, and what to do with a thread that
 * has stopped answering. Both Deciders built on the Search want all four and
 * differ only in what they do with the Shortlist — `search.ts` plays the head,
 * `guided.ts` asks an LLM — so this is here rather than in either of them.
 *
 * It **never chooses**
 * ([ADR-0015](../../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)),
 * which is why it is not a Decider and not in `KINDS`.
 */

import { Worker } from "node:worker_threads";

import { type Answer, type Budget, type Request, type Shortlist, workerPath } from "search";

import { log, messageOf } from "../log.ts";
import { Transient, Unusable } from "./failures.ts";
import { MoveHistory } from "./history.ts";
import type { Choice, Setting } from "./types.ts";

/** What the Search may spend, by what the run is.
 *
 * **Two budget sources, one Search**, and neither is a key — strength is not a
 * dial, for the reason `DEPTH` in `stockfish.ts` is not one.
 *
 * In a **Game** it is wall-clock: a thirtieth of what is left on the **Clock**,
 * never more than ten seconds on a Turn. Thirty Moves of reserve, which is a
 * whole phase of a Game. **The `guided` Decider's LLM call comes out of the same
 * ten seconds** — a Turn is ten seconds of searching *and* asking, not ten of
 * each — which is why there is one budget here and not one per Decider.
 *
 * In an **Assessment** it is **2,000,000 nodes**, fixed in code beside the
 * **Judge**'s `DEPTH` and for the same reason: a wall-clock budget would make
 * `acpl` depend on what else the laptop was doing, and two Assessments of one
 * Decider would differ for reasons that are not chess
 * ([ADR-0018](../../../docs/adr/0018-nodes-on-the-bench-wall-clock-in-a-game.md)).
 */
const BUDGETS = {
  /** Nodes per Position in an Assessment. */
  nodes: 2_000_000,
  /** The most of a Turn's Clock to spend, and the share of it to take. */
  capMs: 10_000,
  share: 30,
  /** What to spend when the Clock could not be read at all. The spec's rule is
   *  `min(remaining / 30, 10s)` and says nothing about a Clock that is not
   *  `mm:ss`, so this is the only number here that is not from the rule — and
   *  it is small, because the way to be wrong about a Clock that might be
   *  nearly out is to spend less and not more. */
  unreadableMs: 250,
} as const;

/** How long past its budget the worker gets before the Turn is `Transient`.
 *
 * The Search stops itself, so this fires only for a worker that is wedged or
 * gone — and then the thread is replaced, as `stockfish.ts` replaces a dead
 * engine process.
 */
const SLACK_MS = 5_000;

/** How slow a machine a **node** budget is still allowed to be running on.
 *
 * A node budget must not be bounded by wall-clock — that is the whole of
 * [ADR-0018](../../../docs/adr/0018-nodes-on-the-bench-wall-clock-in-a-game.md)
 * — so the deadline for one is deliberately absurd: a twentieth of the slowest
 * rate ever measured here, so only a thread that has stopped searching can
 * reach it, never one that is merely searching slowly.
 */
const SLOWEST_NODES_PER_MS = 50;

/** One run's Search: a worker thread, a budget rule and a history.
 *
 * Asked once per Turn and answers a Shortlist. Every failure it raises is one
 * of the two a Decider may — `Unusable` for an answer, `Transient` for a thread
 * — so a Decider built on it adds no error handling of its own.
 */
export class Searching {
  /** One worker per run, started on the first Move and reused. A thread per Move
   *  would pay the module load on every Turn, and `stockfish.ts` makes the same
   *  trade with its engine process.
   *
   * Not named `engine`: an **Engine** chooses and a **Search** does not
   * (`GLOSSARY.md`), and this one answers a **Shortlist**. */
  private searcher: SearchWorker | null = null;

  /** **The history belongs to the Decider that wants it**, not to every Decider:
   *  `Choice` does not grow a field for it, and the `llm` and `stockfish`
   *  Deciders never see one. An Assessment has none at all — its Positions are
   *  unrelated to each other — which is why this is `null` there rather than an
   *  instance that would reset on every row. */
  private readonly history: MoveHistory | null;

  /** `share` is how much of a **Turn**'s Clock this Search may have, for a
   *  Decider that has something else to pay for out of the same Turn —
   *  `guided.ts`'s LLM call. `1` is the whole of it, which is `search.ts`. It
   *  does nothing in an **Assessment**, where the budget is nodes. */
  constructor(
    private readonly setting: Setting,
    private readonly share = 1,
  ) {
    this.history = setting === "assessment" ? null : new MoveHistory();
  }

  /** The Shortlist for this Turn, at this Turn's budget. */
  async shortlist(choice: Choice): Promise<Shortlist> {
    this.searcher ??= start();

    try {
      return await this.searcher.search(
        choice.position,
        budgetFor(choice, this.setting, this.share),
        this.history?.observe(choice.position),
      );
    } catch (error) {
      // The answer was unusable but the thread is not: keep it, and let
      // `playGame` ask again.
      if (error instanceof Unusable) throw error;

      // Anything else is the worker itself. Forget it, so the next Move starts
      // a fresh one, and call the Turn Transient.
      this.searcher.stop();
      this.searcher = null;
      throw error instanceof Transient ? error : new Transient(messageOf(error));
    }
  }
}

/** What to spend on this Turn. Exported for `searching.test.ts`: the Clock rule
 *  is the one piece of chess judgement in this file, and the rest of it is a
 *  worker thread. */
export function budgetFor(choice: Choice, setting: Setting, share = 1): Budget {
  // Nodes, and `share` deliberately ignored: an Assessment has no Clock for a
  // second thing to come out of, and scaling the node budget by who is asking
  // would make two Assessments of one Search incomparable (ADR-0018).
  if (setting === "assessment") return { nodes: BUDGETS.nodes };

  const remaining = remainingMs(choice.clocks.own);
  if (remaining === null) return { ms: Math.round(BUDGETS.unreadableMs * share) };

  // `min(remaining / 30, 10s)`, and no floor under it: a Clock with four
  // seconds left is a Clock that wants a Move now, and a Search given a
  // hundred milliseconds still answers a legal one.
  return { ms: Math.round(Math.min(BUDGETS.capMs, remaining / BUDGETS.share) * share) };
}

/** A **Clock** as the header renders it, in milliseconds, or `null` for
 *  anything that is not `mm:ss`. */
function remainingMs(clock: string): number | null {
  const found = /^(?<minutes>\d+):(?<seconds>[0-5]\d)$/.exec(clock.trim());
  const minutes = Number(found?.groups?.minutes);
  const seconds = Number(found?.groups?.seconds);
  if (!Number.isInteger(minutes) || !Number.isInteger(seconds)) return null;
  return (minutes * 60 + seconds) * 1000;
}

function start(): SearchWorker {
  const worker = new SearchWorker();
  log(`search ready on a worker thread (${workerPath()})`);
  return worker;
}

/** The worker thread, and one search at a time over it.
 *
 * A thin wrapper and deliberately not an `Engine`: `engine.ts` speaks UCI over
 * a child process's stdio, and this is a `MessagePort` carrying one object each
 * way. What the two have in common is being reused for a whole run, which is a
 * sentence and not an abstraction.
 */
class SearchWorker {
  private readonly worker: Worker;
  private next = 0;

  constructor() {
    // `workerPath()` is the package's own `.mjs` entry, which registers the
    // TypeScript loader for the thread before importing the Search: a worker
    // does not inherit the parent's loader, and nothing in this repo is built.
    this.worker = new Worker(workerPath());
    // Nothing else holds the process open for this thread, and a Bot that has
    // finished a Game should exit rather than wait on it.
    this.worker.unref();
  }

  /** One Shortlist, or a failure. */
  async search(
    position: string,
    budget: Budget,
    history: readonly string[] | undefined,
  ): Promise<Shortlist> {
    this.next += 1;
    const request: Request = { id: this.next, position, budget, history };
    const deadline =
      ("ms" in budget ? budget.ms : budget.nodes / SLOWEST_NODES_PER_MS) + SLACK_MS;

    return await new Promise<Shortlist>((resolve, reject) => {
      const timer = setTimeout(() => {
        done();
        reject(new Transient(`the search did not answer within ${deadline}ms`));
      }, deadline);

      const onMessage = (answer: Answer): void => {
        // Not ours: a request we have already given up on. Dropped rather than
        // resolved, because the Position it answers is no longer on the board.
        if (answer.id !== request.id) return;
        done();
        if ("failure" in answer) {
          reject(new Transient(`the search failed: ${answer.failure}`));
          return;
        }
        resolve(answer.shortlist);
      };

      const onError = (error: Error): void => {
        done();
        reject(new Transient(`the search thread failed: ${error.message}`));
      };

      const onExit = (code: number): void => {
        done();
        reject(new Transient(`the search thread exited with ${code}`));
      };

      const done = (): void => {
        clearTimeout(timer);
        this.worker.off("message", onMessage);
        this.worker.off("error", onError);
        this.worker.off("exit", onExit);
      };

      this.worker.on("message", onMessage);
      this.worker.on("error", onError);
      this.worker.on("exit", onExit);
      this.worker.postMessage(request);
    });
  }

  stop(): void {
    void this.worker.terminate();
  }
}
