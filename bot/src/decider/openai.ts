/** A Decider that asks an LLM, through an OpenAI-compatible gateway.
 *
 * Two calls per Move: rank our pieces, then choose among the squares the app
 * lit up for whichever of them the Bot managed to pick up. The second call can
 * only name a legal Move, because those are the only squares it is shown.
 *
 * It knows no provider and no vendor SDK — only `BOT_DECIDER_BASE_URL` and a
 * model name. A new model or a new provider is a line in
 * `bot/gateway/config.yaml` and nothing here changes. That is the whole reason
 * there is a gateway: the Bot has two dependencies and hand-parses `.env`
 * rather than take a third.
 *
 * **It never falls back to random.** This file does not import `../random.ts`,
 * and that is the enforcement: a run has one Decider
 * (`.scratch/llm-decider/spec.md#exactly-one-decider`).
 */

import type { Config } from "../config.ts";
import { Fatal } from "../fatal.ts";
import { log } from "../log.ts";
import { sleep } from "../page/waits.ts";
import { Unusable, squaresFrom } from "./parse.ts";
import type { BoardView, Decider } from "./types.ts";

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

/** What the model is told it does not know.
 *
 * Said out loud rather than omitted. The placement is a FEN board field and
 * nothing more — the app renders no castling rights, no en passant square, no
 * clocks and no move list, and reading its store is the one thing the Bot may
 * not do. A model handed a bare board field will otherwise reason as if it had
 * a whole Position.
 */
const UNKNOWNS =
  "You are shown only where the pieces stand. Castling rights, en passant " +
  "availability, the halfmove clock and the moves played so far are unknown to " +
  "you and to the program asking: do not assume any of them.";

/** A reply that may be worth asking for again — a timeout, a rate limit, a
 *  gateway having a bad minute, or an answer nothing could be read out of.
 *  Distinct from `Fatal`, which is a premise that will not improve. */
export class Transient extends Error {
  override readonly name = "Transient";
}

export function openAiDecider(config: Config): Decider {
  const endpoint = `${config.decider.baseUrl}/chat/completions`;

  return {
    name: `openai (${config.decider.model})`,

    async pieces(view, candidates) {
      const reply = await ask(
        config,
        endpoint,
        `${describe(view)}\n\n` +
          `Your pieces stand on: ${candidates.join(", ")}.\n` +
          "Rank every one of those squares, the piece you most want to move " +
          "first. You cannot see which pieces have legal moves, so a ranking " +
          "is all that is wanted — the program will take the first one that " +
          "can actually move.\n" +
          'Answer as JSON: {"squares": ["e2", "g1", ...]}, using only the ' +
          "squares listed above.",
      );
      return squaresFrom(reply, "squares", candidates);
    },

    async destination(view, from, lit) {
      const reply = await ask(
        config,
        endpoint,
        `${describe(view)}\n\n` +
          `You have picked up the piece on ${from}. The legal destinations ` +
          `for it are: ${lit.join(", ")}. That list is complete and every ` +
          "square in it is legal.\n" +
          "Choose the one you judge best.\n" +
          'Answer as JSON: {"to": "e4"}, using one of the squares listed above.',
      );
      // A ranking of one: the first offered square it named.
      return squaresFrom(reply, "to", lit)[0] as string;
    },
  };
}

/** The board as the model is told it, in the terms `GLOSSARY.md` uses. */
function describe(view: BoardView): string {
  return (
    `You are playing ${view.own} in a game of chess. It is your move.\n` +
    `Piece placement, in the board field of FEN: ${view.placement}\n` +
    (view.inCheck ? "You are in check.\n" : "") +
    UNKNOWNS
  );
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
