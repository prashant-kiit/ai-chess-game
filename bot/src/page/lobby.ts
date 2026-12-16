/** `/lobby`: the way back into a Game, whether the socket is up, and who is on.
 *
 * The list of Online Users is read for two things: whether the app could hear
 * at all, and — by the Baseline Part — to find the Candidate's row and Invite
 * it. No Part ever Rejects, and no Part Cancels.
 */

import type { Page } from "playwright";

import { log } from "../log.ts";
import { CAUSED, PATIENCE, happened, isTimeout } from "./waits.ts";

/** The link into a Game In Progress, which the lobby offers only while there
 *  is one. Clicking it is how the Bot resumes, and is why resuming is not a
 *  second code path (`spec.md#lifecycle`). */
function resumeLink(page: Page) {
  return page.locator(".lobby-notice").getByRole("link", { name: "Back to your game" });
}

/** Wait, forever, for a Game In Progress to be offered. */
export function waitForResumable(page: Page): Promise<void> {
  return resumeLink(page).waitFor({ state: "visible", timeout: PATIENCE });
}

/** How long to let a hydration land before reading "no Game In Progress".
 *
 * A glance and not a wait. The lobby asks `GET /api/games/active` when it
 * mounts and again on every handshake, so by the time the socket is up the
 * answer is in flight or already in; this is only so a slow one is not read as
 * a "no". A late one is not missed either way — `waitForResumable` is one of
 * the things the watching loop races, so it is picked up there instead.
 */
const HYDRATED_BY = 2_000;

/** Whether a Game In Progress is being offered right now.
 *
 * Only meaningful once the socket is up: the link hangs off a hydration, so
 * asking before `waitUntilConnected` would read "no Game" off a lobby that has
 * not been told yet.
 */
export async function isResumable(page: Page): Promise<boolean> {
  return happened(resumeLink(page).waitFor({ state: "visible", timeout: HYDRATED_BY }));
}

/** Go back into the Game In Progress. */
export async function resume(page: Page): Promise<void> {
  await resumeLink(page).click({ timeout: CAUSED });
}

/** The row for one Online User, matched on the username **exactly**: a
 *  substring would make `bot` match `baseline-bot`, and Inviting the wrong
 *  User is a Game against somebody nobody chose.
 *
 * A regex and not `hasText`'s string form, which is a substring match. The
 * username is `[a-zA-Z0-9_-]` by registration's own rule, so nothing in it is
 * regex-special, and it is escaped anyway rather than relying on that.
 */
function userRow(page: Page, username: string) {
  const exact = new RegExp(`^${username.replaceAll(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`)}$`);
  return page
    .locator(".lobby-row")
    .filter({ has: page.locator(".lobby-username", { hasText: exact }) });
}

/** Wait, forever, for a User to appear in the list.
 *
 * The Candidate may not be started yet, and that is not an error — failing fast
 * on a User who is not there would make start order load-bearing and turn a
 * slow login into a crash
 * (`.scratch/bot-vs-bot/spec.md#what-the-baseline-does`).
 */
export function waitForUserRow(page: Page, username: string): Promise<void> {
  return userRow(page, username).waitFor({ state: "visible", timeout: PATIENCE });
}

/** Invite that User, by pressing the button a person presses.
 *
 * `exact`, because the same button reads `Invited` once one is sent and must
 * not be pressed again. It is also `disabled` while this User has a Game In
 * Progress — which is the resume case, and a caller that checks resume first
 * cannot reach it. Playwright waits for the button to be enabled and fails
 * when it is not, which is the loud failure that case deserves rather than a
 * click that lands on nothing.
 */
export async function invite(page: Page, username: string): Promise<void> {
  await userRow(page, username)
    .getByRole("button", { name: "Invite", exact: true })
    .click({ timeout: CAUSED });
}

/** Wait, forever, until the socket is up.
 *
 * Read off the one place the UI says so: the lobby's empty state words itself
 * differently for "connecting", "not connected" and a live socket that has
 * nobody else on it, and a list of Online Users at all means the same thing.
 *
 * It waits for ever, because the backend being down is a person's problem to
 * fix and the Bot's to sit through — `spec.md#never-giving-up`. It says so
 * once a minute rather than once, because the one line it printed an hour ago
 * has scrolled away.
 */
export async function waitUntilConnected(page: Page): Promise<void> {
  const connected = page
    .locator(".lobby-list")
    .or(page.locator(".lobby-empty", { hasText: "Nobody else is online." }))
    .first();

  for (;;) {
    try {
      await connected.waitFor({ state: "visible", timeout: PATIENCE });
      return;
    } catch (error) {
      if (!isTimeout(error)) throw error;
      log("not connected, waiting");
    }
  }
}
