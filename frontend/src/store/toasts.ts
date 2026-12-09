/** Transient messages: in memory, auto-dismissing, never persisted.
 *
 * The other half of `spec.md#notifications`, and deliberately not the same
 * mechanism as the bell. A toast is gone five seconds after it appears and gone
 * on refresh, so nothing a User has to act on may be told only this way — that
 * is what the Invites in `store/invites.ts` are for.
 *
 * There is no Notification entity behind either layer — see `GLOSSARY.md`.
 */

import { create } from "zustand";

export type Toast = {
  /** Local and monotonic. Nothing on the server knows a toast exists. */
  id: number;
  message: string;
};

const DISMISS_AFTER_MS = 5_000;

type ToastState = {
  /** Oldest first, which is the order they stack on screen in. */
  toasts: Toast[];
  push: (message: string) => void;
  dismiss: (id: number) => void;
  /** Drop every toast, because the screens they belonged to have gone. */
  clear: () => void;
};

let lastId = 0;

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],

  push: (message) => {
    const id = (lastId += 1);
    set((state) => ({ toasts: [...state.toasts, { id, message }] }));
    // No timer to cancel on dismiss: the id is never reused, so a timer that
    // fires for a toast somebody already closed filters nothing out.
    setTimeout(() => get().dismiss(id), DISMISS_AFTER_MS);
  },

  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),

  clear: () => set({ toasts: [] }),
}));
