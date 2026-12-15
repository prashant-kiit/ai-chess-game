/** A Decider that asks an LLM, through an OpenAI-compatible gateway.
 *
 * One call per Move. It is shown the Position, where both sides' pieces stand,
 * both Clocks, every legal Move and every Move the Opponent could reply with,
 * and it answers with one of ours. Choosing the piece and choosing the square
 * are one question because anyone looking at a whole board only ever had one.
 *
 * It knows no provider and no vendor SDK — only `BOT_DECIDER_BASE_URL` and a
 * model name. A new model or a new provider is a line in
 * `bot/gateway/config.yaml` and nothing here changes. That is the whole reason
 * there is a gateway.
 *
 * **It never falls back to random.** This file does not import `../random.ts`,
 * and that is the enforcement: a run has one Decider
 * (`.scratch/llm-decider/spec.md#exactly-one-decider`).
 */

import type { Config } from "../config.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import { sleep } from "../page/waits.ts";
import { Unusable, moveFrom } from "./parse.ts";
import { describePieces } from "./rules.ts";
import type { Choice, Decider } from "./types.ts";

/** Attempts per call before handing the Turn back to `playGame`.
 *
 * Not an infinite loop in here, even though a transient failure retries
 * forever: `playGame` is the only thing watching for the Game ending, the
 * socket being displaced and the credential going, and a retry loop inside one
 * call is deaf to all three. So a few quick tries, then up and round the loop,
 * which re-reads the board and comes back. Forever, but never blind.
 */
const ATTEMPTS = 3;

/** First pause between attempts, doubling, capped. A gateway that has just
 *  come back should not be waited on for another half minute. */
const FIRST_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 8_000;

/** The one thing still missing from a whole Position.
 *
 * Said out loud rather than omitted. `data-fen` carries castling rights, the en
 * passant square and the halfmove clock (ADR-0013), so the move history is all
 * that is left — the app renders no move list, and reading its store is the one
 * thing the Bot may not do. A model that assumes it can see the game so far
 * will reason about repetition it cannot actually count.
 */
const UNKNOWNS =
  "The moves played so far are unknown to you and to the program asking, so " +
  "you cannot count repetition or reason about the opening by name.";

/** What the model is playing for.
 *
 * Four clauses, not an essay. The Decider used to be told only to choose "the
 * one you judge best", which named no objective at all.
 */
const OBJECTIVE =
  "Play to win. Before choosing, consider your opponent's best reply. Prefer " +
  "moves that deliver mate or win material, and do not leave your own pieces " +
  "hanging for nothing.";

/** How to spend the Clock.
 *
 * A reasoning model will otherwise happily think for thirty seconds of a
 * five-minute Clock, which loses Games on time that it was winning on the
 * board. Advisory, because nothing here can cap the model's reasoning — the
 * gateway holds that knowledge, not the Bot.
 */
const PACE =
  "Your clock is running while you think. If it is low, answer quickly with a " +
  "sound move rather than reasoning longer for a better one.";

/** A reply that may be worth asking for again — a timeout, a rate limit, a
 *  gateway having a bad minute, or an answer nothing could be read out of.
 *  Distinct from `Fatal`, which is a premise that will not improve. */
export class Transient extends Error {
  override readonly name = "Transient";
}

export function llmDecider(config: Config): Decider {
  const endpoint = `${config.decider.baseUrl}/chat/completions`;

  return {
    name: `llm (${config.decider.model})`,

    async move(choice) {
      const reply = await ask(config, endpoint, question(choice));
      return moveFrom(reply, choice.moves);
    },
  };
}

/** The whole question, in the terms `GLOSSARY.md` uses.
 *
 * No Move is written out as an example. A small model copies one: shown
 * `{"move": "e2e4"}` it answered `e2e4` to every Position, which is unusable
 * on every Turn where that Move is not legal — so the shape is named with a
 * placeholder and the only real Moves in here are the offered ones. Exported
 * for `llm.test.ts`, which is what holds that line.
 */
