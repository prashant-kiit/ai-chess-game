/** Reading a Decider's reply, for the ones that answer over HTTP.
 *
 * Pure, and the only part of the OpenAI Decider with a test: everything else
 * in `openai.ts` is a `fetch` and a header.
 *
 * Nothing here corrects a model. A square that was not offered is dropped, not
 * mapped to the nearest one that was — a Decider that invented `e9` has not
 * told us anything about `e8`, and guessing on its behalf would put a Move on
 * the board that nothing chose. Dropping everything is a failure, and the
 * caller retries.
 */

/** A reply that could not be used. The caller logs the reason and retries —
 *  `spec.md#failing` counts an unusable reply as transient. */
export class Unusable extends Error {
  override readonly name = "Unusable";
}

/** The squares a reply names, in the order it gave them, keeping only the ones
 *  that were offered.
 *
 * `field` is `squares` for a ranking and `to` for a single destination; both
 * are read the same way, because a one-square answer is a one-element ranking
 * and a second parser would be a second thing to keep in step.
 *
 * Duplicates collapse to their first appearance: a ranking that says `e2` twice
 * is still a ranking, and the second mention cannot mean anything.
 */
export function squaresFrom(
  text: string,
  field: "squares" | "to",
  offered: readonly string[],
): string[] {
  const named = namedSquares(parsed(text), field);
  const allowed = new Set(offered);

  const kept: string[] = [];
  for (const square of named) {
    if (allowed.has(square) && !kept.includes(square)) kept.push(square);
  }

  if (kept.length === 0) {
    // Said with what it answered, because "nothing usable" on its own leaves
    // nobody able to tell a prose reply from a hallucinated square.
    throw new Unusable(`no offered square in ${JSON.stringify(text.slice(0, 120))}`);
  }
  return kept;
}

/** The reply as JSON.
 *
 * Strict: the request asked for a JSON object and nothing else, so prose with
 * JSON somewhere inside it is a reply that did not do as it was asked. Fishing
 * the object out of the prose would make the strictness a lie and hide a
 * Decider drifting off its instructions.
 */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Unusable(`not JSON: ${JSON.stringify(text.slice(0, 120))}`);
  }
}

/** The square names under `field`, whether it holds one or a list. */
function namedSquares(reply: unknown, field: "squares" | "to"): string[] {
  if (typeof reply !== "object" || reply === null) throw new Unusable("reply is not an object");

  const value = (reply as Record<string, unknown>)[field];
  if (typeof value === "string") return [value.trim().toLowerCase()];
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toLowerCase());
  }
  throw new Unusable(`reply has no ${field}`);
}
