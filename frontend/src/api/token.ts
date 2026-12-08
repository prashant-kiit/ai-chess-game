/** The bearer token: held in memory, mirrored to `localStorage`.
 *
 * Its own module so `http.ts` can read the token without importing the auth
 * store and the store can write it without importing `http.ts` — they would
 * otherwise import each other.
 */

const STORAGE_KEY = "chess.token";

let token: string | null = readStored();

export function getToken(): string | null {
  return token;
}

/** Set the token, or clear it with `null`. The mirror follows. */
export function setToken(next: string | null): void {
  token = next;
  try {
    if (next === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // No mirror, so a refresh logs you out. Still usable this session.
  }
}

function readStored(): string | null {
  // Private browsing throws on access rather than returning null.
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
