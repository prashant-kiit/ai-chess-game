/** The **Search**: alpha-beta over a **Position**, answering with a
 *  **Shortlist**.
 *
 * **It never chooses.** It says which **Moves** it could not separate and
 * something else picks one — the `search` **Decider** plays the head, the
 * `guided` Decider shows the lines to an LLM
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * Nothing in here is a Decider and `deciderFrom` cannot build one.
 *
 * Synchronous on purpose. A ten-second search blocks Node's event loop and the
 * **Bot** drives Playwright over that loop, so a Game runs it on a worker
 * thread (`worker.ts`) — but the core stays plain, so the tests and perft call
 * it directly with no threading in them.
 *
 * Iterative deepening, quiescence through captures, the move ordering in
 * `ordering.ts`, and an **Evaluation** it is handed rather than one it owns
 * (`evaluation.ts`). No transposition table beyond ordering, no null move, no opening book, no tablebase.
 */

import { Board, boardFrom } from "./board.ts";
import { type Evaluation, evaluationOf } from "./evaluation.ts";
import { NO_MOVE, isUci, uciOf } from "./move.ts";
import { Ordering } from "./ordering.ts";
import { lineOf, sanOf } from "./san.ts";

/** How long the Search may run: nodes **or** wall-clock, never both.
 *
 * Two budgets at once make a number unreportable — "2M nodes or 10 seconds,
 * whichever came first" is not a thing two **Assessments** can be compared on
 * (the `DEPTH` constant in `bot/src/decider/stockfish.ts` takes the same
 * stance).
 */
export type Budget = { nodes: number } | { ms: number };

/** What the Search values a Move at, written the way UCI writes it.
 *
 * The same shape as `bot/src/eval/cost.ts`'s `Value`, copied rather than
 * imported: `search/` depends on nothing, and `bot/` depends on `search/` and
 * not the other way round.
 */
export type Value = { cp: number } | { mate: number };

/** One Move of a Shortlist. */
export type Shortlisted = {
  /** The Move, as the Bot plays it. */
  uci: string;
  /** The Move, as a person reads it. */
  san: string;
  /** Its principal variation, in SAN, this Move first. */
  line: string[];
  /** What the Search values it at. Present in the type and omitted from the
   *  `guided` prompt in exactly one place, so hiding it from an LLM does not
   *  hide it from a log line. */
  score: Value;
};

/** The Moves the Search could not separate, best first, **never empty**. */
export type Shortlist = {
  moves: Shortlisted[];
  /** Nodes actually spent. */
  nodes: number;
  /** The depth of the last completed iteration. */
  depth: number;
};

/** **The cut: a score window with a count cap.** Every Move within 50
 *  centipawns of the best, at most 5 of them.
 *
 * Both in code with this comment and neither a key, because a run's strength
 * must stay reportable as the Decider's name alone, and changing either changes
 * what every past Assessment meant. A window rather than a fixed K: in a
 * Position with one sound Move and thirty losing ones, a fixed K hands two
 * blunders to whatever chooses next.
 */
const WINDOW_CP = 50;
const MAX_SHORTLIST = 5;

/** A mate, in the search's own units. Far above any material score, and `ply`
 *  below it so that a mate in two beats a mate in three. */
const MATE = 30_000;
const INFINITY = 40_000;

/** Deeper than iterative deepening will ever reach on any budget a caller gives
 *  it, and the bound on how long a quiescence check sequence may run. */
const MAX_PLY = 64;

/** How often the budget is looked at. Every node would be a `Date.now()` per
 *  node; this is a few hundred microseconds of slack at the end. */
const CHECK_EVERY = 2048;

/** The start Position, which is the only root a `history` may be given from:
 *  this is the Position it is replayed from to check it
 *  (`bot/src/decider/history.ts` is the other side of that contract). */
