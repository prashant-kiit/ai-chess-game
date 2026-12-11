/** `bot/.run/`: the pidfile lock, and somewhere to drop evidence.
 *
 * Gitignored, and the only state the Bot keeps on disk. Nothing in here is a
 * browser profile — a fresh context every start is the point (`spec.md#the-ui-
 * is-the-only-interface`), so there is no storage state to persist.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".run");
const PIDFILE = join(RUN_DIR, "bot.pid");

/** Take the lock, or throw naming the process that already holds it.
 *
 * The pidfile is the lock as well as the address `make bot-logout` signals, so
 * the two cannot disagree about which process is the Bot. Two Bots on one
 * account would only displace each other's socket (`spec.md#one-thing-at-a-
 * time`), so this makes it impossible by accident.
 *
 * Returns the release, to be called once on the way out.
 */
export function lock(): () => void {
  mkdirSync(RUN_DIR, { recursive: true });

  const holder = runningHolder();
  if (holder !== null) throw new Error(`bot already running (pid ${holder})`);

  // Overwritten, not appended to: a pidfile left behind by a crash names a pid
  // that is gone, and `runningHolder` has just established this one is.
  writeFileSync(PIDFILE, `${process.pid}\n`, "utf8");

  return () => {
    rmSync(PIDFILE, { force: true });
  };
}

/** The pid in the pidfile if that process is alive, else null. */
function runningHolder(): number | null {
  let recorded: number;
  try {
    recorded = Number(readFileSync(PIDFILE, "utf8").trim());
  } catch {
    return null;
  }
  if (!Number.isInteger(recorded) || recorded <= 0) return null;

  try {
    // Signal 0 checks for the process without touching it.
    process.kill(recorded, 0);
    return recorded;
  } catch {
    // Gone, or ours to signal no longer — either way nobody holds the lock.
    return null;
  }
}

/** A file in `bot/.run/`, named for now and for what it is. */
export function runPath(label: string, extension: string): string {
  mkdirSync(RUN_DIR, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  return join(RUN_DIR, `${stamp}-${label}.${extension}`);
}
