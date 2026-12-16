/** The one startup path, and the watch-begin-play cycle under it.
 *
 * Whatever brought the Bot up — `make bot-login`, `make bot-resume`, a bare
 * `npm start` — it does the same thing: log in, and if the lobby offers a Game
 * In Progress, walk back into it. That is what makes resuming free rather than
 * a second code path (`spec.md#lifecycle`).
 *
 * Only the step that brings a Game into being differs between Parts, and that
 * step is `part.begin`. Logging in, `waitUntilConnected`, the resume path,
 * `playGame` and the backoff are shared, and none of them learns what a Part is
 * (`.scratch/bot-vs-bot/spec.md#the-seam`).
 */

import type { Page } from "playwright";

import type { Config } from "./config.ts";
import type { Decider } from "./decider/index.ts";
import { Fatal } from "./fatal.ts";
import { log } from "./log.ts";
import * as lobby from "./page/lobby.ts";
import { isOnLoginScreen, logIn } from "./page/login.ts";
import type { Part } from "./part/index.ts";
import { playGame } from "./play.ts";

/** Log in and play, returning only when the User stops being Authenticated.
 *
 * The caller logs in again, with backoff. It is the one failure this function
 * does not retry itself, because retrying it is the one that needs a pause.
 */
export async function logInAndPlay(
  page: Page,
  config: Config,
  part: Part,
  decider: Decider,
): Promise<void> {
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

    if ((await part.begin(page, config)) === "started") {
      if ((await playGame(page, config.moveDelayMs, decider)) === "unauthenticated") return;
      continue;
    }

    // Nothing began, which is the only thing a Part reports. It covers nothing
    // having happened yet and the two outcomes no Part has anything to say
    // about, so they are read here: the credential going, which is the cue to
    // re-login with the backoff `main.ts` owns, and a Game In Progress back in
    // the lobby's hands, which both Parts resume identically.
    if (await isOnLoginScreen(page)) return;

    if (await lobby.isResumable(page)) {
      if (await resumeAndPlay(page, config, decider)) return;
    }
  }
}

/** Walk back into the Game In Progress and play it. True if we came out of it
 *  no longer Authenticated, which is the caller's cue to give up and re-login.
 *
 * Here and not in a Part: both Parts resume identically, and resuming is
 * deliberately not a second way to play a Game. A Part that owned it would be
 * two copies of it.
 */
async function resumeAndPlay(page: Page, config: Config, decider: Decider): Promise<boolean> {
  log("game in progress, resuming");
  await lobby.resume(page);
  return (await playGame(page, config.moveDelayMs, decider)) === "unauthenticated";
}
