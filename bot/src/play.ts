/** Inside a Game: waiting for a Turn, playing the Move the Decider chose,
 *  leaving when it is over.
 *
 * Knows no selectors — everything it reads or clicks goes through `page/`.
 */

import type { Page } from "playwright";

import { choiceFrom } from "./decider/choice.ts";
import type { Decider } from "./decider/index.ts";
import { Transient, Unusable } from "./decider/failures.ts";
import { log } from "./log.ts";
import * as board from "./page/board.ts";
import * as header from "./page/header.ts";
import { waitForLoginScreen } from "./page/login.ts";
import { CAUSED, PATIENCE, firstOf, isTimeout, sleep } from "./page/waits.ts";
import { type Colour, describeResult } from "./reading.ts";

/** How a Game stopped being the Bot's concern. */
export type GameOutcome =
  /** It reached a Termination, the Result was logged, and the Bot is back in
   *  the lobby. */
  | "finished"
  /** The app took the Bot back to the lobby without a Result. A Game that
   *  ends during an outage does this: `game:ended` went to a socket that was
   *  not there, so the Game is wiped rather than shown with a Result the
   *  server will not name. Nothing to retry, and nothing to log a Result for. */
  | "left"
  /** The User stopped being Authenticated — the server will not take the
   *  credential any more. The caller logs in again. `api/ws.ts` names this
   *  state the same way. */
  | "unauthenticated";

/** How long to watch the square a piece left before calling the Move landed.
 *
 * A Move goes out as one frame over a live socket and a refusal comes back as
 * one, so this is a round trip and not a think. It is paid on every Move, so
 * it is also most of the Bot's pace.
 */
const MOVE_REVERTS_IN = 2_000;

/** How long to leave a board alone that offered no Move at all.
 *
 * Normally that means the Turn changed under us and the next pass settles it:
 * the Position we read was the Opponent's to move, so it generated none of our
 * Moves. It is also what a Position looks like once every Move in it has been
 * refused, and what a Bot that has stopped being able to read the board looks
 * like — so the pause is what keeps one that has gone blind from hammering the
 * app.
 */
const NOTHING_TO_PLAY_PAUSE_MS = 3_000;

/** How long to leave a Decider alone that could not answer.
 *
 * Only the OpenAI Decider ever does this. It has already retried a few times
 * by the time it gives up on one Move, so the Turn comes back here — which is
 * the only place watching for the Game ending, the socket being displaced and
 * the credential going. Round the loop, pause, ask again: forever, and never a
 * Move from some other Decider
 * (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`).
 */
const DECIDER_PAUSE_MS = 5_000;

/** The Moves the app would not take, and the Position they were refused in.
 *
 * Every entry is a Move a rules library called legal and the server did not
 * (ADR-0013) — so in a Bot whose `chess.js` is in step with the frontend's, this
 * stays empty for whole Games. It clears itself when the Position changes,
 * which is every Move.
 */
type Refused = {
  position: string;
  moves: Set<string>;
};

/** Play until the Game is no longer the Bot's to play.
 *
 * It never Resigns: the Resign button is not named anywhere under `page/`, so
 * there is no code path to it. Every failure in here is a retry instead.
 */
export async function playGame(
  page: Page,
  moveDelayMs: number,
  decider: Decider,
): Promise<GameOutcome> {
  await board.waitForBoard(page);
  const own = await board.colour(page);
  log(`game ${board.gameId(page)} as ${own}`);

  // Said once rather than on every Turn: an offline Opponent is a Game that is
  // waiting, not a Game that is wrong, and one line is the whole news.
  let saidOffline = false;
  // Likewise for a board with nothing to play, which would otherwise print a
  // line a second for as long as it lasted.
  let saidNothingToPlay = false;
  const refused: Refused = { position: "", moves: new Set() };

  for (;;) {
    // Not the bell. The Bot does not look at Invites until this Game is over,
    // and an Invite that arrives meanwhile may be gone by then — accepted, and
    // not worked around (`spec.md#one-thing-at-a-time`).
    const what = await firstOf({
      turn: board.waitForMyTurn(page),
      ending: board.waitForEnding(page),
      displaced: header.waitForDisplaced(page),
      unauthenticated: waitForLoginScreen(page),
      left: page.waitForURL("**/lobby", { timeout: PATIENCE }),
    });

    // Nothing yet. The Opponent is thinking, or offline, and the Game waits.
    if (what === null) continue;

    if (what === "unauthenticated") return "unauthenticated";
    if (what === "left") {
      log("game is gone, back to lobby");
      return "left";
    }
    if (what === "displaced") {
      await header.reclaim(page);
      continue;
    }
    if (what === "ending") {
      log(`game over: ${describeResult(await board.endingText(page), own)}`);
      await board.backToLobby(page);
      log("back to lobby, watching");
      return "finished";
    }

    if (!saidOffline && (await board.opponentOffline(page))) {
      log("opponent offline, waiting");
      saidOffline = true;
    }

    await sleep(moveDelayMs);

    let attempt: Attempt;
    try {
      attempt = await playMove(page, own, decider, refused);
    } catch (error) {
      // The Decider could not answer. Not a failure of the app, and not a
      // reason to choose some other way: wait, then ask it again.
      if (!(error instanceof Transient || error instanceof Unusable)) throw error;
      log(`decider gave up on this move (${error.message}), asking again`);
      await sleep(DECIDER_PAUSE_MS);
      continue;
    }

    // A refusal comes straight back round: the Move is excluded now, and the
    // Decider is asked again on a board that has not changed.
    if (attempt !== "nothing") {
      saidNothingToPlay = false;
      continue;
    }

    if (!saidNothingToPlay) {
      log("no move available, waiting");
      saidNothingToPlay = true;
    }
    await sleep(NOTHING_TO_PLAY_PAUSE_MS);
  }
}

