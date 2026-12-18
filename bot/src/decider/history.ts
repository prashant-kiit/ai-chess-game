/** The **Moves** played so far, reconstructed from the **Positions** the page
 *  painted.
 *
 * The page renders a Position and nothing else
 * ([ADR-0013](../../../docs/adr/0013-the-bot-predicts-legality-with-its-own-chess-js.md)),
 * so a **Search** that wants to know about threefold repetition and the
 * fifty-move rule has to be told, and the Bot rebuilds what the server already
 * knows ([ADR-0017](../../../docs/adr/0017-the-move-history-is-reconstructed-from-painted-positions.md)).
 *
 * **Best-effort, and it says so.** Every **Turn** the reconstructed Position is
 * compared against the painted one, and on any mismatch the history is
 * discarded and the board reset to what was painted. The Search then runs that
 * Turn with no repetition knowledge rather than with false knowledge — a wrong
 * history is worse than none, because the fifty-move rule and repetition are
 * computed confidently from it.
 *
 * **Desync is normal, not an error path to be made rare.** A missed paint, a
 * reload, a Bot joining a **Game** already in progress: all the same case, all
 * the same branch.
 *
 * It owns no `chess.js` of its own. `rules.ts` is the one module in the Bot that
 * imports the library, and everything in here goes through it — a second import
 * would be a second copy of the rules in the same package.
 */

import { log } from "../log.ts";
import { afterMove, legalMoves } from "./rules.ts";

/** The Position every **Game** starts from, and the only root a history can be
 *  given from.
 *
 * `search()` is handed **Moves**, not Positions, and checks what it is given by
 * replaying it from here (`search/src/search.ts`). So a history whose first
 * Move is not the first Move of the Game cannot be checked by the thing that
 * uses it, and is not offered at all.
 */
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Where the pieces are, whose **Turn** it is, and who may still castle.
 *
 * **The en passant field and the clocks are left out of the comparison.** The
 * server writes the en passant square only when an en passant capture is
 * actually legal and `chess.js` writes it after every double push, so two
 * correct libraries disagree about that field in every Game — comparing it
 * would make a desync out of `1. e4`. The clocks come from our own replay and
 * are not a second opinion about anything.
 */
function identityOf(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 3).join(" ");
}

/** One Bot's reconstruction, for one run.
 *
 * Asked once per Turn, with whatever the page is painting. It answers the Moves
 * played so far, or `undefined` when it cannot vouch for them.
 */
export class MoveHistory {
  /** The Position the reconstruction believes the board is in. */
  private position: string | null = null;
  /** The Moves that got it there, from the start Position. */
  private moves: string[] = [];
  /** Whether `moves` really does start at the start Position. False from the
   *  moment anything did not line up, and until a Game begins again. */
  private rooted = false;

  private turns = 0;
  private desyncs = 0;

  /** The Moves played so far, or `undefined` when the reconstruction has lost
   *  the thread.
   *
   * **Two plies, not one.** A **Decider** is asked only on its own **Turn**
   * (`choiceFrom` answers `null` for a Position that is not ours to move), so
   * two Positions in a row differ by our own **Move** *and* the **Opponent**'s
   * reply. One ply is the **Game**'s first paint to a Bot playing Black, and
   * zero is a Bot asked twice in one Turn — a **Move** the server refused.
   */
  observe(painted: string): readonly string[] | undefined {
    this.turns += 1;

    if (this.position === null) {
      this.reset(painted);
      return this.answer();
    }

    // The same Position: a Bot asked twice, not a Move played twice.
    if (identityOf(this.position) === identityOf(painted)) return this.answer();

    const played = this.movesTo(this.position, painted);
    if (played === undefined) {
      this.reset(painted);
      return this.answer();
    }

    this.moves.push(...played);
    this.position = painted;
    return this.answer();
  }

  /** The history, if it can be vouched for. */
  private answer(): readonly string[] | undefined {
    return this.rooted ? this.moves : undefined;
  }

  /** How often the reconstruction has lost the thread, as a line for the log.
   *  Reported rather than hidden: if the rate is high, the reconstruction is
   *  not worth having, and the number is the only way anybody would know. */
  rate(): string {
    return `${this.desyncs} desync${this.desyncs === 1 ? "" : "s"} in ${this.turns} turns`;
  }

  /** Start again from what is painted.
   *
   * A Game that began again lands exactly here and is rooted again, which is
   * what makes a second Game in one run as good as the first. So does the first
   * paint of a Game to a Bot playing Black, which is one **Move** in: the root
   * is still the start Position, and that one Move is the history.
   */
  private reset(painted: string): void {
    const opening = this.movesTo(START, painted, 1) ?? [];
    const beginning = identityOf(painted) === identityOf(START) || opening.length > 0;

    // A **Game** that began again is not a desync: nothing was lost, because
    // the history of the Game before it was never about this one. A Position no
    // Move explains is, and it is counted and said.
    if (!beginning) {
      this.desyncs += 1;
      log(`move history reset at ${painted} (no move explains this position) — ${this.rate()}`);
    } else if (this.position !== null) {
      log(`move history reset: a new game — ${this.rate()}`);
    }

    this.position = painted;
    this.moves = beginning ? [...opening] : [];
    this.rooted = beginning;
  }

  /** The **Moves** that carry `from` to `to` — one, or a pair — or `undefined`.
   *
   * A pair because that is what a **Turn** is: ours and the **Opponent**'s
   * reply. One because a Game's first paint to a Bot playing Black is a single
   * **Move** in. Never more, and **never a guess**: if two different sequences
   * both arrive at the Position, this answers `undefined` and the caller resets,
   * because a Move nobody played in a history the Search trusts is exactly the
   * false knowledge this file exists to avoid.
   *
   * A single Move and a pair cannot both explain the same Position — they leave
   * opposite sides to move — so the two searches cannot disagree.
   */
  private movesTo(from: string, to: string, plies = 2): readonly string[] | undefined {
    const wanted = identityOf(to);

    for (const uci of this.legal(from)) {
      const after = this.after(from, uci);
      if (after !== undefined && identityOf(after) === wanted) return [uci];
    }
    if (plies < 2) return undefined;

    // The Opponent's reply to each of ours. Several hundred `chess.js` Moves,
    // paid once a Turn against a Search measured in seconds.
    let found: readonly string[] | undefined = undefined;
    for (const ours of this.legal(from)) {
      const between = this.after(from, ours);
      if (between === undefined) continue;

      for (const theirs of this.legal(between)) {
        const after = this.after(between, theirs);
        if (after === undefined || identityOf(after) !== wanted) continue;
        // A second sequence to the same Position: which one was played is not
        // knowable from here, so neither is claimed.
        if (found !== undefined) return undefined;
        found = [ours, theirs];
      }
    }
    return found;
  }

  /** `legalMoves`, which throws for a Position `chess.js` will not load — a
   *  Position from a Game this Bot is not in, say. */
  private legal(fen: string): readonly string[] {
    try {
      return legalMoves(fen);
    } catch {
      return [];
    }
  }

  /** `afterMove`, which throws for a Move the library generated and will not
   *  play. That is a bug in the library and not a reason to stop
   *  reconstructing. */
  private after(fen: string, uci: string): string | undefined {
    try {
      return afterMove(fen, uci);
    } catch {
      return undefined;
    }
  }
}
