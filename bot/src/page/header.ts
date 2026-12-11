/** The header every signed-in screen sits under: the log out button, and the
 *  banner another tab's connection raises.
 */

import type { Page } from "playwright";

import { log } from "../log.ts";
import { CAUSED, PATIENCE } from "./waits.ts";

/** Log out by pressing the button a person presses, and wait to land on
 *  `/login`.
 *
 * Only the `SIGTERM` handler calls this. Logging out is a UI act and killing
 * the process is a disconnect, and ADR-0007 makes those two different things:
 * a disconnect leaves the Game In Progress, which is exactly what makes
 * `make bot-resume` work.
 */
export async function logOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out", exact: true }).click({ timeout: CAUSED });
  await page.waitForURL("**/login", { timeout: CAUSED });
}

/** The button that takes the connection back off another tab.
 *
 * The app never reclaims by itself — two tabs doing that would trade the
 * socket forever — so somebody has to press it, and for the Bot that is this.
 */
function reclaimButton(page: Page) {
  return page.locator(".shell-banner").getByRole("button", { name: "Use this tab", exact: true });
}

/** Wait, forever, for this tab to be told another one took the connection. */
export function waitForDisplaced(page: Page): Promise<void> {
  return reclaimButton(page).waitFor({ state: "visible", timeout: PATIENCE });
}

/** Take the connection back, and say so.
 *
 * Here and not at the two call sites, because the lobby and a Game answer a
 * displaced connection identically and had the same three lines in both.
 */
export async function reclaim(page: Page): Promise<void> {
  log("another tab took the connection, taking it back");
  await reclaimButton(page).click({ timeout: CAUSED });
}
