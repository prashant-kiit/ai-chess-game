/** What a Part is: the one step that brings a Game into being.
 *
 * Deliberately isomorphic to `Decider`. A Part is the half of a Bot-vs-Bot run
 * that differs — the Baseline sends the Invite, the Candidate waits for one —
 * and nothing else is allowed to differ with it.
 *
 * `begin` answers `"started"` or `"none"` and nothing more. The caller plays
 * the Game in both cases, so neither Part knows how a Move is made and the two
 * cannot drift apart on Turns, Clocks or the Result
 * (`.scratch/bot-vs-bot/spec.md#the-seam`).
 */

import type { Page } from "playwright";

import type { Config } from "../config.ts";

export type Part = {
  /** The name `BOT_PART` takes, for the log line and the registry's error. */
  readonly name: string;
  /** Watch until a Game begins. `"none"` is "nothing began" — nothing has
   *  happened yet, a Game In Progress is back in the lobby's hands, or the
   *  credential is gone — and the caller works out which. */
  begin(page: Page, config: Config): Promise<"started" | "none">;
};
