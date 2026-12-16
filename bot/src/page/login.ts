/** The login form at `/login`, and being thrown back to it.
 *
 * The Bot logs in through this form every start, which is only possible
 * because the context is fresh: a persistent profile would keep `chess.token`
 * and `RedirectIfAuthed` would send it straight to `/lobby`, so the one screen
 * this exercises would never be seen again (`spec.md#the-ui-is-the-only-
 * interface`).
 */

import type { Page } from "playwright";

import { CAUSED, PATIENCE, firstOf, happened } from "./waits.ts";

/** Fill the form and submit it, landing on `/lobby`.
 *
 * `appUrl` is navigated to directly rather than clicked into: this is the one
 * navigation the Bot performs itself, because there is no page before it.
 *
 * It does nothing if the context is already Authenticated. That is not the
 * first start — a fresh context holds no token — it is every retry after one:
 * `RedirectIfAuthed` sends a context that still holds `chess.token` straight
 * to `/lobby`, where there is no form to fill. Insisting on the form there
 * would time out, which is itself an unexpected failure, and the retry would
 * never get past it.
 */
export async function logIn(
  page: Page,
  appUrl: string,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(`${appUrl}/login`, { timeout: CAUSED });

  const usernameField = page.locator("#username");
  const arrived = await firstOf({
    form: usernameField.waitFor({ state: "visible", timeout: CAUSED }),
    alreadyAuthenticated: page.waitForURL("**/lobby", { timeout: CAUSED }),
  });
  if (arrived === null) throw new Error("neither the login form nor the lobby appeared");
  if (arrived === "alreadyAuthenticated") return;

  await usernameField.fill(username, { timeout: CAUSED });
  await page.locator("#password").fill(password, { timeout: CAUSED });
  await page.getByRole("button", { name: "Log in", exact: true }).click({ timeout: CAUSED });
  await page.waitForURL("**/lobby", { timeout: CAUSED });
}

/** Wait, forever, for the app to put the Bot back on the login screen.
 *
 * It does that when the server stops accepting the credential, which is a
 * thing to log in again after and not a thing to fail on.
 */
export function waitForLoginScreen(page: Page): Promise<void> {
  return page.waitForURL("**/login", { timeout: PATIENCE });
}

/** How long to let a navigation that is already under way land.
 *
 * A glance and not a wait: the caller asks this only after something else
 * finished, so `/login` is either here or it is not. The window is for the one
 * race — the app navigating in the same instant the caller's own wait expired
 * — which a synchronous read of the URL would miss, leaving the Bot waiting for
 * a lobby that is not coming.
 */
const BOUNCED_BY = 2_000;

/** Whether the app has put the Bot back on the login screen right now.
 *
 * The question `waitForLoginScreen` asks, asked of the present rather than of
 * the next minute. The watching loop needs it because a Part reports only
 * whether a Game began: authentication is not a Part's to speak about
 * (`.scratch/bot-vs-bot/spec.md#the-seam`).
 */
export async function isOnLoginScreen(page: Page): Promise<boolean> {
  return happened(page.waitForURL("**/login", { timeout: BOUNCED_BY }));
}