export const START_POSITION = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Search a Position and answer with a Shortlist.
 *
 * `history` is the **Moves** played so far, in UCI from the start Position, for
 * threefold repetition. **Optional, and the Search is correct without it** — an
 * **Assessment** has none, which makes the empty case the normal one. A history
 * that does not replay into `position` is discarded rather than trusted: a
 * wrong history is worse than none, because the fifty-move rule and repetition
 * are computed confidently from it.
 */
export function search(
  position: string,
  budget: Budget,
  history?: readonly string[],
): Shortlist {
  return searchCounted(position, budget, history).shortlist;
}

/** Where the budget went, for `bench.ts`.
 *
 * **Not on the `Shortlist`**, which is what a **Decider** receives and has no
 * use for this: a Decider plays a **Move**. It is here because the whole of
 * `.scratch/stronger-search/` is argued from these numbers — a search that
 * reaches depth 5 at two million nodes is either exploding in quiescence or
 * failing to cut in the main search, and which one it is decides what gets
 * built. Permanent rather than added and deleted three times over that work.
 */
export type Counters = {
  /** Every node, quiescence included — the same number the `Shortlist` carries. */
  nodes: number;
  /** Of those, the ones spent inside `quiesce`. */
  qnodes: number;
  /** Nodes at the end of each *completed* iteration, deepest last. The ratio
   *  between consecutive entries is the effective branching factor, which is
   *  the number that says whether the ordering is cutting. */
  iterations: readonly { depth: number; nodes: number }[];
};

/** A search, and where its budget went. `search()` is this with the counters
 *  dropped. */
export function searchCounted(
  position: string,
  budget: Budget,
  history?: readonly string[],
): { shortlist: Shortlist; counters: Counters } {
  const board = boardFrom(position);
  if (history !== undefined && history.length > 0) board.setHistory(keysBefore(history, position));
  const searcher = new Searcher(board, budget, evaluationOf(board));
  const shortlist = searcher.run();
  return { shortlist, counters: searcher.counters() };
}

/** A search to a fixed depth, with the heuristics on or off.
 *
 * **For `ordering.test.ts` and nothing else**, which is why it is not in
 * `index.ts`: the two things it varies are the two things a **Decider** may not
 * vary. A fixed depth is what makes "the heuristics order and do not score"
 * assertable at all — at a fixed *budget* they change the depth reached, which
 * is the entire point of them.
 */
export function searchToDepth(position: string, depth: number, heuristics = true): Shortlist {
  const board = boardFrom(position);
  return new Searcher(board, { nodes: Number.POSITIVE_INFINITY }, evaluationOf(board), heuristics, depth).run();
}

class Searcher {
  private readonly ordering: Ordering;
  /** One move list per ply, reused: the generator appends to an array the
   *  caller owns, so the caller owns one per ply and no node allocates. */
  private readonly lists: number[][] = [];
  /** The principal variation, triangular. */
  private readonly pv = new Int32Array(MAX_PLY * MAX_PLY);
  private readonly pvLength = new Int32Array(MAX_PLY);

  private nodes = 0;
  /** Of `nodes`, the ones spent in `quiesce`. Counted separately and never
   *  instead: a quiescence node is a node, and the budget is one budget. */
  private qnodes = 0;
  private readonly iterations: { depth: number; nodes: number }[] = [];
  private stopped = false;
  private readonly deadline: number;
  private readonly nodeLimit: number;

  constructor(
    private readonly board: Board,
    budget: Budget,
    /** Chosen once, here, and never per node. */
    private readonly evaluate: Evaluation,
    heuristics = true,
    private readonly maxDepth = MAX_PLY - 1,
  ) {
    this.ordering = new Ordering(heuristics);
    this.nodeLimit = "nodes" in budget ? budget.nodes : Number.POSITIVE_INFINITY;
    this.deadline = "ms" in budget ? Date.now() + budget.ms : Number.POSITIVE_INFINITY;
    for (let ply = 0; ply <= MAX_PLY; ply++) this.lists.push([]);
  }

  /** Where the budget went. Valid once `run` has returned. */
  counters(): Counters {
    return { nodes: this.nodes, qnodes: this.qnodes, iterations: this.iterations };
  }

