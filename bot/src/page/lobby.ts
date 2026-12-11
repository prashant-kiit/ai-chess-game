/** `/lobby`: the way back into a Game, and whether the socket is up.
 *
 * The Bot never Invites anybody, so the list of Online Users on this screen is
 * read for one thing only — whether the app could hear at all.
 */

import type { Page } from "playwright";

import { log } from "../log.ts";
import { CAUSED, PATIENCE, isTimeout } from "./waits.ts";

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
  try {
    await resumeLink(page).waitFor({ state: "visible", timeout: HYDRATED_BY });
    return true;
  } catch (error) {
    if (isTimeout(error)) return false;
    throw error;
  }
}

/** Go back into the Game In Progress. */
export async function resume(page: Page): Promise<void> {
  await resumeLink(page).click({ timeout: CAUSED });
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