/** How one pass at playing a Move turned out. */
type Attempt =
  /** The Move was clicked and the board kept it. */
  | "played"
  /** The Move was clicked and the app put the piece back. Excluded from the
   *  next pass, which comes round immediately. */
  | "refused"
  /** Nothing to play: the painted Position is not ours to move, or it offers no
   *  Move that has not already been refused. */
  | "nothing";

/** Play one Move, the way the Decider says.
 *
 * One question, because the Bot knows the legal Moves before it clicks: the
 * Position is in the board's `data-fen` and `rules.ts` generates from it
 * (ADR-0013). So the Decider is handed every Move at once and answers with one,
 * and choosing the piece and choosing its destination are the same decision.
 *
 * Legality is still not settled here. The list came from a rules library, and a
 * Move the *server* refuses is excluded from `refused` and the Decider asked
 * again — which is what keeps a library that disagrees with the server from
 * costing more than one Move.
 */
async function playMove(
  page: Page,
  own: Colour,
  decider: Decider,
  refused: Refused,
): Promise<Attempt> {
  const position = await board.fen(page);
  // A Position we have not been refused anything in starts with a clean slate.
  // Keyed by the Position and not by the Turn, because that is what a refusal
  // was actually about — and the Position is the thing we can compare.
  if (position !== refused.position) {
    refused.position = position;
    refused.moves.clear();
  }

  const choice = choiceFrom(position, own, await board.clocks(page), refused.moves);
  if (choice === null) return "nothing";

  const uci = await decider.move(choice);
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  // Five characters, not four, when a pawn reached the last rank: the piece it
  // becomes is part of the Move. GLOSSARY.md calls this encoding `uci`.
  const promotion = uci.slice(4);

  const before = (await board.paintOf(page, from)) ?? "";
  await board.clickSquare(page, from);

  // The click has landed but React may not have committed the selection, and
  // clicking the destination before it does selects that square's piece instead.
  if (!(await board.waitForRepaint(page, from, before))) {
    // The board took no notice: the Turn changed under us, or it has stopped
    // accepting input. Not the Decider's Move being wrong, so nothing is
    // refused — the next pass re-reads and settles it.
    log(`board did not take ${from}, waiting`);
    return "nothing";
  }

  await board.clickSquare(page, to);
  if (promotion !== "" && !(await board.promoteIfAsked(page, promotion))) {
    // Our rules library called this a promotion and the app did not ask. The
    // Move has been clicked either way, so `settle` has the last word; said out
    // loud because it is the shape a `chess.js` version skew would take.
    log(`move ${uci} promotes but the app did not ask — are the chess.js pins in step?`);
  }
  log(`move ${uci}`);

  if (await taken(page, from, uci)) return "played";
  refused.moves.add(uci);
  return "refused";
}

/** Watch the square the piece left: true if the Move stuck.
 *
 * A refusal is what `spec.md#never-giving-up` describes: the board snaps back
 * to the Position the server holds. So the Move landing is `from` emptying and
 * staying empty, and the refusal is the piece reappearing on it.
 *
 * The Turn passing is the wrong thing to watch, even though that is how the
 * spec words it. The Opponent may reply inside the round trip — a second Bot
 * does it nearly every time — and then it is our Turn again for a reason that
 * has nothing to do with the Move, and every Move gets logged as refused.
 *
 * Nothing is corrected here. The caller excludes a refused Move and asks the
 * Decider again, which is the retry.
 */
async function taken(page: Page, from: string, uci: string): Promise<boolean> {
  try {
    // The optimistic paint, which the click has already caused — so this is
    // waiting for React to commit, not for the server to answer.
    await board.waitForEmpty(page, from, CAUSED);
  } catch (error) {
    if (!isTimeout(error)) throw error;
    log(`move ${uci} did not register, trying another`);
    return false;
  }

  try {
    await board.waitForOccupied(page, from, MOVE_REVERTS_IN);
  } catch (error) {
    if (!isTimeout(error)) throw error;
    // Still empty, so the server did not send the piece back: it took the Move.
    return true;
  }
  log(`move ${uci} refused, trying another`);
  return false;
}
