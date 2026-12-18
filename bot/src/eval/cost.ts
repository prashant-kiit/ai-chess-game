/** What a **Move** **Cost**, and how a **Judge**'s value is read.
 *
 *     Cost = value(best Move) − value(chosen Move)
 *
 * Both values from the chooser's own **Colour**, both from the same Judge at the
 * same depth. Pure, and the most heavily tested thing in the harness, because
 * this is where a sign error turns into confident nonsense
 * (`.scratch/eval-harness/spec.md#cost`).
 *
 * **Not a before/after diff.** An engine's score is always from the side to
 * move, so it flips sign every **Ply**: subtracting a raw "after" from a raw
 * "before" measures the sign flip and not the mistake. `costOf` is the one place
 * that flip is undone, which is why nothing else may do the subtraction.
 */

/** A Judge's verdict on one **Position**, as UCI writes it: centipawns, or a
 *  distance to mate. Kept apart until the last moment so that a Suite file says
 *  `{"mate": 3}` rather than a `10000` nobody can read back. */
export type Value = { cp: number } | { mate: number };

/** What a forced mate is worth, so it is not a centipawn number pretending to
 *  be one. Far above the cap below, so any mate the chooser missed or walked
 *  into is capped Cost either way. */
export const MATE_CP = 10_000;

/** The most one **Move** may Cost.
 *
 * One hung queen and one missed mate-in-two weigh the same: past a queen, worse
 * is not meaningfully worse, and without a cap a handful of mates would be the
 * whole of the mean.
 */
export const COST_CAP = 1_000;

/** A `score` as an `info` line writes it, or `null` for a line that is not one.
 *
 * `null` is "keep reading", not a failure: a search reports dozens of lines on
 * its way and only some of them carry a score.
 *
 * A score qualified `lowerbound` or `upperbound` is also `null`. Those are the
 * engine saying the value fell outside its aspiration window and it has not
 * finished establishing it — reading one as the verdict would grade a **Move**
 * against a number the Judge itself called provisional.
 */
export function scoreFrom(line: string): Value | null {
  const found = /\bscore\s+(?<kind>cp|mate)\s+(?<value>-?\d+)(?<rest>.*)$/.exec(line.trim());
  const groups = found?.groups;
  if (groups === undefined) return null;

  if (/\b(?:lowerbound|upperbound)\b/.test(groups.rest ?? "")) return null;

  const value = Number(groups.value);
  if (!Number.isInteger(value)) return null;
  return groups.kind === "mate" ? { mate: value } : { cp: value };
}

/** One verdict as a single number, from the point of view of whoever is to move
 *  in the Position it was given for.
 *
 * `mate 0` is the engine saying the side to move is mated already, which is the
 * worst thing there is and not the best — so it maps to `−MATE_CP`, with only a
 * strictly positive distance counting as a mate being delivered. That case is
 * not hypothetical: it is exactly what the Judge reports after a chosen Move
 * that *was* mate.
 */
export function centipawnsOf(value: Value): number {
  if ("mate" in value) return value.mate > 0 ? MATE_CP : -MATE_CP;
  return value.cp;
}

/** What the chosen **Move** Cost, given the Judge's verdict on the Position and
 *  its verdict on the Position the Move led to.
 *
 * `after` arrives from the **Opponent**'s point of view, because playing a Move
 * flips the side to move — so the chosen Move is worth `−centipawnsOf(after)`
 * to the chooser, and the subtraction becomes the addition below. The single
 * most likely way for this harness to be wrong is for that minus sign to go
 * missing, which is what `make assess PART=baseline` is there to catch.
 *
 * - The best Move Costs **zero**, by definition: `after` is then the same search
 *   one Ply later and negates back to `best`.
 * - No Cost is **negative**. A chosen Move scoring above the Judge's best is the
 *   Judge's own search noise, and is recorded as zero rather than as credit.
 * - Capped at `COST_CAP`.
 */
export function costOf(best: Value, after: Value): number {
  const cost = centipawnsOf(best) + centipawnsOf(after);
  return Math.min(Math.max(cost, 0), COST_CAP);
}
