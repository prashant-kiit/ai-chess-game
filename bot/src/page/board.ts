/** `/game/<id>`: the reads of `spec.md#playing`, and clicking squares.
 *
 * All but one come off markup the app already renders for a person, and if one
 * of them turns out too brittle that is a conversation before a change, not a
 * silent edit to the app. The exception is `data-fen`, which the app renders
 * for a Bot and nobody else — that conversation happened, and ADR-0013 is its
 * record.
 */

import type { Page } from "playwright";

import type { Clocks, Colour } from "../reading.ts";
import { CAUSED, PATIENCE } from "./waits.ts";

/** How long to look for the promotion dialog before deciding the Move was not
 *  a promotion. The dialog is React state set by the click that has already
 *  landed, so this is a glance and not a wait — and it is paid on every Move,
 *  nearly all of which are not promotions. */
const GLANCE = 500;

/** Exactly the words the turn indicator uses for our own Turn. The Opponent's
 *  reads "<their username>'s move", so this cannot collide. */
const MY_TURN = /^Your move/;

/** Wait for the board to be there at all, after a navigation we did not make.
 *
 * `.game-colour` and not the board: `/game/<id>` renders "Loading the board…"
 * until the Game has been hydrated, and the Colour is the first of the four
 * reads that exists.
 */
export async function waitForBoard(page: Page): Promise<void> {
  await page.locator(".game-colour").waitFor({ state: "visible", timeout: CAUSED });
}

/** Which Colour the Bot is playing, out of the `(white)` beside its username. */
export async function colour(page: Page): Promise<Colour> {
  const rendered = (await page.locator(".game-colour").innerText({ timeout: CAUSED })).trim();
  if (rendered === "(white)") return "white";
  if (rendered === "(black)") return "black";
  throw new Error(`cannot read a Colour from ${JSON.stringify(rendered)}`);
}

/** The Game's id, read off the address bar, short enough to read in a log.
 *
 * Truncated the way `spec.md#logging` writes it. Nothing matches on this — the
 * Bot plays one Game at a time and never addresses one by id — so the first
 * block is identification enough to line a line up against a server log.
 */
