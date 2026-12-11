/** Inside a Game: waiting for a Turn, playing a random Move, leaving when it
 *  is over.
 *
 * Knows no selectors — everything it reads or clicks goes through `page/`.
 */

import type { Page } from "playwright";

import type { Decider } from "./decider/index.ts";
import { Transient } from "./decider/openai.ts";
import { Unusable } from "./decider/parse.ts";
import { boardView } from "./decider/view.ts";
import { log } from "./log.ts";
import * as board from "./page/board.ts";
import * as header from "./page/header.ts";
import { waitForLoginScreen } from "./page/login.ts";
import { CAUSED, PATIENCE, firstOf, isTimeout, sleep } from "./page/waits.ts";
import { type Colour, describeResult, litDestinations } from "./reading.ts";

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

/** How long to leave a board alone that lit nothing up for any own piece.
 *
 * Normally that means the Turn changed under us and the next pass settles it.
 * But it is also what a board the Bot has stopped being able to read looks
 * like, and in that case the pass costs two clicks on every own piece — so the
 * pause is what keeps a Bot that has gone blind from hammering the app.
 */
const NOTHING_LIT_PAUSE_MS = 3_000;

/** How long to leave a Decider alone that could not answer.
 *
 * Only the OpenAI Decider ever does this. It has already retried a few times
 * by the time it gives up on one Move, so the Turn comes back here — which is
 * the only place watching for the Game ending, the socket being displaced and
 * the credential going. Round the loop, pause, ask again: forever, and never
 * a random Move (`.scratch/llm-decider/spec.md#exactly-one-decider`).
 */
const DECIDER_PAUSE_MS = 5_000;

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
  // Likewise for a board that lit nothing up, which would otherwise print a
  // line a second for as long as it lasted.
  let saidNothingLit = false;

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

    let played: boolean;
    try {
      played = await playMove(page, own, decider);
    } catch (error) {
      // The Decider could not answer. Not a failure of the app, and not a
      // reason to choose some other way: wait, then ask it again.
      if (!(error instanceof Transient || error instanceof Unusable)) throw error;
      log(`decider gave up on this move (${error.message}), asking again`);
      await sleep(DECIDER_PAUSE_MS);
      continue;
    }

    if (played) {
      saidNothingLit = false;
      continue;
    }

    if (!saidNothingLit) {
      log("no move available, waiting");
      saidNothingLit = true;
    }
    await sleep(NOTHING_LIT_PAUSE_MS);
  }
}

/** Play one Move, the way the Decider says. False if no own piece lit anything
 *  up, which is the board having nothing to offer rather than the Decider
 *  having nothing to say.
 *
 * Two questions, because the Bot does not know the legal Moves until it has
 * clicked something: the Decider ranks our pieces from the placement alone,
 * and then chooses among the squares the app lit up for the first of them that
 * could be picked up. So the ranking may be wrong about which pieces can move
 * and costs one attempt when it is, and the destination is always legal because
 * those are the only squares offered.
 *
 * Whatever the Decider is, this walk is the same one `playRandomMove` did; the
 * only difference is who decided the order.
 */
async function playMove(page: Page, own: Colour, decider: Decider): Promise<boolean> {
  const resting = await board.readSquares(page);
  const before = board.styles(resting);
  const candidates = board.ownPieceSquares(resting, own);
  if (candidates.length === 0) return false;

  const view = boardView(resting, own, await board.inCheck(page));

  for (const from of await decider.pieces(view, candidates)) {
    await board.clickSquare(page, from);

    // The click has landed but React may not have drawn its consequences yet,
    // and reading the board too early reads it as it was.
    const selected = await board.waitForRepaint(page, from, before[from] ?? "");
    const destinations = selected
      ? litDestinations(before, board.styles(await board.readSquares(page)), from)
      : [];

    if (destinations.length === 0) {
      // Nothing lit up: this piece has no Moves, or the Turn changed under us
      // and the board stopped accepting input. Put it down and try another.
      await board.clickSquare(page, from);
      continue;
    }

    let to: string;
    try {
      to = await decider.destination(view, from, destinations);
    } catch (error) {
      // Put the piece back down before handing the Turn back. A Decider that
      // cannot answer leaves this piece selected otherwise, and the next pass
      // would diff against a board that is already lit — reading the fading
      // highlights of this piece as destinations for the next one.
      await board.clickSquare(page, from);
      throw error;
    }

    await board.clickSquare(page, to);
    // Five characters, not four, when a pawn reached the last rank: the
    // promotion is part of the Move, which is why the piece is on the end of
    // it. GLOSSARY.md calls this encoding `uci`.
    const uci = (await board.promoteToQueenIfAsked(page)) ? `${from}${to}q` : `${from}${to}`;
    log(`move ${uci}`);

    await settle(page, from, uci);
    return true;
  }

  return false;
}

/** Watch the square the piece left, and say so if the piece comes back.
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
 * Nothing is corrected here: the next pass of the loop picks a different
 * random Move, which is the retry.
 */
async function settle(page: Page, from: string, uci: string): Promise<void> {
  try {
    // The optimistic paint, which the click has already caused — so this is
    // waiting for React to commit, not for the server to answer.
    await board.waitForEmpty(page, from, CAUSED);
  } catch (error) {
    if (!isTimeout(error)) throw error;
    log(`move ${uci} did not register, trying another`);
    return;
  }

  try {
    await board.waitForOccupied(page, from, MOVE_REVERTS_IN);
  } catch (error) {
    if (!isTimeout(error)) throw error;
    // Still empty, so the server did not send the piece back: it took the Move.
    return;
  }
  log(`move ${uci} refused, trying another`);
}
