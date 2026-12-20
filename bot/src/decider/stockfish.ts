/** A Decider that is an **Engine**: Stockfish, searching the Position itself.
 *
 * It reaches no **Gateway**, knows no model and asks nothing over a network.
 * The npm `stockfish` package ships the engine as WASM with its NNUE weights
 * embedded, and `../engine.ts` spawns it as a **child process speaking UCI over
 * stdio** — which is what the package's own `bin` does.
 *
 * What is left in here is the chess of being a Decider: the depth, the Game
 * rule below, and the one answer a search is asked for. The plumbing is
 * `Engine`, which a **Judge** shares and which knows nothing about **Games**
 * (`.scratch/eval-harness/spec.md#the-plumbing-is-lifted`).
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

import type { DeciderConfig } from "../config.ts";
import { Engine, enginePath } from "../engine.ts";
import { log, messageOf } from "../log.ts";
import { Transient, Unusable } from "./failures.ts";
import { offeredMove } from "./offered.ts";
import type { Choice, Decider, Setting } from "./types.ts";
import { bestmoveFrom } from "./uci.ts";

/** How deep to search, every Move.
 *
 * A constant and deliberately not a key. `Skill Level` is the one strength dial
 * in `.env`, because two interacting dials make a run's strength unreportable —
 * "skill 7 at depth 4" is not a number anybody can compare to anything
 * (`.scratch/stockfish-decider/spec.md#how-strong-it-plays`). Eight is some tens
 * of milliseconds on the lite build and far past what skill 0 can exploit.
 *
 * A depth and never `go wtime … btime …`: a **Baseline** that searched by
 * wall-clock would play a different Move on a loaded laptop than on an idle one
 * — same Position, different answer, for reasons that have nothing to do with
 * chess.
 */
const DEPTH = 8;

type StockfishConfig = Extract<DeciderConfig, { kind: "stockfish" }>;

export function stockfishDecider(config: StockfishConfig, setting: Setting): Decider {
  // One engine per run, built on the first Move and reused. One process per
  // Move would pay the NNUE load on every Turn.
  let engine: GameEngine | null = null;

  return {
    name: `stockfish (skill ${config.skill})`,

    async move(choice) {
      engine ??= await start(config.skill, setting);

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

/** An `Engine` that also knows when a **Game** began again.
 *
 * The rule is a Decider's and only a Decider's: a **Judge** goes through
 * unrelated **Positions** whose fullmove numbers jump around, where this rule
 * would fire on roughly half of them for no reason anybody chose. So it sits
 * here, on top of plumbing that has never heard of a Game.
 */
class GameEngine extends Engine {
  /** The fullmove number of the Position last searched — see
   *  `beginGameIfNew`. */
  private fullmove = 0;

  /** Whether consecutive **Positions** are related at all.
   *
   * **They are not, in an Assessment**, and the fullmove rule below is exactly
   * the rule a **Judge** rejects for that reason: a **Suite**'s numbers jump
   * around, so it fires on roughly half the Positions for no reason anybody
   * chose, and the transposition table carries across unrelated Positions the
   * rest of the time. That was measurable and not theoretical — the same
   * Assessment of `main`'s first forty Positions scored `acpl` 8.8 in one
   * process and 5.7 across eight, because **Shards** change which Positions
   * share a table (ADR-0021). An Assessment is now one `ucinewgame` per
   * Position, like the Judge, and a **Game** keeps the rule it was written for.
   */
  constructor(
    path: string,
    private readonly related: boolean,
  ) {
    super(path);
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
    if (this.related && fullmove > this.fullmove) {
      this.fullmove = fullmove;
      return;
    }

    this.fullmove = fullmove;
    this.send("ucinewgame");
    await this.ready();
  }
}

/** One search: the Position in, a Move of ours out. */
async function ask(engine: GameEngine, choice: Choice, timeoutMs: number): Promise<string> {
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
async function start(skill: number, setting: Setting): Promise<GameEngine> {
  const engine = new GameEngine(enginePath(), setting === "game");

  await engine.handshake(skill);
  log(`engine ready at skill ${skill}, searching to depth ${DEPTH}`);
  return engine;
}

/** The FEN's sixth field, the fullmove number. `1` for anything unreadable,
 *  which makes an unparseable Position look like a new Game — the safe way to
 *  be wrong, since `ucinewgame` only ever costs a cleared hash. */
function fullmoveOf(position: string): number {
  const field = position.trim().split(/\s+/)[5];
  const value = Number(field);
  return Number.isInteger(value) && value > 0 ? value : 1;
}
