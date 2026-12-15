/** Reading a Decider's reply, for the ones that answer over HTTP.
 *
 * Pure, and the only part of the LLM Decider with a test: everything else in
 * `llm.ts` is a `fetch` and a header.
 *
 * Nothing here corrects a model. A Move that was not offered is dropped, not
 * mapped to the nearest one that was — a Decider that invented `e2e5` has not
 * told us anything about `e2e4`, and guessing on its behalf would put a Move on
 * the board that nothing chose. An unusable reply is a failure, and the caller
 * retries.
 */

/** A reply that could not be used. The caller logs the reason and retries —
 *  `spec.md#failing` counts an unusable reply as transient. */
export class Unusable extends Error {
  override readonly name = "Unusable";
}

/** The Move a reply names, if it is one of the Moves that were offered.
 *
 * Validation is membership and nothing more. Every Move in `offered` came from
 * a rules library, so a second legality check here could only ever catch that
 * library disagreeing with itself; what the *server* makes of the Move is
 * settled by playing it (ADR-0013).
 */
export function moveFrom(text: string, offered: readonly string[]): string {
  const named = namedMove(parsed(text));

  if (!offered.includes(named)) {
    // Said with what it answered, because "not offered" on its own leaves
    // nobody able to tell a prose reply from a hallucinated Move.
    throw new Unusable(`not an offered move: ${JSON.stringify(text.slice(0, 120))}`);
  }
  return named;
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

/** The `move` field, cased and padded however the model wrote it. */
function namedMove(reply: unknown): string {
  if (typeof reply !== "object" || reply === null) throw new Unusable("reply is not an object");

  const value = (reply as Record<string, unknown>).move;
  if (typeof value !== "string") throw new Unusable("reply has no move");
  return value.trim().toLowerCase();
}
