/** `/game/<id>`: the four reads of `spec.md#playing`, and clicking squares.
 *
 * No `data-testid` is added to the frontend for any of this. All four facts
 * come off markup the app already renders for a person, and if one of them
 * turns out too brittle that is a conversation before a change, not a silent
 * edit to the app.
 */

import type { Page } from "playwright";

import type { Colour, SquareStyles } from "../reading.ts";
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

/** Whether the screen is showing Check.
 *
 * `Game.tsx` renders `.game-check` beside the turn indicator, and only for the
 * side to move — which, when the Bot is asked, is the Bot. So this says "we
 * are in check" and never the Opponent. Read for the Decider's benefit: it is
 * the one thing about the Position the page says out loud that the placement
 * does not.
 */
export async function inCheck(page: Page): Promise<boolean> {
  return (await page.locator(".game-check").count()) > 0;
}

/** Whether the Opponent is shown as offline, so the log can say so once. */
export async function opponentOffline(page: Page): Promise<boolean> {
  return (await page.locator(".game-banner").count()) > 0;
}

/** One square: what stands on it, and how the app has painted it. */
export type Occupant = {
  square: string;
  /** The piece, as `react-chessboard` writes it — `wP`, `bN` — or none. */
  piece: string | null;
  /** The paint `squareStyles` put on this square, selection and destination
   *  highlights included. */
  style: string;
};

/** All 64 squares: what stands on each, and how each is painted.
 *
 * The paint is **not** on the `[data-square]` element. `react-chessboard` v5
 * applies the `squareStyles` a caller gives it to a `<div>` inside the square
 * — the one that wraps the piece — while the square itself keeps the board's
 * own two colours and never changes. Reading the square's own `style` sees a
 * selection highlight never appear, which looks exactly like a board refusing
 * to be clicked. So this reads `:scope > div`, which is that element.
 *
 * One `evaluateAll` rather than 64 `getAttribute` round trips, because with
 * `BOT_SLOWMO_MS` set the latter is twenty seconds per Move. It reads the
 * rendered DOM and nothing else — never the app's stores, which is the line
 * `spec.md#the-ui-is-the-only-interface` draws.
 */
export async function readSquares(page: Page): Promise<Occupant[]> {
  await page.locator("[data-square]").first().waitFor({ state: "attached", timeout: CAUSED });
  return page.locator("[data-square]").evaluateAll((squares) =>
    squares.map((square) => ({
      square: square.getAttribute("data-square") ?? "",
      piece: square.querySelector("[data-piece]")?.getAttribute("data-piece") ?? null,
      style: square.querySelector(":scope > div")?.getAttribute("style") ?? "",
    })),
  );
}

/** Just the paint, keyed by square — the half `litDestinations` diffs. */
export function styles(squares: Occupant[]): SquareStyles {
  return Object.fromEntries(squares.map(({ square, style }) => [square, style]));
}

/** The squares holding one of our own pieces.
 *
 * A piece is ours when its `data-piece` starts with our Colour's letter, which
 * is the same test the board itself applies to decide what may be picked up.
 */
export function ownPieceSquares(squares: Occupant[], own: Colour): string[] {
  const letter = own === "white" ? "w" : "b";
  return squares
    .filter(({ piece }) => piece !== null && piece.startsWith(letter))
    .map(({ square }) => square);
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

/** How long to let React commit a selection before reading the board.
 *
 * Playwright's click returns once the event is dispatched, which is before
 * React has rendered the highlights it causes, so reading all 64 squares right
 * after a click can read the board as it was and see no destinations at all.
 * With `BOT_SLOWMO_MS` set the round trip hides that; at `BOT_SLOWMO_MS=0` it
 * does not, and the Bot would sit logging "no move available" on a board full
 * of legal Moves.
 */
const REPAINT_IN = 2_000;

/** Interval between looks while waiting for that repaint. */
const REPAINT_POLL_MS = 25;

/** Wait for the app to repaint `square`, whose paint was `was`.
 *
 * True once it differs. False if it never does, which means the click did not
 * select anything — a piece that is not ours to move, or a board that has
 * stopped taking input because the Turn changed under us.
 *
 * Polled rather than waited on, because "this element's style attribute is no
 * longer that string" is not something a selector can say.
 */
export async function waitForRepaint(page: Page, square: string, was: string): Promise<boolean> {
  const paint = page.locator(`[data-square="${square}"] > div`).first();
  const until = Date.now() + REPAINT_IN;

  do {
    if ((await paint.getAttribute("style", { timeout: CAUSED })) !== was) return true;
    await new Promise((resolve) => setTimeout(resolve, REPAINT_POLL_MS));
  } while (Date.now() < until);

  return false;
}

/** Click a square. Selecting a piece, playing a Move and deselecting are all
 *  this — the app reads the click in the light of what is already selected. */
export async function clickSquare(page: Page, square: string): Promise<void> {
  await page.locator(`[data-square="${square}"]`).click({ timeout: CAUSED });
}

/** Take the Queen, if a pawn just reached the last rank.
 *
 * Always the Queen, and never Cancel: a cancelled promotion leaves the pawn
 * where it was and the Turn unspent, which is a Move the Bot would have to
 * make all over again.
 */
export async function promoteToQueenIfAsked(page: Page): Promise<boolean> {
  const dialog = page.getByRole("dialog", { name: "Promote to" });
  try {
    await dialog.waitFor({ state: "visible", timeout: GLANCE });
  } catch {
    // The usual case: the Move was not a promotion.
    return false;
  }
  await dialog.getByRole("button", { name: "Queen", exact: true }).click({ timeout: CAUSED });
  return true;
}
