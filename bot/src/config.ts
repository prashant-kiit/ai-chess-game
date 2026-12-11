/** The `BOT_*` block, read once at startup.
 *
 * The same block the seed script reads (`spec.md#config`), out of the repo's
 * own `.env` rather than a file of the Bot's own, so the credentials it logs
 * in with cannot drift from the ones `make seed-bot` created.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DECIDER_NAMES } from "./decider/index.ts";

/** Where `.env` is: the repo root, two levels up from `bot/src/`. */
const DOTENV = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");

/** Which Decider to consult, and what it needs to reach a gateway.
 *
 * `kind` is the only field the random Decider reads. The rest are the gateway's
 * address and are required only when `kind` is not `random`: a Bot asked for an
 * LLM with no model named would otherwise fail at the first Move, several
 * minutes after the mistake was made.
 */
export type DeciderConfig = {
  /** A name from the registry in `decider/index.ts`. */
  kind: string;
  /** An OpenAI-compatible base, ending in `/v1`. The Bot knows no provider. */
  baseUrl: string;
  model: string;
  /** The **gateway's** key, not a provider's — empty for a local gateway, and
   *  then no `Authorization` header is sent at all. The provider's key lives in
   *  the gateway's own environment and the Bot never sees it. */
  key: string;
  timeoutMs: number;
};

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
  /** How this run chooses its Moves. Exactly one, never two. */
  decider: DeciderConfig;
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
    decider: readDecider(env),
  };
}

/** The `BOT_DECIDER*` block.
 *
 * `random` by default, so an untouched `.env` is the Bot that was here before
 * any of this. A name that is not in the registry is refused with the names
 * that are — a `BOT_DECIDER=opanai` that quietly fell back to random would be a
 * run that answered a question nobody asked.
 */
function readDecider(env: Record<string, string | undefined>): DeciderConfig {
  const kind = env.BOT_DECIDER ?? "random";
  if (!DECIDER_NAMES.includes(kind)) {
    throw new Error(`BOT_DECIDER is not one of ${DECIDER_NAMES.join(", ")}: ${kind}`);
  }

  // The random Decider reaches no gateway, so demanding an address for it would
  // make every existing `.env` invalid for nothing.
  const needsGateway = kind !== "random";

  return {
    kind,
    baseUrl: trimSlash(
      needsGateway ? required(env, "BOT_DECIDER_BASE_URL") : env.BOT_DECIDER_BASE_URL ?? "",
    ),
    model: needsGateway ? required(env, "BOT_DECIDER_MODEL") : env.BOT_DECIDER_MODEL ?? "",
    // No default and no complaint: a local gateway wants no key, and a remote
    // one saying 401 names itself more clearly than a guess here could.
    key: env.BOT_DECIDER_KEY ?? "",
    timeoutMs: numberFrom(env, "BOT_DECIDER_TIMEOUT_MS", 20_000),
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
