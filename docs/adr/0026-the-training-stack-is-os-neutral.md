# The training stack is OS-neutral, and the curve is trained where the hardware is free

`training/lora.py` shelled out to `mlx_lm.lora` and served through
`mlx_lm.server`. Both are Apple-silicon-only, so **every point of the curve
could only be produced, and only be served, on one brand of laptop** — and
issue 08's own standard is that "a point that cannot be reproduced cannot be
mistaken for one that can". A toolchain that runs on one machine in the world
fails that standard before a single number is measured.

Two things forced the move and one thing shaped it.

- **The machine is not available.** A measured run pins the development laptop
  for ~9–10 hours across four points. The laptop is personal. Capability was
  never the objection — see *Consequences* — so the objection is not answered by
  a memory measurement.
- **It has to be free.** Renting a box for ~$3 was declined, so the hardware is
  somebody else's free tier, and every free GPU is NVIDIA.
- **Whether `mlx_lm.lora` runs on MLX's Linux CUDA backend is unverified.** MLX
  does ship one, and Kaggle's `sm_75` and glibc 2.39 would both have satisfied
  it, but `mlx-lm` describes itself as Apple-silicon-only and no source confirms
  the trainer runs there. Dropping MLX removes the question instead of answering
  it.

So:

```
PyTorch + peft + trl   →   merge   →   GGUF   →   Ollama   →   Gateway   →   Decider
   (Kaggle, free)                   (llama.cpp)   (local)      (unchanged)
```