  run(): Shortlist {
    this.ordering.clear();

    const root: number[] = [];
    this.board.moves(root);

    // A Position with nothing to choose from. The Bot never asks in one — it
    // does not ask when `choice.moves` is empty — but a Shortlist is never empty
    // and this is the one case where that cannot be honoured, so it is said
    // rather than guessed at.
    if (root.length === 0) {
      return { moves: [], nodes: 0, depth: 0 };
    }

    // One legal Move: there is nothing to search. The Shortlist holds exactly
    // that Move, and the caller keeps the budget a search would have spent
    // proving what the generator already said.
    //
    // The score is the **static** evaluation of the Position the Move leads to,
    // and `depth` is 0 to say so. A searched score would cost the seconds this
    // branch exists to save, and a fabricated `0` would be a Position reported
    // as equal when it may be mate next Move.
    if (root.length === 1) {
      const only = root[0] ?? NO_MOVE;
      this.board.make(only);
      const score = -this.evaluate(this.board);
      this.board.unmake();

      return {
        moves: [
          {
            uci: uciOf(only),
            san: sanOf(this.board, only),
            line: lineOf(this.board, [only]),
            score: { cp: score },
          },
        ],
        nodes: 0,
        depth: 0,
      };
    }

    let answer: Shortlist | null = null;
    let scores: Int32Array = new Int32Array(root.length);
    let previousPv: number[] = [];

    for (let depth = 1; depth <= this.maxDepth; depth++) {
      const iteration = this.iterate(root, depth, previousPv);
      // **The last completed iteration, never a half-finished one.** A
      // half-finished depth has searched the first Moves deeper than the rest,
      // so its ordering is a lie.
      if (this.stopped) break;

      scores = iteration.scores;
      answer = this.shortlistOf(root, iteration.scores, iteration.lines, depth);
      // After the `stopped` check above, so only completed iterations are
      // recorded: a half-finished depth's node count is not a depth's cost.
      this.iterations.push({ depth, nodes: this.nodes });

      // The line of this iteration's *best* Move, which is not necessarily the
      // first one searched: the order came from the iteration before, and this
      // one may have overturned it. Seeding the next iteration with the wrong
      // line costs exactly the largest single win in move ordering.
      previousPv = iteration.lines[bestIndexOf(iteration.scores)] ?? [];

      // Ordered best first for the next iteration: the largest single win in
      // the whole of move ordering is searching last iteration's best Move
      // first.
      sortByScore(root, scores);

      // A forced mate shortlists alone and there is nothing deeper to learn.
      if (Math.abs(scores[0] ?? 0) > MATE - MAX_PLY) break;
      if (this.outOfBudget()) break;
    }

    // The budget ran out inside depth 1, which only a very small node budget
    // does. The first iteration's ordering is the generator's, which is weak
    // but not a lie, so it is answered rather than nothing.
    answer ??= this.shortlistOf(root, scores, root.map((move) => [move]), 0);
    return { ...answer, nodes: this.nodes };
  }

  /** One iteration of iterative deepening: every root Move at `depth`.
   *
   * Each Move is searched with a window opening just below the best so far, so
   * a Move that cannot reach the Shortlist fails low and costs almost nothing,
   * and every Move that can reach it gets an exact score.
   */
  private iterate(
    root: readonly number[],
    depth: number,
    previousPv: readonly number[],
  ): { scores: Int32Array; lines: number[][] } {
    const scores = new Int32Array(root.length);
    const lines: number[][] = [];
    let best = -INFINITY;

    for (const [index, move] of root.entries()) {
      const alpha = best === -INFINITY ? -INFINITY : best - WINDOW_CP - 1;

      this.board.make(move);
      const score = -this.negamax(depth - 1, -INFINITY, -alpha, 1, previousPv, move === previousPv[0]);
      this.board.unmake();

      if (this.stopped) return { scores, lines };

      scores[index] = score;
      lines[index] = [move, ...this.lineAt(1)];
      if (score > best) best = score;
    }

    return { scores, lines };
  }