export function gameId(page: Page): string {
  const id = new URL(page.url()).pathname.split("/").pop() ?? "";
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

/** Wait, forever, for it to be the Bot's Turn.
 *
 * Unbounded for the same reason as the Invite wait: an Opponent may be offline
 * and the Game just waits — ADR-0007.
 */
export function waitForMyTurn(page: Page): Promise<void> {
  return page
    .locator(".game-whose-turn")
    .filter({ hasText: MY_TURN })
    .waitFor({ state: "visible", timeout: PATIENCE });
}

/** Wait, forever, for the Game to end. */
export function waitForEnding(page: Page): Promise<void> {
  return page.locator(".game-ending").waitFor({ state: "visible", timeout: PATIENCE });
}

/** The Result and its Termination as the screen words them, for `describeResult`. */
export async function endingText(page: Page): Promise<string> {
  return (await page.locator(".game-result").innerText({ timeout: CAUSED })).trim();
}

/** Leave a Finished Game the way a person does. There is no rematch to press. */
export async function backToLobby(page: Page): Promise<void> {
  await page
    .locator(".game-ending")
    .getByRole("link", { name: "Back to lobby", exact: true })
    .click({ timeout: CAUSED });
  await page.waitForURL("**/lobby", { timeout: CAUSED });
}

/** Whether the Opponent is shown as offline, so the log can say so once. */
export async function opponentOffline(page: Page): Promise<boolean> {
  return (await page.locator(".game-banner").count()) > 0;
}

/** The Position, out of the `data-fen` the board carries.
 *
 * The one fact the app renders for a Bot rather than a person (ADR-0013), and
 * the only one the Bot could not read any other way: castling rights and the en
 * passant square are in no pixel on the screen. It is the *painted* Position —
 * what is on the board right now — and not the store, which the Bot may not
 * read (`spec.md#the-ui-is-the-only-interface`).
 */
export async function fen(page: Page): Promise<string> {
  const value = await page.locator(".game-board").getAttribute("data-fen", { timeout: CAUSED });
  if (value === null || value.trim() === "") {
    throw new Error("the board is not carrying a data-fen \u2014 is the frontend up to date?");
  }
  return value.trim();
}

/** Both Clocks, as the header renders them.
 *
 * Found by the label and not by position in the DOM: the two readouts are the
 * same element with the same class, and "ours is the first one" is a fact about
 * markup order that nothing in the app promises to keep. `Clock.tsx` writes
 * "Your clock: …" for the Bot's own and "<username>'s clock: …" for the
 * Opponent's, which is a distinction made for a screen reader and so is as
 * durable as the readout itself.
 */
export async function clocks(page: Page): Promise<Clocks> {
  const readouts = await page.locator(".game-clock").evaluateAll((spans) =>
    spans.map((span) => ({
      label: span.getAttribute("aria-label") ?? "",
      shown: (span.textContent ?? "").trim(),
    })),
  );

  const own = readouts.find(({ label }) => label.startsWith("Your clock"));
  const opponent = readouts.find(({ label }) => !label.startsWith("Your clock"));
  if (own === undefined || opponent === undefined) {
    throw new Error(`cannot read both clocks from ${JSON.stringify(readouts)}`);
  }
  return { own: own.shown, opponent: opponent.shown };
}

/** Wait, bounded, for a square to empty. */
export function waitForEmpty(page: Page, square: string, timeout: number): Promise<void> {
  return page
    .locator(`[data-square="${square}"] [data-piece]`)
    .waitFor({ state: "detached", timeout });
}

/** Wait, bounded, for a piece to stand on a square. */
export function waitForOccupied(page: Page, square: string, timeout: number): Promise<void> {
  return page
    .locator(`[data-square="${square}"] [data-piece]`)
    .waitFor({ state: "attached", timeout });
}

/** How long to let React commit a selection before clicking the destination.
 *
 * Playwright's click returns once the event is dispatched, which is before
 * React has rendered the selection it causes. Clicking the destination before
 * that commits means the app reads the second click with nothing selected — so
 * it selects the piece standing on the destination instead, and the Move is
 * never played. With `BOT_SLOWMO_MS` set the round trip hides this; at
 * `BOT_SLOWMO_MS=0` it does not.
 */
const REPAINT_IN = 2_000;

/** Interval between looks while waiting for that repaint. */
const REPAINT_POLL_MS = 25;

/** The paint on one square — the `style` the app's `squareStyles` landed on it.
 *
 * **Not** the `[data-square]` element's own style. `react-chessboard` v5 applies
 * `squareStyles` to a `<div>` inside the square, the one that wraps the piece,
 * while the square itself keeps the board's two colours and never changes.
 * Reading the square's own `style` sees a selection highlight never appear,
 * which looks exactly like a board refusing to be clicked.
 */
export function paintOf(page: Page, square: string): Promise<string | null> {
  return page.locator(`[data-square="${square}"] > div`).first().getAttribute("style", {
    timeout: CAUSED,
  });
}

/** Wait for the app to repaint `square`, whose paint was `was`.
 *
 * True once it differs, which is the selection having committed. False if it
 * never does, which means the click selected nothing — a piece that is not ours
 * to move, or a board that has stopped taking input because the Turn changed
 * under us. The caller treats that as a Move not worth clicking a second time.
 *
 * Polled rather than waited on, because "this element's style attribute is no
 * longer that string" is not something a selector can say.
 */
export async function waitForRepaint(page: Page, square: string, was: string): Promise<boolean> {
  const until = Date.now() + REPAINT_IN;

  do {
    if ((await paintOf(page, square)) !== was) return true;
    await new Promise((resolve) => setTimeout(resolve, REPAINT_POLL_MS));
  } while (Date.now() < until);

  return false;
}

/** Click a square. Selecting a piece, playing a Move and deselecting are all
 *  this — the app reads the click in the light of what is already selected. */
export async function clickSquare(page: Page, square: string): Promise<void> {
  await page.locator(`[data-square="${square}"]`).click({ timeout: CAUSED });
}

/** Tell the promotion dialog which piece the pawn becomes, if it is up.
 *
 * `piece` is the fifth character of the Move the Decider chose. `chess.js`
 * offers all four promotions as separate Moves, so underpromotion is a choice
 * the Decider can actually make — and overriding it with a Queen here would
 * put a Move on the board that nothing chose, which is the one thing this seam
 * exists to prevent.
 *
 * Never Cancel: a cancelled promotion leaves the pawn where it was and the Turn
 * unspent, which is a Move the Bot would have to make all over again.
 */
export async function promoteIfAsked(page: Page, piece: string): Promise<boolean> {
  const dialog = page.getByRole("dialog", { name: "Promote to" });
  try {
    await dialog.waitFor({ state: "visible", timeout: GLANCE });
  } catch {
    // The usual case: the Move was not a promotion.
    return false;
  }

  const name = PROMOTION_NAMES[piece];
  if (name === undefined) throw new Error(`not a promotion piece: ${JSON.stringify(piece)}`);
  await dialog.getByRole("button", { name, exact: true }).click({ timeout: CAUSED });
  return true;
}

/** The fifth character of a UCI Move, as the dialog labels its buttons. */
const PROMOTION_NAMES: Record<string, string> = {
  q: "Queen",
  r: "Rook",
  b: "Bishop",
  n: "Knight",
};
