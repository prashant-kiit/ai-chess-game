/** The `BOT_*` block, read once at startup.
 *
 * The same block the seed script reads (`spec.md#config`), out of the repo's
 * own `.env` rather than a file of the Bot's own, so the credentials it logs
 * in with cannot drift from the ones `make seed-bot` created.
 *
 * The block is in two halves. The keys that *are* the Part — credentials and
 * the Decider — carry a Part prefix and have no shared fallback. The four that
 * describe the machine and the person watching it are shared, and take a Part
 * prefix only as an override (`.scratch/bot-vs-bot/spec.md#config`).
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DECIDER_NAMES, isDeciderKind } from "./decider/index.ts";
// The Bot's own correction budget, imported rather than restated: two copies of
// this number would be two budgets the day somebody changed one of them. The
// import back into `llm.ts` is types only, so nothing cycles at run time.
import { CORRECTIONS } from "./decider/llm.ts";
import { PART_NAMES } from "./part/index.ts";

/** Where `.env` is: the repo root, two levels up from `bot/src/`. */
const DOTENV = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");

/** The Part a run is when nobody says. Every command that worked before there
 *  was a second Part keeps working and means the same thing. */
const DEFAULT_PART = "candidate";

/** The keys that were the Bot's and are now the Candidate's, in the order the
 *  reader meets them. Each gets its own message, because the generic
 *  `CANDIDATE_BOT_USERNAME is not set` does not say what happened to the
 *  `BOT_USERNAME` that is sitting right there in the file. */
const RENAMED = [
  "USERNAME",
  "PASSWORD",
  "DECIDER",
  "DECIDER_BASE_URL",
  "DECIDER_MODEL",
  "DECIDER_KEY",
  "DECIDER_TIMEOUT_MS",
];

type Env = Record<string, string | undefined>;

/** The prefix a Part's own keys carry: `candidate` → `CANDIDATE_BOT_`. */
export function partPrefix(part: string): string {
  return `${part.toUpperCase()}_BOT_`;
}

/** Which Decider to consult, and what that Decider needs.
 *
 * A union on `kind` and not one flat record. It was flat while the only Decider
 * with any config was the LLM one, and `readDecider` carried a `needsGateway`
 * branch to say which of the four gateway fields a Decider was allowed to skip.
 * A second Decider needing none of the four and one of its own made that record
 * a lie about every run: an **Engine** has no base URL, and no Decider but the
 * LLM one has a gateway to time out against.
 *
 * Each arm is required in full. A Bot asked for an LLM with no model named, or
 * for an Engine at an impossible skill, fails at startup rather than at the
 * first Move several minutes later.
 */
/** What a Decider that reaches an LLM needs, whichever of the two it is.
 *
 * Shared because the `guided` Decider reuses the `llm` one's four keys
 * **unchanged** and adds none: no window key, no candidate-count key, no node
 * key, so a run's strength stays reportable as the Decider's name alone
 * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
 * One type rather than two identical arms, so the gateway half of `llm.ts` can
 * be handed either.
 */
export type GatewayConfig = {
  /** An OpenAI-compatible base, ending in `/v1`. The Bot knows no provider. */
  baseUrl: string;
  model: string;
  /** The **gateway's** key, not a provider's — empty for a local gateway,
   *  and then no `Authorization` header is sent at all. The provider's key
   *  lives in the gateway's own environment and the Bot never sees it. */
  key: string;
  timeoutMs: number;
  /** How many times an **Unusable** **Reply** is corrected before the Turn goes
   *  back to the caller.
   *
   * **A setting, because the Bot and the bench want different answers.** A
   * **Game** must produce a **Move**, so the Bot corrects; an **Assessment**
   * exists to say what the **Decider** did, and a rate measured after two
   * corrections is partly a measurement of correcting
   * ([ADR-0023](../../docs/adr/0023-the-unusable-rate-is-measured-uncorrected-and-unmasked.md)).
   * So the Bot's default is `CORRECTIONS` and the bench's is `0`, and neither
   * reads the other's. */
  corrections: number;
  /** Whether the gateway is asked to make an **Illegal** **Reply** impossible,
   *  by constraining what it may generate to the **Moves** that were offered.
   *
   * **Off by default, and off for the headline Assessment**, because a masked
   * Decider's Illegal rate is zero whatever it knows about chess: the number
   * stops distinguishing anything (ADR-0023). It is measured as a second arm,
   * and the gap between the two arms is how much legality the Decider learned as
   * against how much was enforced for it. Not every served model can be
   * constrained; one that cannot says so rather than quietly answering freely. */
  maskLegal: boolean;
};