  /** Negamax with alpha-beta. Fail-soft: a Move that fails low comes back with
   *  a bound rather than with `alpha`, which is what lets the root tell "below
   *  the window" from "exactly at it". */
  private negamax(
    depth: number,
    alpha: number,
    beta: number,
    ply: number,
    previousPv: readonly number[],
    followPv: boolean,
  ): number {
    this.pvLength[ply] = ply;

    if (this.countNode()) return 0;

    // **Draws, from inside the tree.** Threefold repetition only when a history
    // was given; the fifty-move rule and insufficient material always.
    if (
      this.board.repetitions() >= 3 ||
      this.board.halfmove >= 100 ||
      this.board.insufficientMaterial()
    ) {
      return 0;
    }

    if (depth <= 0) return this.quiesce(alpha, beta, ply);

    const moves = this.lists[ply] ?? [];
    moves.length = 0;
    this.board.moves(moves);

    // Checkmate and stalemate, told apart by one question. Stalemate is 0 and
    // not a loss, which is the whole of the difference.
    if (moves.length === 0) return this.board.inCheck() ? -MATE + ply : 0;

    const pvMove = followPv ? (previousPv[ply] ?? NO_MOVE) : NO_MOVE;
    this.ordering.sort(this.board, moves, ply, pvMove, this.board.lastMove());

    let best = -INFINITY;
    for (const move of moves) {
      this.board.make(move);
      const score = -this.negamax(
        depth - 1,
        -beta,
        -alpha,
        ply + 1,
        previousPv,
        followPv && move === pvMove,
      );
      this.board.unmake();

      if (this.stopped) return 0;
      if (score <= best) continue;

      best = score;
      if (score > alpha) {
        alpha = score;
        this.extendPv(ply, move);
      }
      if (alpha >= beta) {
        // A cut-off. What caused it is worth remembering three ways, and worth
        // nothing at all as an opinion about the score.
        this.ordering.cutoff(move, ply, depth, this.board.lastMove());
        break;
      }
    }

    return best;
  }

  /** Quiescence: play out the captures until the Position is quiet.
   *
   * **Not optional and not a refinement.** Without it a fixed depth walks into
   * a recapture it cannot see — a Queen takes a defended pawn, the search
   * counts the pawn, and the Queen comes off one ply past the horizon.
   *
   * Checks are searched too, but only as evasions: in check there is no
   * standing pat, because "I could just stop here" is not available to a side
   * that has to answer.
   */
  private quiesce(alpha: number, beta: number, ply: number): number {
    this.qnodes += 1;
    if (this.countNode()) return 0;
    if (ply >= MAX_PLY - 1) return this.evaluate(this.board);

    const moves = this.lists[ply] ?? [];
    moves.length = 0;

    const checked = this.board.inCheck();
    let best = -INFINITY;
    if (checked) {
      this.board.moves(moves);
      if (moves.length === 0) return -MATE + ply;
    } else {
      // Stand pat: the side to move is not obliged to capture, so the quiet
      // evaluation is a floor under everything below.
      best = this.evaluate(this.board);
      if (best >= beta) return best;
      if (best > alpha) alpha = best;
      this.board.captures(moves);
    }

    this.ordering.sort(this.board, moves, ply, NO_MOVE, this.board.lastMove());

    for (const move of moves) {
      this.board.make(move);
      const score = -this.quiesce(-beta, -alpha, ply + 1);
      this.board.unmake();

      if (this.stopped) return 0;
      if (score <= best) continue;
      best = score;
      if (score > alpha) alpha = score;
      if (alpha >= beta) break;
    }

    return best;
  }

  /** Count a node, and say whether the budget has just run out. */
  private countNode(): boolean {
    this.nodes += 1;
    if (this.nodes % CHECK_EVERY === 0 && this.outOfBudget()) this.stopped = true;
    return this.stopped;
  }

  private outOfBudget(): boolean {
    return this.nodes >= this.nodeLimit || Date.now() >= this.deadline;
  }

