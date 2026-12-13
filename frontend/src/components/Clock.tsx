/** One Player's Clock, counting down between frames.
 *
 * Decoration, and nothing more. The server is the only timekeeper (ADR-0008):
 * this readout reaching `0:00` declares nothing, blocks nothing and ends
 * nothing — the Game is over when `game:ended` says it is. Every frame that
 * carries Clocks resets it, so the longest it can be wrong for is one Move.
 *
 * It never compares the server's stamp with the browser's own clock. The two
 * belong to different machines, and subtracting one from the other measures how
 * badly they disagree, not how long the frame took to arrive — a laptop an hour
 * fast would show its owner an hour short. The stamp is used only to recognise
 * a *new* reading; the countdown is then measured locally from the moment that
 * reading arrived.
 */

import { useEffect, useState } from "react";

type ClockProps = {
  /** Milliseconds remaining, as of `reading`. */
  ms: number;
  /** The server's stamp for `ms` — the identity of this reading, not a date to
   *  do arithmetic with. */
  reading: string;
  /** Whether this Player holds the Turn, and so whether the time is draining. */
  running: boolean;
  /** Who this Clock belongs to, for screen readers. */
  label: string;
};

/** Under this much, the readout turns red. */
const LOW_MS = 60_000;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

export function Clock({ ms, reading, running, label }: ClockProps) {
  const remaining = useCountdown(ms, reading, running);
  const low = remaining < LOW_MS;

  return (
    <span
      className={`game-clock${running ? " game-clock-running" : ""}${low ? " game-clock-low" : ""}`}
      // Not a `role="timer"`: a live region that announces every second would
      // talk over everything else on the screen. The label carries the meaning
      // and the value is read when asked for.
      aria-label={`${label}: ${spoken(remaining)}`}
    >
      {formatted(remaining)}
    </span>
  );
}

/** `ms` as it stands now, draining in real time while `running`.
 *
 * The anchor — a reading and the local instant it arrived — is replaced
 * whenever the server sends a new one, which resets the countdown to the
 * server's number. Between those it only ever subtracts locally measured
 * elapsed time, so nothing here depends on the two machines' clocks agreeing.
 */
function useCountdown(ms: number, reading: string, running: boolean): number {
  // Stamped with the reading it was measured against. Without that, the render
  // between a new reading arriving and the effect below resetting the count
  // would subtract one Clock's elapsed time from another Clock's number.
  const [drained, setDrained] = useState({ of: anchorOf(ms, reading), ms: 0 });
  const anchor = anchorOf(ms, reading);

  useEffect(() => {
    // Read once, when the reading arrives, and never during render: a render
    // that calls `Date.now()` is not idempotent, and this component renders
    // every second.
    const at = Date.now();
    // Nothing is reset here: a count stamped with an older reading already
    // reads as zero below, so the new reading starts from the server's number
    // without this effect having to say so.
    if (!running) return;
    const tick = setInterval(() => {
      setDrained({ of: anchor, ms: Date.now() - at });
    }, MS_PER_SECOND);
    return () => {
      clearInterval(tick);
    };
  }, [anchor, running]);

  // A Clock that is not running is exactly what the server last said it was.
  const spent = running && drained.of === anchor ? drained.ms : 0;
  return Math.max(ms - spent, 0);
}

/** One reading of one Clock, as a value two renders can compare. */
function anchorOf(ms: number, reading: string): string {
  return `${reading}:${ms}`;
}

/** `mm:ss`, rounding up, so `00:00` appears only when the time is truly gone.
 *
 * Both halves padded: the two readouts sit one above the other in the header,
 * and a minutes column that loses a digit at `9:59` makes them jump sideways.
 */
function formatted(ms: number): string {
  const seconds = Math.ceil(ms / MS_PER_SECOND);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  return `${pad(minutes)}:${pad(seconds % SECONDS_PER_MINUTE)}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The same time in words, for the label a screen reader reads out. */
function spoken(ms: number): string {
  const seconds = Math.ceil(ms / MS_PER_SECOND);
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = seconds % SECONDS_PER_MINUTE;
  if (minutes === 0) return `${rest} seconds left`;
  return `${minutes} minutes ${rest} seconds left`;
}
