/** A Decider that asks an LLM, through an OpenAI-compatible gateway.
 *
 * One call per Move. It is shown the Position, where both sides' pieces stand,
 * every legal Move and every Move the Opponent could reply with, and it answers
 * with one of ours. Choosing the piece and choosing the square are one question
 * because anyone looking at a whole board only ever had one.
 *
 * **It is not shown a Clock**, and nothing in the prompt mentions time
 * ([ADR-0019](../../../docs/adr/0019-the-search-spends-nodes-and-never-the-clock.md)):
 * a model shown time it cannot act on invents urgency. `llm.test.ts` holds it.
 *
 * It knows no provider and no vendor SDK — only `BOT_DECIDER_BASE_URL` and a
 * model name. A new model or a new provider is a line in
 * `bot/gateway/config.yaml` and nothing here changes. That is the whole reason
 * there is a gateway.
 *
 * **It never defers to another Decider.** A gateway that is down means the Bot
 * waits and keeps asking this one: a run has one Decider
 * (`.scratch/remove-random-and-hosted-models/spec.md#exactly-one-decider`).
 */

import type { DeciderConfig, GatewayConfig } from "../config.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import { sleep } from "../page/waits.ts";
import { Transient, Unusable } from "./failures.ts";
import { moveFrom } from "./parse.ts";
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

/** Re-asks after an **unusable** reply, which is a different budget from
 *  `ATTEMPTS` and deliberately so.
 *
 * `ATTEMPTS` is for a gateway that did not answer; this is for a gateway that
 * answered with something that was not an offered **Move**. Measured rather
 * than guessed: of the 14 Positions `llama3.2-3b` lost this way over the `main`
 * Suite, 11 answered a Move on a fresh ask and 3 did not — those three named
 * the *square its own knight stood on* (`d5`, `a4`, `d5`) and named it again
 * every time the same question was put. Two corrections recovered all 14.
 *
 * It is not more, because a model that has now been told twice is not learning
 * on the third: the Turn is better handed back to `playGame`, which re-reads
 * the board and comes round again.
 */
export const CORRECTIONS = 2;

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
 *
 * Exported because `prompt.ts` asks a different question of the same model and
 * wants the same objective: two copies of this sentence would be two objectives
 * the moment somebody edited one of them.
 */
export const OBJECTIVE =
  "Play to win. Before choosing, consider your opponent's best reply. Prefer " +
  "moves that deliver mate or win material, and do not leave your own pieces " +
  "hanging for nothing.";

type LlmConfig = Extract<DeciderConfig, { kind: "llm" }>;

/** One turn of the conversation, as the gateway's API writes it. */
export type Message = { role: string; content: string };

/** One question to the gateway, retried while the failure looks temporary, for
 *  a Decider that has its own question to ask.
 *
 * The whole of the gateway in one function, so `guided.ts` reaches it without
 * reimplementing the POST, the backoff, the `Fatal`/`Transient` split or the
 * header a local gateway must not be sent. What a Decider supplies is the
 * question; what this supplies is the asking.
 */
export type Asking = (messages: Message[], allowed?: readonly string[]) => Promise<string>;

export function asking(config: GatewayConfig): Asking {
  const endpoint = `${config.baseUrl}/chat/completions`;
  return async (messages, allowed) => await ask(config, endpoint, messages, allowed);
}

export function llmDecider(config: LlmConfig): Decider {
  const gateway = asking(config);

  return {
    // The gateway included: it is the other half of what was asked, and
    // `main.ts` no longer knows one Decider's config from another's.
    name: `llm (${config.model}) via ${config.baseUrl}`,

    async move(choice) {
      return await answer(
        choice.moves,
        question(choice),
        gateway,
        new Map(),
        config.corrections,
      );
    },
  };
}

/** The **Move** a Decider settles on, after being corrected if it needs it.
 *
 * The whole of what happens to an unusable reply, and the seam `llm.test.ts`
 * tests: `ask` is handed in, so the loop is exercised without a gateway and
 * `moveFrom` is the real one. A test here fails for the reason a Game would.
 *
 * **The model corrects itself.** Nothing in here maps a reply onto a Move
 * nobody named — `parse.ts` and `offered.ts` still refuse to guess, and they
 * should: a near-miss repaired on the model's behalf puts a Move on the board
 * that nothing chose. What this does instead is tell the model *what was wrong
 * with the reply* and ask again, which is the one thing a plain repeat of the
 * question cannot do. A repeat recovers the Positions that were variance and
 * none of the Positions that were not.
 *
 * The rejected reply goes into the conversation as the model's own turn,
 * because a correction with nothing to correct reads as a fresh question and
 * gets the same answer back.
 *
 * **`spellings` is not a repair.** A Decider whose prompt shows a Move twice —
 * `guided.ts` shows `Move g1f3, written Nf3.` — has offered the model two names
 * for one Move, and a model that copies either has done as it was asked. So the
 * caller says which other spellings it put in front of the model and which Move
 * each one is; a reply naming one of them is a hit, not a near-miss repaired on
 * the model's behalf. Nothing is inferred here: an alternative the caller did
 * not list is as unusable as it ever was, and the correction still quotes
 * `offered` alone, so what the model is told to copy stays one notation.
 */
