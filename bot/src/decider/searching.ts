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

import { type Answer, type Request, type Shortlist, workerPath } from "search";

import { log, messageOf } from "../log.ts";
import { Transient, Unusable } from "./failures.ts";
import { MoveHistory } from "./history.ts";
import type { Choice, Setting } from "./types.ts";

/** What the Search may spend on a **Position**, wherever it is asked.
 *
 * **One budget, and not a key** — strength is not a dial, for the reason `DEPTH`
 * in `stockfish.ts` is not one.
 *
 * 2,000,000 nodes, in an **Assessment** and in a **Game** alike. A budget that
 * varied would make `acpl` depend on what else the laptop was doing, so two
 * Assessments of one unchanged Decider would differ for reasons that are not
 * chess — and a Game wants that comparability for the same reason the bench
 * does: a Search that thinks for ten seconds on a fresh **Clock** and a hundred
 * milliseconds on a nearly empty one is two players under one name, and the
 * Assessment that measured it measured neither of them
 * ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)).
 *
 * **Nothing here reads a Clock.** A **Bot** that is nearly out of time searches
 * no faster and may lose on **Timeout**, which is accepted rather than guarded:
 * a threshold would be a Clock reaching a **Decider** under another name.
 */
const BUDGET_NODES = 2_000_000;

/** What the **Search** calls itself in a name, and the one place it is written.
 *
 * **The budget and the engine version, together.**
 * [ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)
 * chose a node budget so that a run's strength is reportable as the Decider's
 * name alone, and put the node count in the name so a later change to it would
 * be visible in old **Assessments**. A change to the *engine* at the same
 * budget is that same problem wearing different clothes: same name, different
 * player, and every past Assessment silently compared against it. So the
 * version is in the name beside the count, and `search (2M nodes)` without one
 * is `v1` — the Search as it stood before
 * `.scratch/stronger-search/issues/07-the-evaluation.md`.
 *
 * **Bumped when the Search's strength changes, and never for a refactor.** The
 * `repo` line in provenance already records a commit; nobody compares hashes,
 * and the name is what gets read in a table.
 *
 * | | |
 * | --- | --- |
 * | `v1` | material and piece-square tables (written as `search (2M nodes)`) |
 * | `v2` | plus mobility, king safety and pawn structure — **−4.9 cp** over `main-800`, 95% interval −8.8 – −1.0 |
 * | `v3` | the hand-written **Evaluation** replaced by a learned one — ChessAI4F's `nnue_full_h512.bin`, read by `search/src/nnue.ts` (`.scratch/nnue-evaluation/`) — **−16.8 cp** over `main-800`, 95% interval −21.6 – −11.7, at 5.2× the latency |
 */
export const SEARCH_NAME = "2M nodes, v3";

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
 * [ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)
 * — so the deadline for one is deliberately absurd: a twentieth of the slowest
 * rate ever measured here, so only a thread that has stopped searching can
 * reach it, never one that is merely searching slowly. It is a wedge detector
 * and not a budget: the Search stops itself at 2,000,000 nodes.
 *
 * **The learned Evaluation moved it, and had to.** It was 50, a twelfth of the
 * hand-written tables' 636 nodes/ms, which gave every **Turn** 45 seconds. The
 * net runs at 122 nodes/ms, and 74 at the 99th percentile, so 50 was no longer
 * absurd but merely close. It is a twentieth of *that* rate — the net's median —
 * and so 5, which carries a Turn 405 seconds.
 *
 * **It is a twentieth of the normal rate and not of the worst one, which is the
 * honest reading of "slowest" above.** Three of arm B's 800 Turns ran 65, 339
 * and 915 seconds, the last of them at 2.2 nodes/ms, and 405 seconds does not
 * cover that one
 * (`.scratch/nnue-evaluation/issues/05-the-paired-comparison.md`). Covering it
 * would mean a divisor of 0.11 and a five-hour deadline, which is not a wedge
 * detector at all. A Turn that spends fifteen minutes on a budget the Search
 * stops itself at *is* a sick machine, and `Transient` is the right thing to
 * call it; what 50 was doing wrong was firing at rates the net reaches
 * routinely.
 */
const SLOWEST_NODES_PER_MS = 5;

/** One run's Search: a worker thread, a fixed budget and a history.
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

  /** `setting` is read for the history and for nothing else: both Deciders
   *  built on this Search spend the same budget, so there is nothing here for a
   *  Decider with its own LLM call to pay for out of a share of a **Turn**. */
  constructor(setting: Setting) {
    this.history = setting === "assessment" ? null : new MoveHistory();
  }

  /** The Shortlist for this Turn, at the one budget every Turn gets. */
  async shortlist(choice: Choice): Promise<Shortlist> {
    this.searcher ??= start();

    try {
      return await this.searcher.search(
        choice.position,
        BUDGET_NODES,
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

  /** One Shortlist, or a failure.
   *
   * **Nodes and not a `Budget`.** `search/`'s budget is a node count *or* a
   * duration, and the Bot only ever spends the first
   * ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)):
   * a `Budget` here would mean a `"ms" in budget` branch no call site can reach,
   * and the deadline below would stop being the one number it now always is.
   */
  async search(
    position: string,
    nodes: number,
    history: readonly string[] | undefined,
  ): Promise<Shortlist> {
    this.next += 1;
    const request: Request = { id: this.next, position, budget: { nodes }, history };
    const deadline = nodes / SLOWEST_NODES_PER_MS + SLACK_MS;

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
