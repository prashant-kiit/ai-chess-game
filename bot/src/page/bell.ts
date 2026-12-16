/** The header's bell, and the Pending Invites behind it.
 *
 * The Candidate always Accepts and never Rejects: the Reject button is not
 * named in this file, so no code path can reach it
 * (`spec.md#watching-for-an-invite`). It is the Candidate's behaviour and no
 * longer every Bot's — the Baseline never reads the bell at all
 * (`.scratch/bot-vs-bot/spec.md#the-candidate-does-not-change`).
 */

import type { Page } from "playwright";

import { CAUSED, PATIENCE } from "./waits.ts";

/** How the bell words an empty list. Waiting for the label to read anything
 *  else is the whole of "is there an Invite?" — it is the count, rendered. */
const NO_INVITES = "0 invites";

/** Wait, forever, for the bell to stop saying nobody has Invited us.
 *
 * Unbounded on purpose: nobody may Invite the Candidate for hours, and that is
 * not an error (`spec.md#watching-for-an-invite`).
 */
export function waitForInvite(page: Page): Promise<void> {
  // The label and not the badge: the badge is hidden at zero, so its absence
  // would also be its state while the bell was still mounting.
  return page
    .locator(`.bell-button:not([aria-label="${NO_INVITES}"])`)
    .waitFor({ state: "attached", timeout: PATIENCE });
}

/** Open the dropdown, Accept the first row, and report who it was from.
 *
 * Null if there was nothing left to Accept. That is a real outcome and not a
 * fault: the last Invite in an open dropdown can be Cancelled or superseded
 * while it is being looked at, and the Bot queues nothing.
 *
 * Accepting is the end of the Bot's involvement in the navigation. Both
 * Players are moved into the Game by `invite:resolved`, so the Bot waits to
 * arrive rather than driving itself there.
 */
export async function acceptFirstInvite(page: Page): Promise<string | null> {
  await page.locator(".bell-button").click({ timeout: CAUSED });

  const row = page.locator(".bell-row").first();
  try {
    await row.waitFor({ state: "visible", timeout: CAUSED });
  } catch {
    // "No invites." — gone between the label changing and the dropdown
    // opening. Close it so the next read is of a bell at rest.
    await page.keyboard.press("Escape");
    return null;
  }

  const inviter = (await row.locator(".bell-inviter").innerText({ timeout: CAUSED })).trim();
  await row.getByRole("button", { name: "Accept", exact: true }).click({ timeout: CAUSED });
  return inviter;
}
