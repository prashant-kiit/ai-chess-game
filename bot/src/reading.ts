/** Turning what the page says into what the Bot acts on.
 *
 * Both functions here are pure, and they are the only two readings in the Bot
 * with any reasoning in them — everything else under `page/` is a selector and
 * a `textContent`. They live outside `page/` because neither knows a class
 * name: they are handed what was read and answer what it means.
 */

/** Every square's paint — the `style` attribute `squareStyles` lands on —
 *  keyed by the square it belongs to. `page/board.ts` reads it. */
export type SquareStyles = Record<string, string>;

/** The squares the app lit up as destinations for the piece on `selected`.
 *
 * A diff and not a test for "has a style", because every square is styled
 * unconditionally — `width: 100%; height: 100%` at rest, before anything is
 * selected — so "non-empty" would name the whole board. What a selection
 * changes is the handful of squares the app repainted: the one selected, which
 * is excluded, and the destinations, which are the answer. A piece with no
 * Moves changes nothing but its own square.
 *
 * Reading them off the paint rather than computing them is deliberate: the app
 * already knows the legal Moves, and a second rules engine in here would be
 * one more thing to keep in step with the server, which is the authority over
 * both — ADR-0002.
 */
export function litDestinations(
  before: SquareStyles,
  after: SquareStyles,
  selected: string,
): string[] {
  return Object.keys(after).filter(
    (square) => square !== selected && after[square] !== before[square],
  );
}

/** The two Colours a Player plays as. */
export type Colour = "white" | "black";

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