  /** `move`, then the line the child found. */
  private extendPv(ply: number, move: number): void {
    this.pv[ply * MAX_PLY + ply] = move;
    const childLength = this.pvLength[ply + 1] ?? ply + 1;
    for (let i = ply + 1; i < childLength; i++) {
      this.pv[ply * MAX_PLY + i] = this.pv[(ply + 1) * MAX_PLY + i] ?? NO_MOVE;
    }
    this.pvLength[ply] = childLength;
  }

  /** The principal variation found below `ply`, as Moves. */
  private lineAt(ply: number): number[] {
    const line: number[] = [];
    const length = this.pvLength[ply] ?? ply;
    for (let i = ply; i < length; i++) {
      const move = this.pv[ply * MAX_PLY + i] ?? NO_MOVE;
      if (move === NO_MOVE) break;
      line.push(move);
    }
    return line;
  }

  /** The cut, applied: within the window, capped, ordered best first. */
  private shortlistOf(
    root: readonly number[],
    scores: Int32Array,
    lines: readonly number[][],
    depth: number,
  ): Shortlist {
    const ranked = root
      .map((move, index) => ({ move, score: scores[index] ?? -INFINITY, line: lines[index] ?? [move] }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0]?.score ?? 0;

    // **A forced mate shortlists alone.** A mate score is not within 50cp of
    // anything, so the window already excludes every Move that does not mate;
    // the several Moves that mate in the same number are equal and the head is
    // kept, because there is nothing for anything downstream to choose between
    // and asking an LLM could only introduce a mistake.
    const chosen =
      Math.abs(best) > MATE - MAX_PLY
        ? ranked.slice(0, 1)
        : ranked.filter((entry) => best - entry.score <= WINDOW_CP).slice(0, MAX_SHORTLIST);

    return {
      moves: chosen.map((entry) => ({
        uci: uciOf(entry.move),
        san: sanOf(this.board, entry.move),
        line: lineOf(this.board, entry.line),
        score: valueOf(entry.score),
      })),
      nodes: this.nodes,
      depth,
    };
  }
}

/** Which of the root Moves scored best. */
function bestIndexOf(scores: Int32Array): number {
  let best = 0;
  for (let i = 1; i < scores.length; i++) {
    if ((scores[i] ?? 0) > (scores[best] ?? 0)) best = i;
  }
  return best;
}

/** A search score as UCI writes it: centipawns, or the number of **Moves** to
 *  mate. */
function valueOf(score: number): Value {
  if (Math.abs(score) > MATE - MAX_PLY) {
    const plies = MATE - Math.abs(score);
    const moves = Math.ceil(plies / 2);
    return { mate: score > 0 ? moves : -moves };
  }
  return { cp: score };
}

/** Sort `moves` by `scores`, both in place, best first. */
function sortByScore(moves: number[], scores: Int32Array): void {
  const order = moves
    .map((move, index) => ({ move, score: scores[index] ?? 0 }))
    .sort((a, b) => b.score - a.score);
  for (const [index, entry] of order.entries()) {
    moves[index] = entry.move;
    scores[index] = entry.score;
  }
}

/** The Zobrist keys of the Positions the **Moves** played so far passed
 *  through, for threefold repetition.
 *
 * Replayed from the start Position, and **checked**: a history that does not
 * arrive at `position` is not this Game's, so it is dropped entirely. The Bot
 * does its own comparison and resets on any mismatch
 * (`bot/src/decider/history.ts`); this is the same check on the other side of
 * the seam, because the cost of being wrong is a draw claimed in a won
 * Position.
 */
function keysBefore(history: readonly string[], position: string): number[] {
  const board = boardFrom(START_POSITION);
  const keys: number[] = [];
  const moves: number[] = [];

  for (const uci of history) {
    keys.push(board.key);
    moves.length = 0;
    board.moves(moves);
    const move = moves.find((candidate) => isUci(candidate, uci));
    if (move === undefined) return [];
    board.make(move);
  }

  return board.fen() === position ? keys : [];
}
