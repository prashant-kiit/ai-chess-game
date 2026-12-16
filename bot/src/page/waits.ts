/** The two kinds of wait the Bot does, and the difference between them.
 *
 * Getting this wrong is the one way the Bot can be wrong while looking right,
 * so each is named rather than left as a number at the call site:
 *
 * - `CAUSED` — the Bot just did something and the page owes it an answer. A
 *   login form that never appears or a click that never lands is a fault, and
 *   ten seconds is long enough to say so.
 * - `PATIENCE` — a person is on the other side. Nobody may Invite the Bot for
 *   hours, and an Opponent may be offline mid-Game; the Game simply waits
 *   (ADR-0007), so giving up here would invent a failure out of patience.
 *
 * `PATIENCE` is a minute and not `0` (Playwright's "no timeout") on purpose,
 * and it does **not** make these waits bounded: every caller re-arms on a
 * timeout, so the Bot waits for an Invite or a Turn for ever either way. What
 * it avoids is the cost of forever in one call. A Playwright wait cannot be
 * cancelled, so each pass of a loop that races five of them abandons four, and
 * an abandoned no-timeout wait polls the page until the browser closes. Over a
 * long Game that is hundreds of pollers; over a day of lobby-watching it is
 * thousands. A minute is long enough to be free and short enough to clear up.
 */

/** Playwright's timeout for something the Bot itself caused, in ms. */
export const CAUSED = 10_000;

/** Playwright's timeout for something only a person can cause, in ms. Always
 *  re-armed on expiry — see the note above. */
export const PATIENCE = 60_000;

/** The first of several named waits to finish, or null if they all expired.
 *
 * Null is "nothing happened yet", which for every caller here means go round
 * again. Any other failure is raised: that is a fault, and the Bot's answer to
 * a fault is a screenshot and a retry, not a quiet loop.
 *
 * The losers are abandoned rather than stopped, because Playwright waits
 * cannot be cancelled. Each gets a no-op `catch` on the way out: a loser left
 * waiting on a page that is then navigated or closed would otherwise reject
 * into nothing and take the process down with it.
 */
export async function firstOf<K extends string>(
  waits: Record<K, Promise<unknown>>,
): Promise<K | null> {
  const entries = Object.entries(waits) as [K, Promise<unknown>][];
  try {
    return await Promise.race(
      entries.map(async ([name, wait]) => {
        await wait;
        return name;
      }),
    );
  } catch (error) {
    if (isTimeout(error)) return null;
    throw error;
  } finally {
    for (const [, wait] of entries) wait.catch(() => undefined);
  }
}

/** Whether a wait finished, rather than expiring.
 *
 * The shape of a *glance*: a short wait whose expiry is an answer and not a
 * fault. Every caller pairs it with a timeout of its own, because what counts
 * as short is the caller's to say.
 */
export async function happened(wait: Promise<unknown>): Promise<boolean> {
  try {
    await wait;
    return true;
  } catch (error) {
    if (isTimeout(error)) return false;
    throw error;
  }
}

/** Whether a failure is just a wait that expired.
 *
 * By name, because Playwright's `TimeoutError` is not exported as a value from
 * the `playwright` entry point and `instanceof` against the one on `errors`
 * would be a second way to say the same thing.
 */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

/** Do nothing for `ms`. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
