/** Who holds a token, and which User it names. */

import { create } from "zustand";

import { ApiError, get, post } from "../api/http";
import { getToken, setToken } from "../api/token";

export type User = {
  id: string;
  username: string;
  created_at: string;
};

type TokenResponse = {
  access_token: string;
  token_type: string;
};

type AuthState = {
  token: string | null;
  user: User | null;
  /** False until the boot check finishes. The route guards must wait on it. */
  ready: boolean;
  /** True when the server disowned the credential we held, rather than the
   *  User choosing to leave.
   *
   *  The auth screens read it so they can explain themselves: being turned
   *  away mid-visit and being sent to `/login` by a logout look identical
   *  otherwise, and the first one needs saying. */
  disowned: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  logout: () => void;
  /** Give up a credential the server will not take.
   *
   *  Separate from `logout` because the User did not ask for this one. Called
   *  when the socket is closed `unauthenticated`: a token the WebSocket
   *  handshake will not accept is no good to the HTTP half either. */
  disown: () => void;
  /** Check a token mirrored from a previous session. Call once, on boot. */
  restore: () => Promise<void>;
};

const ANONYMOUS = { token: null, user: null, ready: true };

export const useAuthStore = create<AuthState>((set) => {
  /** Take up a token and load the User it names. */
  async function adopt(token: string): Promise<void> {
    try {
      set({ token, user: await get<User>("/api/me"), ready: true, disowned: false });
    } catch (error) {
      // Only the server disowning the token gives it up. A backend that is
      // merely unreachable proves nothing, so the token stays and the next
      // request decides. Dropping it would be worse after a register: the
      // account exists by then, so a retry earns a 409 reading "that username
      // is taken" about the name the User just successfully claimed.
      if (error instanceof ApiError && error.status === 401) {
        setToken(null);
        // The same fact the socket reports as `unauthenticated`, arriving over
        // HTTP instead — a stored token the server has since stopped taking.
        set({ ...ANONYMOUS, disowned: true });
        return;
      }
      set({ token, ready: true });
    }
  }

  /** Exchange credentials for a token. Errors here belong to the form. */
  async function startSession(path: string, username: string, password: string): Promise<void> {
    // Clearing on the attempt, not on success: the notice explained why the
    // form is on screen, and it has been read by the time it is submitted.
    // Leaving it up would stack an old explanation on top of a fresh refusal.
    set({ disowned: false });
    const { access_token: token } = await post<TokenResponse>(path, { username, password });
    setToken(token);
    await adopt(token);
  }

  return {
    token: getToken(),
    user: null,
    ready: getToken() === null,
    disowned: false,

    login: (username, password) => startSession("/api/auth/login", username, password),

    register: (username, password) => startSession("/api/auth/register", username, password),

    logout: () => {
      setToken(null);
      set({ ...ANONYMOUS, disowned: false });
    },

    disown: () => {
      setToken(null);
      set({ ...ANONYMOUS, disowned: true });
    },

    restore: async () => {
      const token = getToken();
      if (token === null) {
        set(ANONYMOUS);
        return;
      }
      await adopt(token);
    },
  };
});
