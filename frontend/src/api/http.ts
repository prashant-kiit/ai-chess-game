/** A `fetch` wrapper over the HTTP half of the API.
 *
 * HTTP covers only what the WebSocket cannot — auth, and rehydrating after a
 * refresh. There is no request cache on purpose: almost all state arrives
 * pushed over the socket, so a cache would be a second source of truth.
 */

import { getToken } from "./token";

/** A request that did not succeed, carrying the status so callers can branch. */
export class ApiError extends Error {
  /** The HTTP status, or 0 when the request never reached the server. */
  readonly status: number;

  constructor(status: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
  }
}

// Unset when `vite dev` runs outside compose. Falling back to the empty string
// would aim every call at the dev server itself and 404 quietly, so default to
// the host port the spec publishes the backend on.
const BASE_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

export function get<T>(path: string): Promise<T> {
  return request<T>(path, "GET");
}

export function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, "POST", body);
}

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    // A dead backend or a CORS rejection — no status at all. Status 0 lets
    // callers tell "never reached the server" from "the server said no",
    // which matters because only a real 401 should log you out.
    throw new ApiError(0, "Could not reach the server", { cause });
  }

  if (!response.ok) throw new ApiError(response.status, await errorMessage(response));
  return (await response.json()) as T;
}

/** The human-readable half of an error response. */
async function errorMessage(response: Response): Promise<string> {
  const fallback = response.statusText || `Request failed with status ${response.status}`;

  let detail: unknown;
  try {
    ({ detail } = (await response.json()) as { detail?: unknown });
  } catch {
    return fallback;
  }

  if (typeof detail === "string") return detail;
  // FastAPI's own 422 for a malformed body: a list of `{ loc, msg, type }`.
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (item as { msg?: unknown }).msg)
      .filter((msg): msg is string => typeof msg === "string");
    if (messages.length > 0) return messages.join(". ");
  }
  return fallback;
}
