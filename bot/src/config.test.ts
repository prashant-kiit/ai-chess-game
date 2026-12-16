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
    BASELINE_BOT_DECIDER: "random",
  };

  assert.equal(configFrom(env).decider.kind, "llm");
  assert.equal(configFrom({ ...env, BOT_PART: "baseline" }).decider.kind, "random");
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
