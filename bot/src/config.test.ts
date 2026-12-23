/** Reading the `BOT_*` block: which Part a run is, and which keys are its own.
 *
 * Against `configFrom`, the pure half — `readConfig` is that function over
 * `.env` merged under `process.env`, and the merge is not what is in question.
 * Nothing here touches the file or the real environment.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { configFrom } from "./config.ts";

/** The least an un-migrated `.env` has to grow to be a valid one. */
const MIGRATED = {
  CANDIDATE_BOT_USERNAME: "candidate-bot",
  CANDIDATE_BOT_PASSWORD: "candidate-password",
  BASELINE_BOT_USERNAME: "baseline-bot",
  BASELINE_BOT_PASSWORD: "baseline-password",
};

test("no BOT_PART is the Candidate, reading the Candidate's own keys", () => {
  const config = configFrom({ ...MIGRATED });

  assert.equal(config.part, "candidate");
  assert.equal(config.username, "candidate-bot");
  assert.equal(config.password, "candidate-password");
});

test("BOT_PART=baseline reads the Baseline's own keys", () => {
  const config = configFrom({ ...MIGRATED, BOT_PART: "baseline" });

  assert.equal(config.part, "baseline");
  assert.equal(config.username, "baseline-bot");
  assert.equal(config.password, "baseline-password");
});

test("the Candidate's username is read whichever Part is running", () => {
  // The Baseline Invites that name and no other, so it reads the key the
  // Candidate logs in with rather than a second name of its own.
  const baseline = configFrom({ ...MIGRATED, BOT_PART: "baseline" });

  assert.equal(baseline.candidateUsername, "candidate-bot");
});

test("each Part reads its own Decider", () => {
  const env = {
    ...MIGRATED,
    CANDIDATE_BOT_DECIDER: "llm",
    CANDIDATE_BOT_DECIDER_BASE_URL: "http://localhost:4000/v1",
    CANDIDATE_BOT_DECIDER_MODEL: "a-model",
    BASELINE_BOT_DECIDER: "stockfish",
  };

  assert.equal(configFrom(env).decider.kind, "llm");
  assert.equal(configFrom({ ...env, BOT_PART: "baseline" }).decider.kind, "stockfish");
});

test("a machine key falls back to the shared name", () => {
  const config = configFrom({ ...MIGRATED, BOT_HEADFUL: "false", BOT_SLOWMO_MS: "25" });

  assert.equal(config.headful, false);
  assert.equal(config.slowMoMs, 25);
});

test("a Part's override of a machine key beats the shared name", () => {
  // `BASELINE_BOT_HEADFUL=false` is how you watch only the Candidate.
  const env = { ...MIGRATED, BOT_HEADFUL: "true", BASELINE_BOT_HEADFUL: "false" };

  assert.equal(configFrom({ ...env, BOT_PART: "baseline" }).headful, false);
  assert.equal(configFrom(env).headful, true);
});

test("a Part key has no shared fallback", () => {
  // The whole point of the rename: a `BOT_USERNAME` that still worked would
  // hide it from the one person most likely to have one.
  assert.throws(
    () => configFrom({ BOT_USERNAME: "bot", BOT_PASSWORD: "bot-password" }),
    /BOT_USERNAME was renamed to CANDIDATE_BOT_USERNAME — see \.env\.example/,
  );
});

test("a renamed key names the rename, not the absence", () => {
  assert.throws(
    () => configFrom({ ...MIGRATED, CANDIDATE_BOT_PASSWORD: undefined, BOT_PASSWORD: "p" }),
    /BOT_PASSWORD was renamed to CANDIDATE_BOT_PASSWORD/,
  );
  assert.throws(
    () => configFrom({ ...MIGRATED, BOT_DECIDER_MODEL: "a-model" }),
    /BOT_DECIDER_MODEL was renamed to CANDIDATE_BOT_DECIDER_MODEL/,
  );
});

test("the rename says CANDIDATE_ whichever Part is running", () => {
  // Someone starting the Baseline against an un-migrated `.env` has not
  // migrated the Candidate's keys either, and naming the Part they happen to
  // be starting sends them to the wrong half of the file.
  assert.throws(
    () => configFrom({ BOT_PART: "baseline", BOT_USERNAME: "bot", BOT_PASSWORD: "p" }),
    /BOT_USERNAME was renamed to CANDIDATE_BOT_USERNAME/,
  );
});

test("a migrated key leaves the old one harmless", () => {
  const config = configFrom({ ...MIGRATED, BOT_USERNAME: "a-leftover" });

  assert.equal(config.username, "candidate-bot");
});

test("a BOT_PART nobody implements is refused with the ones that are", () => {
  assert.throws(
    () => configFrom({ ...MIGRATED, BOT_PART: "baselien" }),
    /BOT_PART is not one of candidate, baseline: baselien/,
  );
});

test("a Decider nobody implements is refused with the ones that are", () => {
  assert.throws(
    () => configFrom({ ...MIGRATED, CANDIDATE_BOT_DECIDER: "lmm" }),
    /CANDIDATE_BOT_DECIDER is not one of guided, llm, oracle, search, stockfish: lmm/,
  );
});

