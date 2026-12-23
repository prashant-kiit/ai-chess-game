# A fine-tuned Decider is measured on the prompt it was trained for

A model fine-tuned to choose **Moves** is fine-tuned on some particular way of
being asked. The `llm` **Decider** asks a specific question — the **Position** in
FEN, where the pieces stand, the complete list of offered Moves in UCI, the
**Opponent**'s replies, an objective, and a JSON shape with no example Move in it
(`decider/llm.ts`). A fine-tune trained on a bare Position and asked that
question is being asked something it has never seen, and a fine-tune trained on
that question and then asked a bare Position is the same mistake mirrored. Either
way the **Assessment** measures the mismatch and reports it as chess.

So training data is generated in the exact format `question()` produces, and the
fine-tuned Decider is the `llm` Decider — same Decider kind, same prompt, same
parse, same refusal to guess at a near-miss — reached through the **Gateway** by
model name, as every Decider that consults an LLM already is. A checkpoint is a
line in the gateway's config and nothing in `bot/src` changes.

**The adapter is fixed too.** The fine-tune is LoRA at one rank, on one set of
target modules, identical at every point of the curve. Rank is a second thing a
curve can be about — a flat top under a small adapter says "the adapter ran out"
as readily as "the data ran out" — so it is pinned beside the prompt and recorded
in the provenance rather than tuned per point. A curve about rank is a different
curve, and it is not this one.

**This is what makes a before and after a comparison.** A fine-tune measured
through a new Decider kind with its own prompt differs from the baseline in the
model *and* in the asking, and no number from it attributes to either. Holding
the asking fixed costs nothing at training time — the prompt is a string the
generator emits — and buys the one thing the work is for.

## Considered Options

- **A new Decider kind with a minimal prompt**, which is what a Position-to-Move
  policy naturally wants, and which would be cheaper to serve. Rejected above:
  it makes every comparison two-variable. Worth revisiting once a curve exists,
  as a separate question about how much of the prompt the fine-tune still needs.
- **Train on both the `llm` and the `guided` prompt**, so one checkpoint serves
  both Deciders. Rejected as a doubling of the training design for a secondary
  question. Instead one checkpoint is assessed as the `guided` chooser
  unchanged, and whatever it scores is reported as transfer — a format it was
  not trained for is the point of that measurement, not a flaw in it.
- **Freeze the prompt in the training data and let `llm.ts` drift.** Rejected:
  the prompt would then exist in two places, and the first edit to either silently
  ends the comparison. `question()` is the one copy, and the generator calls it.