export async function answer(
  offered: readonly string[],
  asked: string,
  ask: Asking,
  spellings: ReadonlyMap<string, string> = new Map(),
  corrections: number = CORRECTIONS,
): Promise<string> {
  const messages: Message[] = [{ role: "user", content: asked }];
  // What counts as naming a Move, which is not the same list as what a
  // correction quotes back: the alternatives are accepted and never suggested.
  const named = [...offered, ...spellings.keys()];

  for (let correction = 0; ; correction += 1) {
    // `named` and not `offered`: a caller that showed the model two spellings of
    // one Move has offered both, and a masked run that allowed only one of them
    // would forbid an answer the prompt invited.
    const reply = await ask(messages, named);
    try {
      const move = moveFrom(reply, named);
      return spellings.get(move) ?? move;
    } catch (error) {
      // Only an unusable reply is worth correcting. Anything else is the
      // gateway or a premise, and saying "that is not a legal move" to a 500
      // would be nonsense.
      if (!(error instanceof Unusable) || correction >= corrections) throw error;

      log(`decider ${error.message}, correcting`);
      messages.push({ role: "assistant", content: reply });
      messages.push({ role: "user", content: corrected(offered, reply) });
    }
  }
}

/** What to say about a reply that named no offered **Move**.
 *
 * It quotes the reply back. The rejected turn is in the conversation already,
 * but a correction that does not say *which* answer was wrong is a correction
 * the model has to go and find the subject of — and the three Positions this
 * exists for are ones where it answered the same thing twice.
 *
 * Quoted raw rather than re-parsed: the reply is whatever the model said, and
 * `parse.ts` is the only thing that reads one. Truncated, because a model that
 * answered with an essay should not have the essay read back to it.
 *
 * The list again, because the reply is evidence the model did not read it the
 * first time. No example **Move**: a small model shown one copies it, which is
 * the whole reason `question` has none either.
 */
function corrected(offered: readonly string[], reply: string): string {
  return [
    `You answered ${JSON.stringify(reply.trim().slice(0, 120))}, which is not one of your`,
    "legal moves. Do not name a square, a piece, or a move in any other notation.",
    `Copy one of these exactly, and nothing else: ${offered.join(", ")}.`,
    'Answer as JSON: {"move": "<one of the moves above>"}.',
  ].join(" ");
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
async function ask(
  config: GatewayConfig,
  endpoint: string,
  messages: Message[],
  allowed: readonly string[] | undefined,
): Promise<string> {
  let backoff = FIRST_BACKOFF_MS;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await askOnce(config, endpoint, messages, allowed);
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
async function askOnce(
  config: GatewayConfig,
  endpoint: string,
  messages: Message[],
  allowed: readonly string[] | undefined,
): Promise<string> {
  const { model, key, timeoutMs } = config;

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
        response_format: formatFor(config, allowed),
        messages,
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
      `cannot reach the decider gateway at ${config.baseUrl} — run make gateway-up`,
    );
  }

  if (!response.ok) await refuse(response, model);

  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== "string" || text.trim() === "") {
    throw new Unusable("malformed", "answered with no content");
  }
  return text;
}

/** What the gateway is told the **Reply** must look like.
 *
 * Ordinarily a JSON object and nothing more: the model is shown the offered
 * **Moves** in the prompt and is free to answer with something that is not one of
 * them, which is the whole of what an **Illegal** rate measures.
 *
 * **Masked, it is a schema whose `move` is an enum of the offered Moves.** The
 * gateway then cannot emit anything else, so the Illegal rate is zero by
 * construction — which is why this is an arm and never the default (ADR-0023).
 * Nothing here repairs a Reply and nothing here infers a Move: `parse.ts` and
 * `offered.ts` are unchanged, and a masked run that somehow produces a Move
 * nobody offered is still counted as Illegal rather than quietly accepted.
 *
 * A gateway that does not support `json_schema` answers 400, which `refuse`
 * turns into a `Fatal` naming the model — the masked arm then does not exist for
 * that model, said out loud rather than silently skipped.
 */
function formatFor(
  config: GatewayConfig,
  allowed: readonly string[] | undefined,
): Record<string, unknown> {
  if (!config.maskLegal || allowed === undefined || allowed.length === 0) {
    return { type: "json_object" };
  }

  return {
    type: "json_schema",
    json_schema: {
      name: "move",
      strict: true,
      schema: {
        type: "object",
        properties: { move: { type: "string", enum: [...allowed] } },
        required: ["move"],
        additionalProperties: false,
      },
    },
  };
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