**`training/train.py`** is an ordinary Python script. It runs on Kaggle's free
2× Tesla T4, on a rented box, on a Linux desktop and on a Mac, from a shell or
from a notebook cell, because `main()` takes an argument list. It keeps the
removed trainer's command-line contract — `--set --valid --out [--model]
[--steps] [--fixed-steps] [--dry-run]`, plus `--resume` — so the runbook and the
habits survive the port. **Where a point was trained is a logistical detail and
not a property of the result**, which is the whole of this decision.

**`training/publish.py`** merges the adapter into the base weights, converts the
merged model to an unquantized GGUF, and registers it with Ollama from a
generated, committed `Modelfile`. It is a **separate command** from the trainer:
training happens on the remote machine and serving on the laptop, one command
could not span both, and on the training machine the serving half would be dead
code. What travels between them is an adapter directory of a few MB.

**One engine for every point, the origin included.** This is
[ADR-0012](./0012-the-remote-model-is-not-the-laptops-model.md) restated — the
same weights under a different engine are a different **Decider** — and it is
why issue 04's origin, measured through `mlx_lm.server`, must be measured again
before any GPU time is spent. Ollama is that engine now, which is the serving
stack issue 03 first reached for and then argued itself out of; the argument was
right and its conclusion was `mlx_lm.server` only because the checkpoints were
MLX adapters. They are no longer.

**The laptop still runs inference and conversion**, which are minutes.

## Considered Options

- **Train on the laptop anyway.** It fits — measured, with no swapping. Rejected
  because the objection was never memory, and because it leaves the
  reproducibility problem exactly where it was.
- **Rent a GPU for ~$3.** Declined.
- **Google Colab's free tier.** **Forbidden, and recorded here so nobody tries
  it and is quietly terminated:** Colab's FAQ names **"chess training"** among
  the activities disallowed on free runtimes without a positive compute-unit
  balance.
- **Modal**, which is confirmed free at $30/month of compute against a ~10
  GPU-hour job. Rejected because it is serverless: the trainer would become a
  vendor-shaped remote function, trading hardware lock-in for platform lock-in,
  in a decision whose purpose is neither.
- **Keep an MLX path beside the new one, to fall back on.** Rejected. Two trainers
  are two ways to produce a point and an unanswerable question about which
  produced which.
- **Multi-GPU training on Kaggle's two cards.** Rejected deliberately: data
  parallelism multiplies the effective batch size, and batch is pinned
  (ADR-0025). `train.py` narrows `CUDA_VISIBLE_DEVICES` to one card before
  `torch` is imported — narrowed rather than defaulted, because Kaggle's image
  sets that variable itself and a `setdefault` would be a no-op on the one
  machine it exists for — and the second T4 sits idle. The readback counts
  *devices trained on* and not cards present, so a CPU box and a Mac report one
  and satisfy the same guard.
- **Quantize the GGUF.** Rejected. At 0.6B the saving is irrelevant and a
  quantization step is one more way for two points to differ.

## Consequences

**Precision is fp16 at every point, and is recorded.** Kaggle's T4 is `sm_75`
and has no native bf16. The decision is not "fp16 is better" but "precision is
constant", so that a difference between two points is data and never numerics.
Note the trap: `torch.cuda.is_bf16_supported()` returns `True` on a T4 because
it counts emulation. Compute capability is the reliable signal and that function
is not — `.scratch/searchless-fine-tune/kaggle-preflight.md` keeps its `bf16`
line, marked as misleading rather than removed, because the trap is worth
documenting.

**"16 layers" is resolved to indices, not passed as a count.** `mlx_lm` said it
with `--num-layers 16`, meaning the last 16 of Qwen3-0.6B's 28; `peft` says it
with an explicit list of modules. Passing a count and letting the library choose
which sixteen would silently change what an adapter is, so `train.py` names
layers 12–27 and asserts them in the manifest.

**Every pinned value is read back from the library and the manifest names the
stack.** The removed trainer wrote `"rank": 16` into a manifest while training
at the library's default of 8; only a readback catches that. `train.py` compares
what the libraries actually used against what was pinned and exits non-zero on a
mismatch, checks `peft`'s own `adapter_config.json` on disk as a second witness,
and records `torch`, `transformers`, `peft` and `trl` versions, the precision,
the seed, the device and the GPU count beside every adapter. **The rank-8
adapter at `training/adapters/1k/` is deleted**, not retrained in place.

**Every sampling setting lives in the repo.** Ollama otherwise applies the
settings inside the model blob — the pulled Qwen3 base carries
`temperature 0.6`, `top_p 0.95` and a full chat template. `publish.py` generates
a committed `Modelfile` with a passthrough `TEMPLATE """{{ .Prompt }}"""` and
`temperature 0`, and copies the resolved settings into the point's own
`manifest.json`, so the record is complete without reference to Ollama's
storage. `temperature 0` because ADR-0023 measures one **Reply** per
**Position**, uncorrected and unmasked: a sampled Reply would make the
**Illegal** rate partly a measurement of chance and would widen the intervals
ADR-0024's "not separated" rule depends on.

**The prompt must reach the model byte-identical.** The gateway entry uses
LiteLLM's `ollama/` route and not `ollama_chat/`, and the model name carries no
`instruct` in it, so no chat prompt template is assembled around
`question()`'s text. The passthrough `TEMPLATE` is the second half of the same
guarantee. Inserting one is precisely how issue 04's origin came to echo the
prompt back.

**Checkpoint names sort in curve order**: `qwen3-0.6b-lora-0001k`, `-0010k`,
`-0100k`, with the origin at `qwen3-0.6b-base` sorting before all of them. The
obvious `-1k`/`-10k`/`-100k` sorts `100k` first, which would put the last point
of the curve at the top of every provenance table it appears in.

**Nothing in `bot/src` changes**, and no test in it is added or modified. A
checkpoint is a `model_name` and an address in `bot/gateway/config.yaml`; the
**Assessment** harness, the **Suite**, the **Judge** and the `llm` **Decider**
are untouched, so numbers from before and after the port differ only by what was
intended. That is ADR-0012 being paid off rather than argued about.

**The free platform's constraints are part of the design, not footnotes.**
Kaggle's Terms of Use and Acceptable Use Policy were read on 2026-12-23: they ban
cryptomining, server farming and "activity unrelated to ML data science", say
nothing about chess or game-playing agents, and limit use to "internal,
personal, non-commercial use", which this is. A GPU session is capped at 12
hours, so checkpointing is frequent and `--resume` exists, and a run is started
with **Save & Run All** so it survives the browser closing. The weekly GPU quota
was never confirmed from a Kaggle page and is not in the session panel: ~30
hours is folklore, and the 100k point is the only one where it could bind.

**`trl` is the weakest link.** It is the one library Kaggle does not ship, and
`transformers` 5.x is a recent major version, so it is pinned rather than taken
latest. If pinning proves awkward, plain `peft` with a hand-written loop is what to
fall back on, and it removes the dependency for about fifty lines. `train.py`
fails loudly rather than silently defaulting when the installed `SFTConfig` has
no field a pinned setting names, which is the failure a version drift produces.
