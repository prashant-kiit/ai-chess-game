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
