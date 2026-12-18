/** A **Suite**: the fixed **Positions** an **Assessment** is a pass over.
 *
 * A tracked JSON file under `bot/eval/suites/`. Each entry is a Position, the
 * **Judge**'s verdict on it, and nothing about any **Decider** — a Suite is the
 * question, and an Assessment is one Decider's answers to it.
 *
 * **It is never edited in place.** Append to it, or replace it under a new name.
 * That is a sentence, and `hashOf` is what makes it true: an Assessment records
 * the hash, so an edited Suite cannot be passed off as the one last month's
 * number came from.
 *
 * The loader **rejects and never skips**. A Position it quietly dropped would
 * leave two Assessments naming one Suite having run different Positions, which
 * is the whole thing the hash exists to prevent
 * (`.scratch/eval-harness/spec.md#the-suite`).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { legalMoves, sideToMove } from "../decider/rules.ts";
import { messageOf } from "../log.ts";
import type { Colour } from "../reading.ts";
import type { Value } from "./cost.ts";

/** One **Position**, with the Judge's verdict on it cached.
 *
 * The verdict is computed once when the Suite is built, which halves the
 * Judge's work at Assessment time — one search per Position instead of two —
 * and it is what the dead-Position filter read. A cached value is valid only
 * for the Judge that produced it, so `judge` below is recorded beside it.
 */
export type Entry = {
  /** The Position, in FEN. */
  fen: string;
  /** The Judge's best **Move** from here, as UCI. Costs zero by definition. */
  best: string;
  /** What the Judge says the Position is worth, from the side to move. */
  value: Value;
};

/** Which Judge produced the cached verdicts.
 *
 * Inside what the hash covers, so changing the Judge changes the hash and
 * therefore makes a new Suite under a new name — rather than a quiet
 * reinterpretation of old numbers.
 */
export type JudgeSpec = {
  /** The engine build, as the npm package names its file. */
  engine: string;
  depth: number;
  skill: number;
};

/** A Suite file, as it is written down. */
export type Suite = {
  /** The file's own name, repeated inside it so a copied file still says what
   *  it is. The loader refuses one that disagrees with its filename. */
  name: string;
  /** Where the Positions came from. Recorded because "sampled from real games"
   *  is a claim a later reader has to be able to check. */
  source: string;
  /** How they were sampled out of that source, in a sentence. */
  sampling: string;
  judge: JudgeSpec;
  /** When it was built, ISO-8601. Not load-bearing; the hash is. */
  builtAt: string;
  positions: Entry[];
};

/** A Suite as the bench holds it: the file, its hash, and `own` already derived
 *  for every Position so nothing downstream has to guess. */
export type Loaded = {
  suite: Suite;
  /** Where it was read from, for the one line the log prints. */
  path: string;
  /** `sha256:<hex>` of the file's bytes. The load-bearing half of "never edited
   *  in place". */
  hash: string;
  /** One per `suite.positions`, in order. */
  positions: readonly Position[];
};

/** One Position, checked, with the side to move settled.
 *
 * `own` is **derived from the FEN and never configured**. A configured one
 * could disagree with the Position, `choiceFrom` would answer `null`, and the
 * Position would be silently skipped — so the derivation happens once, here,
 * and a FEN whose side-to-move field cannot be read is a rejected Suite rather
 * than a skipped Position.
 */
export type Position = Entry & {
  /** Which **Colour** is choosing, which is whichever the FEN says is to move. */
  own: Colour;
  /** Every legal **Move** from here, as UCI. At least two, or the Suite is
   *  rejected: one legal Move is a Position with nothing to choose in. */
  moves: readonly string[];
};

/** The fewest legal Moves a Position may offer and still be a choice.
 *
 * Exported because the builder has to agree with the loader about it: two
 * constants would be two sources of truth for one rule, and the symptom is a
 * Suite that builds and will not load. */
export const LEAST_MOVES = 2;

/** The FEN's side-to-move field, raw, or `null` for anything else.
 *
 * The raw field and **not** `chess.js`'s view of it. `checked` compares the two
 * precisely so a FEN the library normalises — or reads differently from how it
 * is written — is a rejected Suite and not a Position that silently vanished.
 * The builder reads it too, to fill its two **Colour** buckets. */
