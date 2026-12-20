/** The **Judge**: an **Engine** asked what a **Position** is worth.
 *
 * **It is not a Decider and must not become one.** A Judge answers what a
 * Position is worth; a Decider answers which **Move** to play. So it is not in
 * the `KINDS` registry, `deciderFrom` cannot build one, and nothing it answers
 * reaches a board — a program that both graded and chose would be grading
 * itself, and "exactly one Decider is active for a run" would stop meaning
 * anything (`.scratch/eval-harness/spec.md#the-judge`).
 *
 * Its strength and its depth are **fixed in code** and never keys. Depth is not
 * a dial for the reason `DEPTH` in `decider/stockfish.ts` is not one: two
 * interacting dials make a number unreportable. And a Judge that varied between
 * **Assessments** would make them incomparable, which is the one thing it exists
 * to prevent.
 *
 * **Its failure is the instrument breaking.** Nothing in here retries, and a
 * Position it could not value is not dropped: a mean over "the Positions the
 * Judge managed" has a denominator nobody chose. `assess.ts` stops the whole
 * Assessment, naming the Position.
 */

import { bestmoveOf } from "../decider/uci.ts";
import { ENGINE_FILE, Engine, enginePath } from "../engine.ts";
import { log } from "../log.ts";
import { type Value, scoreFrom } from "./cost.ts";
import type { JudgeSpec } from "./suite.ts";
import { type Verdict, type Verdicts, verdictsFor } from "./verdicts.ts";

/** `Skill Level` 20: a Judge grades at full strength or it is grading at the
 *  strength of the thing it is grading. */
const SKILL = 20;

/** How deep the Judge searches, every Position.
 *
 * 16 rather than 8 because a Judge that searched as deep as the Decider it
 * grades would be grading work done at its own strength. Fixed in code, for the
 * reason above.
 */
const DEPTH = 16;

/** How long one search gets. Generous: depth 16 on the lite single-threaded
 *  build is seconds, and a Judge that has not answered in two minutes is a
 *  process in trouble rather than one thinking. */
const SEARCH_MS = 120_000;

/** What the Judge says about one Position.
 *
 * **Defined by `verdicts.ts` and re-exported here**, because the cache made a
 * **Verdict** a thing that is stored rather than only returned. Every caller
 * still imports it from the Judge, which is what gives one.
 */
export type { Verdict };

/** Which Judge this is, for a Suite file and an Assessment's provenance. Both
 *  record it so a cached verdict can never be read as some other Judge's. */
export const JUDGE: JudgeSpec = { engine: ENGINE_FILE, depth: DEPTH, skill: SKILL };

/** Start a Judge. One process for the whole Assessment, as `stockfish.ts` keeps
 *  one for a run: the NNUE load is not something to pay 200 times. */
export async function startJudge(): Promise<Judge> {
  const engine = new Engine(enginePath());
  await engine.handshake(SKILL);
  // Memoised per process, so a bench Judge and an Oracle's Judge in the same
  // process share one map and one pending file (`verdicts.ts`).
  const verdicts = verdictsFor(JUDGE);
  log(
    `judge ready at skill ${SKILL}, searching to depth ${DEPTH}, ` +
      `${verdicts.loaded} verdicts already cached`,
  );
  return new Judge(engine, verdicts);
}

export class Judge {
  constructor(
    private readonly engine: Engine,
    private readonly verdicts: Verdicts,
  ) {}

  /** What one Position is worth, and the best Move in it.
   *
   * **`ucinewgame` before every Position.** `stockfish.ts` decides a new
   * **Game** by the FEN's fullmove number rising, which is correct inside a Game
   * and wrong over a **Suite**, where the number jumps around arbitrarily — it
   * would fire on roughly half the Positions and not the other half, for no
   * reason anybody chose. Unrelated Positions share no transposition table worth
   * keeping, and a Judge whose answer depended on which Position preceded it is
   * not a Judge.
   */
  async value(position: string): Promise<Verdict> {
    // **A cached Verdict is not an approximation of this search; it is this
    // search's answer** — the key pins the engine build, its depth and its skill,
    // so the only thing a hit skips is the seconds (ADR-0022).
    const known = this.verdicts.got(position);
    if (known !== undefined) return known;

    this.engine.send("ucinewgame");
    await this.engine.ready();

    this.engine.send(`position fen ${position}`);
    this.engine.send(`go depth ${DEPTH}`);

    // The score arrives on `info` lines throughout the search and the Move on
    // the one `bestmove` line that ends it, so the last score seen before that
    // line is the verdict at the depth asked for. One waiter, one pass over the
    // lines — `Engine` has no queue and nothing else is reading.
    let latest: Value | null = null;
    const answer = await this.engine.expect((line) => {
      latest = scoreFrom(line) ?? latest;
      return bestmoveOf(line) ?? undefined;
    }, SEARCH_MS);

    if (latest === null) {
      // A search that named a Move and never scored anything. Not a chess
      // result and not something to grade against: the instrument is broken.
      throw new Error(`judge searched ${position} and reported no score`);
    }
    const verdict: Verdict = { best: answer.move, value: latest };
    this.verdicts.keep(position, verdict);
    return verdict;
  }

  /** Stop the process. The Assessment is over, one way or another. */
  stop(): void {
    this.engine.kill();
  }
}
