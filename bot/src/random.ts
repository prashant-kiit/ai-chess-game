/** The Bot's randomness, in one place so its bias is stated once.
 *
 * `Math.random` and not `node:crypto`: nothing here is a secret, and a Bot
 * that plays reproducibly would be a worse test partner, not a better one.
 */

/** One of `items`, uniformly. Throws on an empty list, which is a caller bug —
 *  "nothing to choose from" is a case, not a choice. */
export function pick<T>(items: readonly T[]): T {
  const chosen = items[Math.floor(Math.random() * items.length)];
  if (chosen === undefined) throw new Error("pick from an empty list");
  return chosen;
}

/** A shuffled copy, so a caller can walk a list in a random order and stop
 *  early without picking the same element twice. */
export function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}
