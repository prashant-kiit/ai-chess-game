/** The Baseline: find the Candidate in the lobby and Invite it.
 *
 * The Part the Candidate is measured against. It Invites the User named by
 * `CANDIDATE_BOT_USERNAME` and no other — "Invite the first Online User" is
 * shorter and would Invite *you* the moment you have a tab open
 * (`.scratch/bot-vs-bot/spec.md#what-the-baseline-does`).
 */

import { log } from "../log.ts";
import * as lobby from "../page/lobby.ts";
import { CAUSED, isTimeout } from "../page/waits.ts";
import type { Part } from "./types.ts";
import { watch } from "./watch.ts";

export function baselinePart(): Part {
  /** Whether its one Game has begun. A series — N Games, Colours swapped, a
   *  score — is a real feature and needs things that do not exist: no Bot can
   *  read a move list, and nothing records a Result per matchup. So the
   *  Baseline Invites once per run and then watches without Inviting again
   *  (`.scratch/bot-vs-bot/spec.md#one-game-then-idle`). */
  let begun = false;

  return {
    name: "baseline",

    async begin(page, config) {
      if (begun) {
        // Idle, as the Candidate is between Games — but Inviting nobody and,
        // being the Baseline, Accepting nobody either.
        await watch(page);
        return "none";
      }

      const candidate = config.candidateUsername;

      // Once a minute, because `watch` re-arms every minute and the line
      // printed an hour ago has scrolled away — the stance
      // `waitUntilConnected` takes. A Candidate that is not started yet is not
      // an error, so this waits for ever and start order does not matter.
      log(`waiting for ${candidate} in the lobby`);
      const appeared = await watch(page, lobby.waitForUserRow(page, candidate));
      if (appeared === "none") return "none";

      await lobby.invite(page, candidate);
      log(`invite to ${candidate} → sent`);

      // CAUSED and not PATIENCE: the Bot just clicked Invite, so the app owes
      // it an answer. Not arriving means the Invite became something other than
      // a Game — Cancelled, Rejected, superseded, or the Candidate restarting
      // between the click and the accept — and the watching loop sends another
      // one after the backoff `main.ts` already applies.
      try {
        await page.waitForURL("**/game/**", { timeout: CAUSED });
      } catch (error) {
        if (!isTimeout(error)) throw error;
        log("invite did not become a game, watching");
        return "none";
      }

      begun = true;
      return "started";
    },
  };
}
