/** The two failures a Decider may raise that the Bot retries.
 *
 * Together in one file because neither belongs to a particular Decider. An
 * **Engine** and an LLM both time out and both answer with things that are not
 * **Moves**; `Transient` lived in `llm.ts` while there was only one Decider
 * asking over a network, which made every later Decider import the LLM one for
 * its own failure type.
 *
 * `playGame` retries exactly these two and rethrows everything else
 * (`play.ts`), so what a Decider throws is the whole of what it says about
 * whether the Turn is worth another ask. The third kind is `Fatal`, which is
 * not in here: it is a premise that will not improve, and the Bot stops.
 */

/** A failure that may be worth asking about again — a timeout, a rate limit, a
 *  gateway having a bad minute, an engine process that died. Distinct from
 *  `Fatal`, which is a premise that will not improve. */
export class Transient extends Error {
  override readonly name = "Transient";
}

/** Which of the two kinds an **Unusable** **Reply** is.
 *
 * The distinction is the whole reason this is not one word (ADR-0023). A
 * **Malformed** Reply named no **Move** at all and says the Decider did not
 * answer the question it was asked; an **Illegal** Reply named a Move cleanly
 * and named one that was never offered, which says the Decider answered and got
 * the chess wrong. Collapsed into one rate the two cancel: a model that learns
 * the output format while learning no chess posts a figure that looks like
 * progress.
 *
 * **Illegal is the one failure an Engine cannot have.** A program generating its
 * own Moves generates only legal ones, so there is no engine number to compare
 * an Illegal rate against — which is why it is worth its own column.
 */
export type UnusableKind = "malformed" | "illegal";

/** A **Reply** that could not be used: `malformed` for not JSON, no object or no
 *  move field; `illegal` for a **Move** that was never offered. The caller logs
 *  the reason and asks again — `.scratch/llm-decider/spec.md#failing` counts an
 *  unusable reply as transient.
 *
 * The kind comes first because it is not optional: every throw site knows which
 * of the two it is, and a default would let a new one be wrong silently. */
export class Unusable extends Error {
  override readonly name = "Unusable";

  constructor(
    readonly kind: UnusableKind,
    message: string,
  ) {
    super(message);
  }
}
