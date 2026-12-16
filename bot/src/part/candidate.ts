/** The Candidate: wait to be Invited, always Accept.
 *
 * This is what every Bot did before there was a second Part, moved behind the
 * seam and otherwise untouched. In particular it does **not** check that the
 * Inviter is the Baseline: you keep being able to Invite it from your own
 * browser, and "nothing server-side knows a Bot from anyone else" would read
 * oddly beside a Bot that refused to play people
 * (`.scratch/bot-vs-bot/spec.md#the-candidate-does-not-change`).
 */

import { log } from "../log.ts";
import * as bell from "../page/bell.ts";
import { CAUSED } from "../page/waits.ts";
import type { Part } from "./types.ts";
import { watch } from "./watch.ts";

/** Takes no config: who to play is whoever Invites, which is the whole of the
 *  difference between this Part and the Baseline. */
export function candidatePart(): Part {
  return {
    name: "candidate",

    async begin(page) {
      const invited = await watch(page, bell.waitForInvite(page));
      if (invited === "none") return "none";

      const inviter = await bell.acceptFirstInvite(page);
      if (inviter === null) {
        // Cancelled or superseded between the bell changing and the dropdown
        // opening. There is no queue of Invites, so there is nothing to catch
        // up on: go back to watching.
        log("invite withdrawn before accept, watching");
        return "none";
      }
      log(`invite from ${inviter} → accept`);

      // `invite:resolved` moves both Players into the Game, so the Bot waits to
      // arrive rather than navigating itself.
      await page.waitForURL("**/game/**", { timeout: CAUSED });
      return "started";
    },
  };
}
