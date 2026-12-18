/** A seeded PRNG, because two things here must not vary between readings.
 *
 * The bootstrap interval and the **Suite** builder's sampling are both choices
 * about *which numbers to look at*, and a tool whose own choices moved would
 * make one `rows.jsonl` disagree with itself and one PGN build two different
 * Suites. The **Decider** and the **Judge** are non-deterministic enough
 * already (`.scratch/eval-harness/spec.md#when-a-difference-is-real`).
 *
 * mulberry32: thirty lines rather than a dependency. Not cryptographic and not
 * trying to be — nothing here is a secret.
 */

/** A generator of numbers in `[0, 1)`, the same sequence for the same seed. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