export function sideField(fen: string): "w" | "b" | null {
  const field = fen.trim().split(/\s+/)[1];
  return field === "w" || field === "b" ? field : null;
}

/** `sha256:<hex>` over a file's bytes.
 *
 * Over the bytes and not over a re-serialisation of the parsed object: two
 * files that differ only in whitespace are still two files, and a hash that
 * normalised them away would let one be swapped for the other.
 */
export function hashOf(bytes: Buffer | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** Read a Suite, or throw naming the entry that is wrong.
 *
 * Every rejection names the index, because a 200-entry file is not something
 * anybody reads looking for the bad one.
 */
export function loadSuite(path: string, name: string): Loaded {
  const bytes = readFileSync(path);
  const suite = suiteFrom(JSON.parse(bytes.toString("utf8")) as unknown, path);

  if (suite.name !== name) {
    // A copied file that still calls itself by its old name would make an
    // Assessment's provenance name a Suite nobody could find.
    throw new Error(`${path} calls itself ${JSON.stringify(suite.name)}, not ${name}`);
  }

  return {
    suite,
    path,
    hash: hashOf(bytes),
    positions: suite.positions.map((entry, index) => checked(entry, index)),
  };
}

/** The shape of the file, before any chess is asked of it. */
function suiteFrom(parsed: unknown, path: string): Suite {
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`${path} is not a suite object`);
  }

  const suite = parsed as Partial<Suite>;
  for (const key of ["name", "source", "sampling", "builtAt"] as const) {
    if (typeof suite[key] !== "string" || suite[key] === "") {
      throw new Error(`${path} has no ${key}`);
    }
  }

  const judge = suite.judge;
  if (
    typeof judge !== "object" ||
    judge === null ||
    typeof judge.engine !== "string" ||
    !Number.isInteger(judge.depth) ||
    !Number.isInteger(judge.skill)
  ) {
    // Without this the cached verdicts are numbers of unknown provenance, and
    // every Cost computed from them is unreportable.
    throw new Error(`${path} does not record which judge produced its verdicts`);
  }

  if (!Array.isArray(suite.positions) || suite.positions.length === 0) {
    throw new Error(`${path} has no positions`);
  }

  return suite as Suite;
}

/** One entry, checked for everything that would otherwise be discovered as a
 *  silently skipped Position at Assessment time. */
function checked(entry: Entry, index: number): Position {
  const at = `${JSON.stringify(entry?.fen ?? null)} (position ${index})`;

  if (typeof entry.fen !== "string" || typeof entry.best !== "string" || !isValue(entry.value)) {
    throw new Error(`position ${index} is not an entry: a fen, a best move and a value`);
  }

  const field = sideField(entry.fen);
  if (field === null) {
    throw new Error(`${at} has no side to move: ${JSON.stringify(entry.fen.split(/\s+/)[1] ?? "")}`);
  }
  const own: Colour = field === "w" ? "white" : "black";

  let moves: string[];
  let turn: Colour;
  try {
    moves = legalMoves(entry.fen);
    turn = sideToMove(entry.fen);
  } catch (error) {
    // A Position `chess.js` will not load. The Bot's own rules library is what
    // generates the Moves a Decider chooses from, so a FEN it rejects is a
    // Position no Decider could ever be asked about.
    throw new Error(
      `${at} is not a position chess.js will load: ${messageOf(error)}`,
    );
  }

  if (turn !== own) {
    // Belt and braces against the one failure mode the derivation above exists
    // to remove: `choiceFrom` answering `null` and the Position vanishing.
    throw new Error(`${at} says ${field} to move and chess.js reads ${turn}`);
  }

  if (moves.length < LEAST_MOVES) {
    throw new Error(
      `${at} offers ${moves.length} legal move(s), fewer than ${LEAST_MOVES} — nothing to choose in`,
    );
  }

  if (!moves.includes(entry.best)) {
    // The cached verdict names a Move that is not legal here, which means the
    // verdict belongs to a different Position than the FEN beside it.
    throw new Error(`${at} caches best move ${JSON.stringify(entry.best)}, which is not legal`);
  }

  return { ...entry, own, moves };
}

function isValue(value: unknown): value is Value {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if ("cp" in record) return Number.isInteger(record.cp);
  if ("mate" in record) return Number.isInteger(record.mate);
  return false;
}
