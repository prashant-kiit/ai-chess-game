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

/** A reply that could not be used: not JSON, no Move in it, or a Move that was
 *  never offered. The caller logs the reason and asks again —
 *  `.scratch/llm-decider/spec.md#failing` counts an unusable reply as
 *  transient. */
export class Unusable extends Error {
  override readonly name = "Unusable";
}
