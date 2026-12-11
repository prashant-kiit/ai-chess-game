/** The `BOT_*` block, read once at startup.
 *
 * The same block the seed script reads (`spec.md#config`), out of the repo's
 * own `.env` rather than a file of the Bot's own, so the credentials it logs
 * in with cannot drift from the ones `make seed-bot` created.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where `.env` is: the repo root, two levels up from `bot/src/`. */
const DOTENV = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");

export type Config = {
  username: string;
  password: string;
  /** Where a person would reach the app — the Bot uses no other address. */
  appUrl: string;
  /** Show the browser. On by default: watching it play is the point. */
  headful: boolean;
  /** Playwright's own pause between operations, so a human can follow along. */
  slowMoMs: number;
  /** The pause before each Move, so a Game is watchable rather than a blur. */
  moveDelayMs: number;
  /** Refuse to settle into the lobby at the first login: there is supposed to
   *  be a Game In Progress to walk back into, and `make bot-resume` is the
   *  claim that there is. Off for `make bot-login`, which asserts nothing. */
  expectGameInProgress: boolean;
};

/** Read the config, or throw with the name of what is missing. */
export function readConfig(): Config {
  // `process.env` wins, so `BOT_HEADFUL=false npm start` works and the make
  // targets can override one value without editing anyone's `.env`.
  const env = { ...parseDotenv(), ...process.env };

  return {
    username: required(env, "BOT_USERNAME"),
    password: required(env, "BOT_PASSWORD"),
    appUrl: trimSlash(env.BOT_APP_URL ?? "http://localhost:5173"),
    headful: (env.BOT_HEADFUL ?? "true") !== "false",
    slowMoMs: numberFrom(env, "BOT_SLOWMO_MS", 150),
    moveDelayMs: numberFrom(env, "BOT_MOVE_DELAY_MS", 1000),
    // `1` is what `make bot-resume` sets. Off, `0` and `false` are all off, so
    // a shell that exports the name empty does not turn the assertion on.
    expectGameInProgress: !["", "0", "false"].includes(env.BOT_EXPECT_GAME ?? ""),
  };
}

/** A credential has no default: a Bot with a guessed password is a Bot that
 *  sits on the login screen failing, which is worse than not starting. */
function required(env: Record<string, string | undefined>, key: string): string {
  const value = env[key];
  if (value === undefined || value === "") {
    throw new Error(`${key} is not set — copy the BOT_* block out of .env.example into .env`);
  }
  return value;
}

function numberFrom(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  // Refused rather than defaulted: a typo'd delay that silently becomes 1000ms
  // looks like the Bot ignoring the setting.
  if (!Number.isFinite(value) || value < 0) throw new Error(`${key} is not a number: ${raw}`);
  return value;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** The repo's `.env`, or nothing if there is none.
 *
 * Hand-parsed rather than `dotenv`: the file is six `KEY=value` lines written
 * for `docker compose`, which does not understand quoting or interpolation
 * either, and the Bot's dependencies are `playwright` and `tsx`.
 */
function parseDotenv(): Record<string, string> {
  let text: string;
  try {
    text = readFileSync(DOTENV, "utf8");
  } catch {
    // Not an error: the make targets export these, and so may a shell.
    return {};
  }

  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*(?<key>[A-Za-z_][A-Za-z0-9_]*)\s*=(?<value>.*)$/.exec(line);
    const key = match?.groups?.key;
    const value = match?.groups?.value;
    if (key === undefined || value === undefined) continue;
    values[key] = value.trim();
  }
  return values;
}
