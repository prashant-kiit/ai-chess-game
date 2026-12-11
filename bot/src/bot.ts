/** The one startup path, and the watch-accept-play cycle under it.
 *
 * Whatever brought the Bot up — `make bot-login`, `make bot-resume`, a bare
 * `npm start` — it does the same thing: log in, and if the lobby offers a Game
 * In Progress, walk back into it. That is what makes resuming free rather than
 * a second code path (`spec.md#lifecycle`).
 */

import type { Page } from "playwright";

import type { Config } from "./config.ts";
import type { Decider } from "./decider/index.ts";
import { Fatal } from "./fatal.ts";
import { log } from "./log.ts";
import * as bell from "./page/bell.ts";
import * as header from "./page/header.ts";
import * as lobby from "./page/lobby.ts";
import { logIn, waitForLoginScreen } from "./page/login.ts";
import { CAUSED, firstOf } from "./page/waits.ts";
import { playGame } from "./play.ts";

/** Log in and play, returning only when the User stops being Authenticated.
 *
 * The caller logs in again, with backoff. It is the one failure this function
 * does not retry itself, because retrying it is the one that needs a pause.
 */
export async function logInAndPlay(page: Page, config: Config, decider: Decider): Promise<void> {
  await logIn(page, config.appUrl, config.username, config.password);
  log(`logged in as ${config.username}`);

  // Before asking about a Game In Progress, because the lobby only knows about
  // one once it has been told: the answer comes from a hydration, and reading
  // it too early would say "no Game" about a Game that is right there.
  await lobby.waitUntilConnected(page);

  if (await lobby.isResumable(page)) {
    if (await resumeAndPlay(page, config, decider)) return;
  } else if (config.expectGameInProgress) {
    // `make bot-resume` asserted there was one. Settling into the lobby would
    // look like a successful resume and leave the operator watching a Bot that
    // is not in the Game they thought it was.
    throw new Fatal("expected a game in progress, found none");
  } else {
    log("no game in progress");
  }

  for (;;) {
    await lobby.waitUntilConnected(page);

    const what = await firstOf({
      invite: bell.waitForInvite(page),
      // Not only at startup: a Game can reappear in the lobby's hands after an
      // outage it outlived, and this is the way back into it.
      resume: lobby.waitForResumable(page),
      displaced: header.waitForDisplaced(page),
      unauthenticated: waitForLoginScreen(page),
    });

    // Nothing yet. Nobody has Invited the Bot, and that is not an error.
    if (what === null) continue;

    if (what === "unauthenticated") return;

    if (what === "displaced") {
      await header.reclaim(page);
      continue;
    }

    if (what === "resume") {
      if (await resumeAndPlay(page, config, decider)) return;
      continue;
    }

    const inviter = await bell.acceptFirstInvite(page);
    if (inviter === null) {
      // Cancelled or superseded between the bell changing and the dropdown
      // opening. There is no queue of Invites, so there is nothing to catch up
      // on: go back to watching.
      log("invite withdrawn before accept, watching");
      continue;
    }
    log(`invite from ${inviter} → accept`);

    // `invite:resolved` moves both Players into the Game, so the Bot waits to
    // arrive rather than navigating itself.
    await page.waitForURL("**/game/**", { timeout: CAUSED });
    if ((await playGame(page, config.moveDelayMs, decider)) === "unauthenticated") return;
  }
}

/** Walk back into the Game In Progress and play it. True if we came out of it
 *  no longer Authenticated, which is the caller's cue to give up and re-login.
 *
 * Both the startup check and the watching loop do exactly this, so it is said
 * once: the resume path is deliberately not a second way to play a Game.
 */
async function resumeAndPlay(page: Page, config: Config, decider: Decider): Promise<boolean> {
  log("game in progress, resuming");
  await lobby.resume(page);
  return (await playGame(page, config.moveDelayMs, decider)) === "unauthenticated";
}
