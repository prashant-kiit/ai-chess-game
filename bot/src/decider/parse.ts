/** Reading a **JSON** reply, which is how the LLM Decider answers.
 *
 * Pure, and the only part of the LLM Decider with a test: everything else in
 * `llm.ts` is a `fetch` and a header. An **Engine** answers in UCI lines
 * instead and reads them in `uci.ts`; what the two share is the membership
 * check in `offered.ts`, and nothing else.
 *
 * Nothing here corrects a model. An unusable reply is a failure, and the caller
 * retries.
 */

import { Unusable } from "./failures.ts";
import { offeredMove } from "./offered.ts";

/** The Move a reply names, if it is one of the Moves that were offered. */
export function moveFrom(text: string, offered: readonly string[]): string {
  return offeredMove(namedMove(parsed(text)), offered);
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
    throw new Unusable("malformed", `not JSON: ${JSON.stringify(text.slice(0, 120))}`);
  }
}

/** The `move` field, cased and padded however the model wrote it —
 *  `offeredMove` is what tidies it. */
function namedMove(reply: unknown): string {
  if (typeof reply !== "object" || reply === null) throw new Unusable("malformed", "reply is not an object");

  const value = (reply as Record<string, unknown>).move;
  if (typeof value !== "string") throw new Unusable("malformed", "reply has no move");
  return value;
}
