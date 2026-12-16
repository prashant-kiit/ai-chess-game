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

/** One pidfile per Part, which `make bot-logout PART=...` is the other half of.
 *
 * A stale `bot.pid` from before there were Parts is nobody's lock and is left
 * alone: `.run/` is gitignored and `make bot-logout` already exits zero on a
 * missing pidfile, so there is nothing to migrate.
 */
function pidfileFor(part: string): string {
  return join(RUN_DIR, `${part}.pid`);
}

/** Take the Part's lock, or throw naming the process that already holds it.
 *
 * The pidfile is the lock as well as the address `make bot-logout` signals, so
 * the two cannot disagree about which process is the Bot. The lock's reason is
 * per-account — two Bots on one account would only displace each other's
 * socket (`spec.md#one-thing-at-a-time`) — so it is per Part: two Bots on two
 * accounts must both be able to hold one, and a second Candidate must still be
 * refused.
 *
 * The refusal names the Part, because `bot already running (pid N)` is now
 * ambiguous between two processes that are allowed to coexist.
 *
 * Returns the release, to be called once on the way out.
 */
export function lock(part: string): () => void {
  mkdirSync(RUN_DIR, { recursive: true });

  const pidfile = pidfileFor(part);
  const holder = runningHolder(pidfile);
  if (holder !== null) throw new Error(`${part} bot already running (pid ${holder})`);

  // Overwritten, not appended to: a pidfile left behind by a crash names a pid
  // that is gone, and `runningHolder` has just established this one is.
  writeFileSync(pidfile, `${process.pid}\n`, "utf8");

  return () => {
    rmSync(pidfile, { force: true });
  };
}

/** The pid in the pidfile if that process is alive, else null. */
function runningHolder(pidfile: string): number | null {
  let recorded: number;
  try {
    recorded = Number(readFileSync(pidfile, "utf8").trim());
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

/** A file in `bot/.run/<part>/`, named for now and for what it is.
 *
 * Per Part, because one shared directory makes a failure unattributable once
 * two Bots are writing into it.
 */
export function runPath(part: string, label: string, extension: string): string {
  const dir = join(RUN_DIR, part);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  return join(dir, `${stamp}-${label}.${extension}`);
}
