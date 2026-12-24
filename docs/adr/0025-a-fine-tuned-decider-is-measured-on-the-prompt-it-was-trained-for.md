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

## Amended: the stack beneath the pin changed, the pin did not

[ADR-0026](./0026-the-training-stack-is-os-neutral.md) replaced the Apple-only
toolchain this ADR was written over — `mlx_lm.lora` for training, `mlx_lm.server`
for serving — with PyTorch, `peft` and `trl` for training and Ollama for serving.

**Everything this ADR pins is unchanged**, and is pinned in `training/train.py`
exactly as it was in the removed `training/lora.py`: rank 16, scale 20.0,
dropout 0.0, the top 16 of Qwen3-0.6B's 28 layers, batch 4, max sequence 1024,
learning rate 1e-5, every point of the curve, constants rather than flags. The
prompt is still `question()`'s own output, the Decider is still the `llm`
Decider, and a checkpoint is still a line in `bot/gateway/config.yaml`.

Two translations were needed and neither is a change of policy:

- **`scale` is `lora_alpha`.** The same number under `peft`'s name for it.
- **"16 layers" became a list of layers, not a count.** `mlx_lm`'s
  `--num-layers 16` meant *the last* 16; `peft` takes an explicit set of modules
  to transform. `train.py` resolves layers 12–27 and records the indices, because
  passing a count and letting a library choose which sixteen would quietly change
  what an adapter is.

Two values are now pinned here that `mlx_lm` only had as defaults, because they
define the adapter as much as the rank does and a default that moves between
releases moves a curve point with it: the target projections (`q_proj`, `v_proj`
inside each adapted layer) and whether the loss covers the completion alone
(`completion_only_loss: false`, matching the removed trainer's `mask_prompt`).

And one thing this ADR implied but could not enforce is now enforced: **the
pinned values are read back from the library and the run fails loudly on a
mismatch.** This ADR's pin was written into a manifest once while the trainer
ran at the library's default rank of 8. See ADR-0026, *Consequences*.