test("the Search Decider reads no keys at all", () => {
  // Not even a timeout. Its budget is fixed in `decider/searching.ts`, because a
  // run's strength has to stay reportable as the Decider's name alone.
  const config = configFrom({
    ...MIGRATED,
    CANDIDATE_BOT_DECIDER: "search",
    // Keys another Decider would need, and this one ignores.
    CANDIDATE_BOT_DECIDER_SKILL: "nonsense",
    CANDIDATE_BOT_DECIDER_BASE_URL: "",
  });

  assert.deepEqual(config.decider, { kind: "search" });
});

test("the guided Decider reads the LLM's keys and no new ones", () => {
  // The whole of its config, and the reason `.env` needs nothing added to run
  // it: it reaches the same gateway with a different question. No window key,
  // no candidate count, no node budget.
  //
  // **Six keys now, and it was four.** `corrections` and `maskLegal` were added
  // for the bench (ADR-0023) and both LLM Deciders read them, which keeps the
  // invariant this test exists for: `guided` reads nothing `llm` does not. They
  // are not strength dials in the sense ADR-0015 forbids, but they do change a
  // number, which is exactly why ADR-0023 puts both in the provenance table
  // beside the Suite hash rather than leaving them to be inferred.
  const config = configFrom({
    ...MIGRATED,
    CANDIDATE_BOT_DECIDER: "guided",
    CANDIDATE_BOT_DECIDER_BASE_URL: "http://localhost:4000/v1/",
    CANDIDATE_BOT_DECIDER_MODEL: "llama3.2-3b",
  });

  assert.deepEqual(config.decider, {
    kind: "guided",
    baseUrl: "http://localhost:4000/v1",
    model: "llama3.2-3b",
    key: "",
    timeoutMs: 20_000,
    // The Bot's defaults: it corrects, because a Game must produce a Move, and
    // it masks nothing. The bench overrides both.
    corrections: 2,
    maskLegal: false,
  });
});

test("the guided Decider still needs a gateway to reach", () => {
  // It asks an LLM, so a missing base URL is the same startup error it is for
  // `llm` — and not a run that quietly plays the head of every Shortlist.
  assert.throws(
    () => configFrom({ ...MIGRATED, CANDIDATE_BOT_DECIDER: "guided" }),
    /CANDIDATE_BOT_DECIDER_BASE_URL is not set/,
  );
});

test("the Engine's skill defaults to the floor", () => {
  const config = configFrom({ ...MIGRATED, CANDIDATE_BOT_DECIDER: "stockfish" });

  // Narrowed rather than asserted on directly: `decider` is a union now, and a
  // test that reached for `.skill` on the wrong arm would not compile.
  assert.equal(config.decider.kind, "stockfish");
  if (config.decider.kind !== "stockfish") return;
  assert.equal(config.decider.skill, 0);
  assert.equal(config.decider.timeoutMs, 10_000);
});

test("the Engine takes a skill, and refuses one outside the range", () => {
  const env = { ...MIGRATED, CANDIDATE_BOT_DECIDER: "stockfish" };

  const config = configFrom({ ...env, CANDIDATE_BOT_DECIDER_SKILL: "7" });
  assert.equal(config.decider.kind === "stockfish" && config.decider.skill, 7);

  // Refused and not clamped: strength is the only thing this Decider is
  // configured on, so a 21 quietly becoming 20 is a run whose strength nobody
  // chose.
  const range = /CANDIDATE_BOT_DECIDER_SKILL is not a whole number from 0 to 20/;
  assert.throws(() => configFrom({ ...env, CANDIDATE_BOT_DECIDER_SKILL: "21" }), range);
  assert.throws(() => configFrom({ ...env, CANDIDATE_BOT_DECIDER_SKILL: "7.5" }), range);
  // Negative and non-numeric are `numberFrom`'s own refusals, which say the key
  // is not a number at all.
  assert.throws(
    () => configFrom({ ...env, CANDIDATE_BOT_DECIDER_SKILL: "-1" }),
    /CANDIDATE_BOT_DECIDER_SKILL is not a number: -1/,
  );
  assert.throws(
    () => configFrom({ ...env, CANDIDATE_BOT_DECIDER_SKILL: "strong" }),
    /CANDIDATE_BOT_DECIDER_SKILL is not a number: strong/,
  );
});

test("an untouched .env gets the Engine, which needs no gateway and no model", () => {
  // An untouched `.env` plays: Stockfish is an npm dependency, so a fresh clone
  // needs neither `make gateway-up` nor a model pull.
  const config = configFrom({ ...MIGRATED });

  assert.deepEqual(config.decider, { kind: "stockfish", skill: 0, timeoutMs: 10_000 });
});

test("the LLM Decider reads none of the Engine's keys", () => {
  // Each arm reads its own keys and no others, so a skill left behind from when
  // this Part was on the Engine is not a reason to refuse an `llm` run.
  const config = configFrom({
    ...MIGRATED,
    CANDIDATE_BOT_DECIDER: "llm",
    CANDIDATE_BOT_DECIDER_BASE_URL: "http://localhost:4000/v1",
    CANDIDATE_BOT_DECIDER_MODEL: "a-model",
    CANDIDATE_BOT_DECIDER_SKILL: "99",
  });

  assert.equal(config.decider.kind, "llm");
});
