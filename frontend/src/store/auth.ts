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
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string) => Promise<void>;
  logout: () => void;
  /** Check a token mirrored from a previous session. Call once, on boot. */
  restore: () => Promise<void>;
};

const ANONYMOUS = { token: null, user: null, ready: true };

export const useAuthStore = create<AuthState>((set) => {
  /** Take up a token and load the User it names. */
  async function adopt(token: string): Promise<void> {
    try {
      set({ token, user: await get<User>("/api/me"), ready: true });
    } catch (error) {
      // Only the server disowning the token gives it up. A backend that is
      // merely unreachable proves nothing, so the token stays and the next
      // request decides. Dropping it would be worse after a register: the
      // account exists by then, so a retry earns a 409 reading "that username
      // is taken" about the name the User just successfully claimed.
      if (error instanceof ApiError && error.status === 401) {
        setToken(null);
        set(ANONYMOUS);
        return;
      }
      set({ token, ready: true });
    }
  }

  /** Exchange credentials for a token. Errors here belong to the form. */
  async function startSession(path: string, username: string, password: string): Promise<void> {
    const { access_token: token } = await post<TokenResponse>(path, { username, password });
    setToken(token);
    await adopt(token);
  }

  return {
    token: getToken(),
    user: null,
    ready: getToken() === null,

    login: (username, password) => startSession("/api/auth/login", username, password),

    register: (username, password) => startSession("/api/auth/register", username, password),

    logout: () => {
      setToken(null);
      set(ANONYMOUS);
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
