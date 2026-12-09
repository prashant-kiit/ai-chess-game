/** The transient half of `spec.md#notifications`.
 *
 * "X rejected your invite", "your invite was cancelled", "X is offline" — news
 * that is worth saying once and worth nothing later. Each one goes by itself
 * after a few seconds, and none of it survives a refresh. Anything a User has
 * to act on belongs in the bell instead, which is durable.
 */

import { useEffect } from "react";

import { useToastStore } from "../store/toasts";

export function Toasts() {
  const toasts = useToastStore((state) => state.toasts);
  const dismiss = useToastStore((state) => state.dismiss);
  const clear = useToastStore((state) => state.clear);

  // A toast outlives the screen it was raised on by a few seconds at most, and
  // this unmounts on logout. The next User is owed none of it.
  useEffect(() => clear, [clear]);

  if (toasts.length === 0) return null;

  return (
    // `polite`, so a toast waits for the screen reader to finish rather than
    // cutting across whatever the User is actually doing.
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="toast">
          <span>{toast.message}</span>
          <button
            type="button"
            className="toast-dismiss"
            aria-label="Dismiss"
            onClick={() => dismiss(toast.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