export function question(choice: Choice): string {
  return [
    `You are playing ${choice.own} in a game of chess. It is your move.`,
    `Position, in FEN: ${choice.position}`,
    describePieces(choice.position),
    `Your clock: ${choice.clocks.own}. Your opponent's clock: ${choice.clocks.opponent}.`,
    "",
    `Your legal moves, in UCI, and this list is complete: ${choice.moves.join(", ")}.`,
    // Named as unknown rather than left out. An empty list would read as "your
    // opponent has no replies", which while you are in check is the opposite of
    // the truth — see `rules.ts`.
    choice.opponentMoves === null
      ? "Your opponent's replies are unknown (you are in check)."
      : `Your opponent could then reply with: ${choice.opponentMoves.join(", ")}.`,
    "",
    OBJECTIVE,
    PACE,
    UNKNOWNS,
    "",
    'Answer as JSON with a single key "move", whose value is one of your legal ' +
      'moves copied exactly as it is written above: {"move": "<one of the moves ' +
      'above>"}. A promotion is five characters, the last being the piece the ' +
      "pawn becomes.",
  ].join("\n");
}

/** One question, retried while the failure looks temporary.
 *
 * Every attempt is logged, because a Bot that has gone quiet in front of a
 * watching operator is indistinguishable from a Bot that has hung.
 */
async function ask(config: Config, endpoint: string, question: string): Promise<string> {
  let backoff = FIRST_BACKOFF_MS;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await askOnce(config, endpoint, question);
    } catch (error) {
      // Not a retry: the key, the model name or the gateway's address is
      // wrong, and asking again can only re-establish that.
      if (error instanceof Fatal) throw error;
      const why = error instanceof Error ? error.message : String(error);

      if (attempt >= ATTEMPTS) throw new Transient(why);

      log(`decider ${why}, retrying in ${Math.round(backoff / 1000)}s`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    }
  }
}

/** One POST, and the message text out of it. */
async function askOnce(config: Config, endpoint: string, question: string): Promise<string> {
  const { model, key, timeoutMs } = config.decider;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        // Only when there is one. A gateway on localhost usually wants no key,
        // and sending `Bearer ` with nothing after it reads as a bad one.
        ...(key === "" ? {} : { authorization: `Bearer ${key}` }),
      },
      body: JSON.stringify({
        model,
        // No `temperature`. A reasoning model refuses anything but 1 while its
        // reasoning is on — `gpt-6.1-terra` answers 400 to `temperature: 0` —
        // and pinning it would mean either turning reasoning off or keeping a
        // list in here of which models tolerate which value, which is the
        // provider knowledge the gateway exists to hold. So the model's own
        // default stands, and a Decider is not reproducible across Moves.
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: question }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // A timeout is the gateway being slow; anything else thrown by `fetch` is
    // the gateway not being there, which is an address to go and fix.
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error(`timed out after ${timeoutMs}ms`);
    }
    throw new Fatal(
      `cannot reach the decider gateway at ${config.decider.baseUrl} — run make gateway-up`,
    );
  }

  if (!response.ok) await refuse(response, model);

  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== "string" || text.trim() === "") {
    throw new Unusable("answered with no content");
  }
  return text;
}

/** Turn a refusal into the right kind of failure, and say which it was. */
async function refuse(response: Response, model: string): Promise<never> {
  // Read once: the body is the only place a gateway says what it disliked.
  const detail = (await response.text().catch(() => "")).slice(0, 200).replace(/\s+/g, " ").trim();

  if (response.status === 401 || response.status === 403) {
    throw new Fatal(`the decider gateway refused the key (${response.status}): ${detail}`);
  }
  if (response.status === 404) {
    throw new Fatal(`the decider gateway does not serve the model ${model}: ${detail}`);
  }
  // 429 is the one 4xx worth asking again: it is a rate limit, not a mistake.
  // Every other 4xx is the request itself being wrong — a parameter this model
  // will not take, a body it cannot read — and no amount of asking improves
  // one of those. Retrying them would turn a one-line fix into a Bot that sits
  // logging the same 400 for ever.
  if (response.status !== 429 && response.status < 500) {
    throw new Fatal(`the decider gateway rejected the request (${response.status}): ${detail}`);
  }
  // 429 and every 5xx: a gateway having a minute, which is worth asking again.
  throw new Error(`gateway said ${response.status}: ${detail}`);
}