export type DeciderConfig =
  | ({ kind: "llm" } & GatewayConfig)
  | ({
      /** This repo's own **Search** shortlisting, and an LLM choosing from the
       *  **Shortlist** — the other half of what `search` is, and the thing the
       *  feature exists to measure. Same four keys as `llm`, because it reaches
       *  the same gateway with a different question (`decider/prompt.ts`). */
      kind: "guided";
    } & GatewayConfig)
  | {
      /** This repo's own **Search**, playing the head of its **Shortlist**.
       *
       * **No keys at all.** Its budget is fixed in `decider/searching.ts` — 2M
       * nodes a **Position**, in a **Game** and on the bench alike
       * ([ADR-0019](../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md))
       * — and its strength is not a dial, the same stance `stockfish`'s `DEPTH`
       * and the Judge's take. A window key or a node key would make a run's strength
       * unreportable as the Decider's name alone
       * ([ADR-0015](../../docs/adr/0015-the-search-shortlists-and-does-not-choose.md)).
       */
      kind: "search";
    }
  | {
      /** The **Oracle**: the Shortlisted Move the **Judge** values best.
       *
       * Keyless, like `search`, and for a stronger reason — it has no strength
       * to configure. It is a ceiling and not a player, it consults the thing
       * that scores it, and `decider/oracle.ts` throws if anything tries to
       * build one for a **Game**
       * (`.scratch/stronger-search/issues/03-the-oracle-ceiling.md`).
       */
      kind: "oracle";
    }
  | {
      kind: "stockfish";
      /** Stockfish's own `Skill Level`, 0-20. The only strength dial that is
       *  configurable; search depth is fixed in `decider/stockfish.ts`
       *  (`.scratch/stockfish-decider/spec.md#how-strong-it-plays`). */
      skill: number;
      timeoutMs: number;
    };

/** `DECIDER_SKILL`'s bounds, which are Stockfish's own. */
const SKILL_MIN = 0;
const SKILL_MAX = 20;

export type Config = {
  /** A name from the registry in `part/index.ts`: which half of a Bot-vs-Bot
   *  run this one is. A property of the run and of nothing else. */
  part: string;
  username: string;
  password: string;
  /** The User the Baseline Invites, read whichever Part is running. Not a
   *  `BASELINE_BOT_OPPONENT` of its own: that is a second source of truth for
   *  the same name, and when the two disagree the symptom is a Baseline
   *  waiting for ever for a row that will never appear. */
  candidateUsername: string;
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
  // `process.env` wins, so `BASELINE_BOT_HEADFUL=false npm start` works and the
  // make targets can override one value without editing anyone's `.env`.
  return configFrom({ ...parseDotenv(), ...process.env });
}

/** Just the Part's `DECIDER` block, for something that logs nobody in.
 *
 * The **Assessment** harness reads precisely the Decider that
 * `make bot-login PART=...` would play with, out of the same keys, so it cannot
 * assess a model you are not playing. A second `EVAL_*` block would be a second
 * source of truth whose symptom is exactly that
 * (`.scratch/eval-harness/spec.md#running-it`).
 *
 * It does **not** go through `configFrom`: an Assessment logs nobody in, so
 * `<PART>_BOT_USERNAME` and `_PASSWORD` are read by neither it nor anything it
 * calls, and demanding them would make `make assess` fail on a `.env` that has
 * everything an Assessment needs. Here `PART=` names a config block and nothing
 * more — an Assessment has no **Part** in the glossary's sense.
 */
export function readDeciderFor(part: string): DeciderConfig {
  if (!PART_NAMES.includes(part)) {
    throw new Error(`PART is not one of ${PART_NAMES.join(", ")}: ${part}`);
  }
  const env = { ...parseDotenv(), ...process.env };
  refuseRenamed(env);
  return readDecider(env, part);
}

