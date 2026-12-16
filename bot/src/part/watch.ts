/** The three waits every Part shares, raced against the one that is its own.
 *
 * A Part differs in exactly one wait — the Candidate watches the bell, the
 * Baseline watches for the Candidate's row — and these three come with it
 * either way: a Game In Progress back in the lobby's hands, another tab taking
 * the connection, and the credential going. Said once, because two copies of
 * it are two things that can drift.
 */

import type { Page } from "playwright";

import * as header from "../page/header.ts";
import * as lobby from "../page/lobby.ts";
import { waitForLoginScreen } from "../page/login.ts";
import { firstOf } from "../page/waits.ts";

/** Race `mine` against the shared three. `"mine"` is the Part's own wait
 *  finishing; everything else is `"none"`, which the caller's caller sorts out.
 *
 * With no `mine`, it watches only the shared three and can never answer
 * `"mine"`: that is a Part with nothing left to begin — the Baseline once its
 * one Game is Finished (`.scratch/bot-vs-bot/spec.md#one-game-then-idle`) — and
 * it still has to notice a Game In Progress, a displaced socket and the
 * credential going, because those are the loop's business and not the Part's.
 *
 * Displacement is answered here rather than reported: both Parts reclaim the
 * connection and then carry on watching, which is a round of the loop and not
 * an outcome anyone upstream acts on.
 */
export async function watch(page: Page, mine?: Promise<unknown>): Promise<"mine" | "none"> {
  const waits: Record<string, Promise<unknown>> = {
    // Not only at startup: a Game can reappear in the lobby's hands after an
    // outage it outlived, and this is the way back into it.
    resume: lobby.waitForResumable(page),
    displaced: header.waitForDisplaced(page),
    unauthenticated: waitForLoginScreen(page),
  };
  if (mine !== undefined) waits.mine = mine;

  const what = await firstOf(waits);

  // Null is nothing yet, which for both Parts means go round again.
  if (what === "mine") return "mine";
  if (what === "displaced") await header.reclaim(page);
  return "none";
}
