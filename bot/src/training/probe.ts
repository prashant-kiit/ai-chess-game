/** The gate, on a handful of **Positions**, before buying a whole **Assessment**.
 *
 *     KEY=$(grep ^LITELLM_MASTER_KEY= ../.env | cut -d= -f2-) \
 *       npx tsx src/training/probe.ts eval/suites/main-800.json 12 qwen3-0.6b-base
 *
 * An Assessment over 800 Positions is hours of **Judge** searches, and issue 04
 * says to stop rather than spend them if the **Decider** answers fewer than half
 * the Positions with a **Move**. This is how that is found out: the real
 * `llmDecider`, the real `choiceFrom`, the real parse, over the first few
 * Positions of a **Suite**, reporting the three outcomes apart.
 *
 * **It is not an Assessment and produces no `acpl`.** No Judge is started and
 * nothing is scored — a Cost needs a **Verdict**, and the point of this is to
 * find out whether there will be any Moves to cost at all. So it writes no
 * `summary.md` and nothing in `bot/eval/results/`, deliberately: a directory in
 * there is an Assessment, and a dozen Positions is not one.
 *
 * `MASK=true` runs the masked arm, `BASE_URL` points elsewhere, and the
 * correction budget is 0 — the headline configuration (ADR-0023).
 */
import { readFileSync } from "node:fs";
import { choiceFrom } from "../decider/choice.ts";
import { Transient, Unusable } from "../decider/failures.ts";
import { llmDecider } from "../decider/llm.ts";
import { sideToMove } from "../decider/rules.ts";

const suitePath = process.argv[2];
if (suitePath === undefined) {
  console.error("usage: probe <suite.json> [positions] [model]");
  process.exit(2);
}
const suite = JSON.parse(readFileSync(suitePath, "utf8")) as { positions: { fen: string }[] };
const take = Number(process.argv[3] ?? 20);
const decider = llmDecider({
  kind: "llm",
  baseUrl: process.env.BASE_URL ?? "http://localhost:4000/v1",
  model: process.argv[4] ?? "qwen3-0.6b-base",
  key: process.env.KEY ?? "",
  timeoutMs: 60_000,
  corrections: 0,
  maskLegal: process.env.MASK === "true",
});

const counts = { answered: 0, malformed: 0, illegal: 0, transient: 0 };
const seen: string[] = [];
for (const entry of suite.positions.slice(0, take)) {
  const choice = choiceFrom(entry.fen, sideToMove(entry.fen), new Set());
  if (choice === null) continue;
  try {
    const move = await decider.move(choice);
    counts.answered += 1;
    if (seen.length < 4) seen.push(`answered ${move}`);
  } catch (error) {
    if (error instanceof Unusable) {
      counts[error.kind] += 1;
      if (seen.length < 4) seen.push(`${error.kind}: ${error.message.slice(0, 90)}`);
    } else if (error instanceof Transient) {
      counts.transient += 1;
      if (seen.length < 4) seen.push(`transient: ${error.message.slice(0, 90)}`);
    } else throw error;
  }
}
console.log(JSON.stringify(counts));
seen.forEach((s) => console.log("  " + s));