/** The same, over an environment handed in. The half `npm test` exercises. */
export function configFrom(env: Env): Config {
  const part = env.BOT_PART ?? DEFAULT_PART;
  if (!PART_NAMES.includes(part)) {
    throw new Error(`BOT_PART is not one of ${PART_NAMES.join(", ")}: ${part}`);
  }

  // Before anything is read, so an un-migrated `.env` is told what happened to
  // it rather than which new key it lacks.
  refuseRenamed(env);

  return {
    part,
    username: ownRequired(env, part, "USERNAME"),
    password: ownRequired(env, part, "PASSWORD"),
    // Required of every run, not just the Baseline's: the Candidate's own
    // username is this key, so there is nothing extra to set.
    candidateUsername: ownRequired(env, DEFAULT_PART, "USERNAME"),
    appUrl: trimSlash(shared(env, part, "APP_URL") ?? "http://localhost:5173"),
    headful: (shared(env, part, "HEADFUL") ?? "true") !== "false",
    slowMoMs: sharedNumber(env, part, "SLOWMO_MS", 150),
    moveDelayMs: sharedNumber(env, part, "MOVE_DELAY_MS", 1000),
    // Unprefixed: a per-run flag and not config, and the run is one Part.
    // `1` is what `make bot-resume` sets. Off, `0` and `false` are all off, so
    // a shell that exports the name empty does not turn the assertion on.
    expectGameInProgress: !["", "0", "false"].includes(env.BOT_EXPECT_GAME ?? ""),
    decider: readDecider(env, part),
  };
}

/** The Part's `DECIDER` block.
 *
 * Each Part reads its own — the Baseline may be `stockfish` while the Candidate
 * is `llm`, or both may be the same model. A single shared key would make every
 * Bot-vs-Bot Game a mirror match, which answers nothing.
 *
 * `stockfish` by default, because it needs no gateway and no model pull: a
 * fresh clone plays with nothing installed. A name that is not in the registry
 * is refused with the names that are — a `BOT_DECIDER=lmm` that quietly fell
 * back to the default would be a run that answered a question nobody asked.
 */
function readDecider(env: Env, part: string): DeciderConfig {
  const kind = own(env, part, "DECIDER") ?? "stockfish";
  if (!isDeciderKind(kind)) {
    throw new Error(
      `${partPrefix(part)}DECIDER is not one of ${DECIDER_NAMES.join(", ")}: ${kind}`,
    );
  }

  // Each arm reads its own keys and no others. An Engine reaches no gateway, so
  // demanding a gateway address for it would make every existing `.env` invalid
  // for nothing.
  if (kind === "search" || kind === "oracle") {
    // Nothing to read. Not even a timeout: the Search stops itself at its
    // budget, and the only deadline in `decider/searching.ts` is the one that says
    // the worker thread is wedged.
    return { kind };
  }

  // Both LLM Deciders, one block: `guided` reuses these four keys unchanged, so
  // a `.env` that could run `llm` can run `guided` with one word changed.
  if (kind === "llm" || kind === "guided") {
    return {
      kind,
      baseUrl: trimSlash(ownRequired(env, part, "DECIDER_BASE_URL")),
      model: ownRequired(env, part, "DECIDER_MODEL"),
      // No default and no complaint: a local gateway wants no key, and a remote
      // one saying 401 names itself more clearly than a guess here could.
      key: own(env, part, "DECIDER_KEY") ?? "",
      timeoutMs: numberFrom(env, `${partPrefix(part)}DECIDER_TIMEOUT_MS`, 20_000),
      // The Bot's defaults. The bench overrides both in `eval/main.ts`, which
      // is where the other half of ADR-0023 lives: a Game corrects because it
      // must produce a Move, and an Assessment does not because it must report
      // what happened.
      corrections: numberFrom(env, `${partPrefix(part)}DECIDER_CORRECTIONS`, CORRECTIONS),
      maskLegal: flagFrom(env, `${partPrefix(part)}DECIDER_MASK_LEGAL`),
    };
  }

  return {
    kind,
    skill: readSkill(env, part),
    // Shorter than the LLM's twenty: a fixed-depth search that has not
    // answered in ten seconds is an engine in trouble, not one thinking.
    timeoutMs: numberFrom(env, `${partPrefix(part)}DECIDER_TIMEOUT_MS`, 10_000),
  };
}

