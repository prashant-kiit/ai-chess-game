/** Turning what the page says into what the Bot acts on.
 *
 * Pure, and it knows no class name: it is handed what was read and answers what
 * it means, which is why it sits outside `page/`. The chess of it lives in
 * `decider/rules.ts`; what is left here is the wording of a Result.
 */

/** The two Colours a Player plays as. */
export type Colour = "white" | "black";

/** Both Players' Clocks, as the header renders them: `mm:ss`.
 *
 * Read as the screen says them rather than as milliseconds. The app holds the
 * server's figure in a store and renders this, and reading the store is the one
 * thing the Bot may not do (`spec.md#the-ui-is-the-only-interface`) — so these
 * are a second behind at worst, which is a **Clock** and not a stopwatch.
 */
export type Clocks = {
  own: string;
  opponent: string;
};

/** The `.game-ending` text, said the way the log says it.
 *
 * The screen words a Result for the Player reading it — "You won by
 * checkmate" — because that is the only Player it is addressed to. The log is
 * read by someone watching both sides, so the same Result is said by Colour
 * instead. This is a rewording of one sentence and not a second reckoning of
 * the Result: the Bot is told who won by the page, and only turns "You" into
 * the Colour it already knows it is playing. Anything it does not recognise
 * — `Game.tsx` says "The game is over." for a Result with no Termination — is
 * logged as the page said it, because a better sentence would be a guess.
 */
export function describeResult(rendered: string, colour: Colour): string {
  const drawnBy = /^Draw by (?<by>.+)$/.exec(rendered)?.groups?.by;
  if (drawnBy !== undefined) return `draw by ${drawnBy}`;

  const mine = /^You (?<verdict>won|lost) by (?<by>.+)$/.exec(rendered)?.groups;
  if (mine === undefined) return rendered;
  const winner = mine.verdict === "won" ? colour : opponentOf(colour);
  return `${winner} won by ${mine.by}`;
}

/** The other Colour. */
function opponentOf(colour: Colour): Colour {
  return colour === "white" ? "black" : "white";
}
