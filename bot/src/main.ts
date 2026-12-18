/** The Bot's lifecycle: the lock, the browser, and the ways it ever stops.
 *
 * A signal is one, and every failure of the app is a retry, because the Bot
 * never Resigns and never logs itself out (`spec.md#never-giving-up`). The one
 * exception is a `Fatal`: not the app failing but the operator's premise being
 * wrong, which a retry could only hide. `make bot-resume` is the only thing
 * that states such a premise.
 */

import { writeFile } from "node:fs/promises";

import { type Browser, type Page, chromium } from "playwright";

import { logInAndPlay } from "./bot.ts";
import { readConfig } from "./config.ts";
import { deciderFrom } from "./decider/index.ts";
import { Fatal } from "./fatal.ts";
import { log, setPart } from "./log.ts";
import { logOut } from "./page/header.ts";
import { sleep } from "./page/waits.ts";
import { partFrom } from "./part/index.ts";
import { lock, runPath } from "./run.ts";

/** How long to wait before logging in again, and the ceiling it climbs to. A
 *  disowned credential is usually a backend restart, so the first retry is
 *  quick and a server that stays down is asked about every half minute. */
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

// One line and a non-zero exit for the things that stop the Bot before it
// starts — the lock held, a credential missing, the browser not installed.
// Each is a sentence the operator can act on, and a Node stack trace is not.
try {
  await main();
} catch (error) {
  log(oneLine(error));
  process.exit(1);
}

async function main(): Promise<void> {
  const config = readConfig();

  // Before anything else can log, so every line on stdout carries a Part —
  // including the ones printed before the browser opens.
  setPart(config.part);

  // Before the browser too: a BOT_PART or a Decider nobody implements, or an
  // LLM with no model named, is the operator's mistake and is cheaper to say
  // now than at the first Move several minutes into a Game.
  const part = partFrom(config);
  const decider = deciderFrom(config.decider, "game");
  // Whatever else is worth saying about a Decider is in its own `name`: this
  // line used to append the gateway for every Decider but the one that reached
  // none, which assumed a Decider either looked at nothing or had a gateway, and
  // became wrong with the Engine, which reasons and has no gateway at all.
  log(`part ${part.name}, decider ${decider.name}`);

  // Before the browser: a second Bot on one account would only displace this
  // one's socket, and refusing to start is cheaper than opening a window to
  // say so. Per Part, so the other Part can hold its own.
  const release = lock(config.part);

  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: !config.headful,
      slowMo: config.slowMoMs,
      // The Bot owns its own signals. Playwright's handlers close the browser
      // the instant one arrives, which would take the window away before the
      // `SIGTERM` handler below could click Log out in it — leaving a kill and
      // a logout indistinguishable, which is the one distinction ADR-0007
      // rests on.
      handleSIGTERM: false,
      handleSIGINT: false,
      handleSIGHUP: false,
    });
  } catch (error) {
    // Hand the lock back: nothing is running, so nothing should look as if it
    // is. Usually `npx playwright install chromium` has not been run.
    release();
    throw error;
  }

  // A fresh context, with no storage state loaded and none saved. A persistent
  // profile would keep `chess.token`, `RedirectIfAuthed` would skip `/login`,
  // and logging in through the UI — the thing this exercises — would never
  // happen again.
  const context = await browser.newContext();
  const page = await context.newPage();

  let stopping = false;

  // The only thing that ends the process, and the only thing that logs out.
  // A kill is a disconnect and ADR-0007 makes those two different: a
  // disconnected Player keeps their Game, a logged-out one leaves the app.
  process.on("SIGTERM", () => {
    if (stopping) return;
    stopping = true;
    void shutDown(browser, page, release);
  });

  // Ctrl-C, which `make bot-login` leaves to hand. Deliberately *not* a
  // logout: it is the disconnect half of the same distinction, and being able
  // to cause one on purpose is what makes `make bot-resume` testable.
  process.on("SIGINT", () => {
    if (stopping) return;
    stopping = true;
    log("interrupted — disconnecting without logging out");
    void browser
      .close()
      .finally(release)
      .finally(() => process.exit(0));
  });

  let backoff = FIRST_BACKOFF_MS;
  // One-shot, not an invariant of every login. `make bot-resume` asserts about
  // the Game that was in progress when it was typed; a Bot that resumed that
  // Game, played it out and was disowned an hour later must not then fail for
  // finding no Game — it did what was asked.
  let expectGameInProgress = config.expectGameInProgress;

  for (;;) {
    try {
      await logInAndPlay(page, { ...config, expectGameInProgress }, part, decider);
      expectGameInProgress = false;
      // The logout handler navigates to `/login` itself, which the watching
      // loop sees as the credential going. Returning quietly keeps a logout
      // from reporting itself as a refusal on its way out.
      if (stopping) return;
      // Returned, so the app put the Bot back on `/login`: the server has
      // stopped accepting the credential. Logging in again is the retry.
      log("credential refused, logging in again");
      // Back to the quick first retry. This return means the Bot logged in,
      // played, and was disowned some time later, so whatever the last retry
      // climbed to describes a failure that is over. Without the reset, one
      // bad patch in the morning would leave a Bot that waits half a minute
      // before every re-login for the rest of the day.
      backoff = FIRST_BACKOFF_MS;
    } catch (error) {
      if (stopping) return;
      // The operator's premise was wrong, not the app's behaviour. Say the one
      // line and go, non-zero, because a retry would only re-establish it.
      if (error instanceof Fatal) {
        stopping = true;
        return quit(browser, release, error.message);
      }
      log(`unexpected: ${oneLine(error)}`);
      await preserve(page, config.part);
    }

    if (stopping) return;
    await sleep(backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  }
}

/** Close the browser without logging out, say why, and exit non-zero.
 *
 * Deliberately not a logout: the Bot is giving up on a premise, and whatever
 * state the Game is in is state the operator is about to go and look at.
 */
async function quit(browser: Browser, release: () => void, reason: string): Promise<never> {
  log(reason);
  try {
    await browser.close();
  } finally {
    release();
  }
  process.exit(1);
}

/** Log out the way a person does, then close the browser.
 *
 * Best effort by necessity: if the page is somewhere a Log out button is not,
 * there is nothing to click, and holding the process open over that would be
 * a Bot that cannot be stopped.
 */
async function shutDown(browser: Browser, page: Page, release: () => void): Promise<void> {
  try {
    await logOut(page);
    log("logged out");
  } catch (error) {
    log(`could not log out: ${oneLine(error)}`);
  } finally {
    await browser.close();
    release();
    process.exit(0);
  }
}

/** A screenshot and the page's HTML into `bot/.run/<part>/`, so whatever just
 *  happened can be looked at after the Bot has carried on past it — and so a
 *  failure under one Part is attributable to it. */
async function preserve(page: Page, part: string): Promise<void> {
  try {
    const image = runPath(part, "unexpected", "png");
    await page.screenshot({ path: image, fullPage: true });
    await writeFile(runPath(part, "unexpected", "html"), await page.content(), "utf8");
    log(`kept ${image} and its page html`);
  } catch {
    // The page is gone, which is often the reason we are here. Nothing to
    // keep, and failing to keep it must not become the failure.
  }
}

/** A failure as one line, which is all the log ever prints.
 *
 * `spec.md#logging` asks for timestamped one-liners and nothing else, and a
 * Playwright failure carries thirty lines of its own call log.
 */
function oneLine(error: unknown): string {
  return error instanceof Error ? error.message.split("\n")[0] ?? error.name : String(error);
}