/** `Skill Level`, refused rather than clamped.
 *
 * Strength is the only thing this Decider is configured on, so a `21` quietly
 * becoming `20` is a run whose strength nobody chose — the stance `DECIDER` and
 * `BOT_PART` already take on a name that is not in their registry. The range is
 * in the message because `numberFrom` alone would accept both `21` and `7.5`.
 */
function readSkill(env: Env, part: string): number {
  const key = `${partPrefix(part)}DECIDER_SKILL`;
  const skill = numberFrom(env, key, SKILL_MIN);
  if (!Number.isInteger(skill) || skill > SKILL_MAX) {
    throw new Error(`${key} is not a whole number from ${SKILL_MIN} to ${SKILL_MAX}: ${skill}`);
  }
  return skill;
}

/** Name the rename, for the first old key still sitting beside a missing new
 *  one. Always `CANDIDATE_`, whichever Part is running: someone starting the
 *  Baseline against an un-migrated `.env` has not migrated the Candidate's
 *  keys either, and naming the Part they happen to be starting would send them
 *  to the wrong half of the file.
 *
 * One message is enough — the first missing key is the one that stops the run,
 * which is already how `required` behaves. */
function refuseRenamed(env: Env): void {
  for (const key of RENAMED) {
    const was = `BOT_${key}`;
    const now = `${partPrefix(DEFAULT_PART)}${key}`;
    if (env[was] !== undefined && env[now] === undefined) {
      throw new Error(`${was} was renamed to ${now} — see .env.example`);
    }
  }
}

/** One key, with empty read as absent: `.env` spells "unset" as `KEY=`, and a
 *  blank app URL is not an app URL. */
function value(env: Env, key: string): string | undefined {
  const raw = env[key];
  return raw === "" ? undefined : raw;
}

/** A key that *is* the Part, under the Part's own prefix and nowhere else. A
 *  `BOT_USERNAME` that still worked would hide the rename from the one person
 *  most likely to have one. */
function own(env: Env, part: string, key: string): string | undefined {
  return value(env, `${partPrefix(part)}${key}`);
}

function ownRequired(env: Env, part: string, key: string): string {
  return required(env, `${partPrefix(part)}${key}`);
}

/** A key that describes the machine: the Part's override if it has one, else
 *  the shared name. Prefixing all twelve keys is symmetric and makes `.env`
 *  carry the app URL and the slow-mo twice, free to drift into two Bots
 *  animating at different speeds. */
function shared(env: Env, part: string, key: string): string | undefined {
  return own(env, part, key) ?? value(env, `BOT_${key}`);
}

/** The same as a number, named in the error by whichever of its two names
 *  actually held the value. */
function sharedNumber(env: Env, part: string, key: string, fallback: number): number {
  const mine = `${partPrefix(part)}${key}`;
  return numberFrom(env, own(env, part, key) !== undefined ? mine : `BOT_${key}`, fallback);
}

/** A credential has no default: a Bot with a guessed password is a Bot that
 *  sits on the login screen failing, which is worse than not starting. */
function required(env: Env, key: string): string {
  const value = env[key];
  if (value === undefined || value === "") {
    throw new Error(`${key} is not set — copy the BOT_* block out of .env.example into .env`);
  }
  return value;
}

function numberFrom(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  // Refused rather than defaulted: a typo'd delay that silently becomes 1000ms
  // looks like the Bot ignoring the setting.
  if (!Number.isFinite(value) || value < 0) throw new Error(`${key} is not a number: ${raw}`);
  return value;
}

/** A `true`/`false` key, refused rather than defaulted for anything else.
 *
 * The stance `numberFrom` takes, for the same reason: a `MASK_LEGAL=yes` that
 * silently reads as `false` is an **Assessment** whose arm nobody chose, and the
 * whole point of the two arms is knowing which one produced a number. */
function flagFrom(env: Env, key: string): boolean {
  const raw = env[key];
  if (raw === undefined || raw === "") return false;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${key} is not true or false: ${raw}`);
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** The repo's `.env`, or nothing if there is none.
 *
 * Hand-parsed rather than `dotenv`: the file is a list of `KEY=value` lines
 * written for `docker compose`, which does not understand quoting or
 * interpolation either, and the Bot's dependencies are `playwright` and `tsx`.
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
