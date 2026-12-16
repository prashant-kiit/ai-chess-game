# The remote model is not the laptop's model

The box serves `unsloth/Llama-3.2-3B-Instruct` — bf16 safetensors, ~6.4 GB
resident — through vLLM. The laptop serves `llama3.2:3b` through Ollama, which
is a Q4_K_M GGUF, ~2 GB. These are the same weights at different precision, run
by different engines, and they are **not interchangeable**: they produce
different tokens from the same prompt, and the remote one costs roughly four
times the memory on a box with exactly as much RAM as the laptop.

So the new entry in [`bot/gateway/config.yaml`](../../bot/gateway/config.yaml)
is named `llama3.2-3b-vllm-ec2` and not `llama3.2:3b`. The colon form is
Ollama's tag syntax; reusing it would let two different **Deciders** be mistaken
for each other in `.env`, in `docker compose logs litellm`, and in `make
vllm-check` output.
[ADR-0010](./0010-the-model-host-matches-the-dev-machine-not-the-workload.md)
already argued that a Decider hosted on the box is not the same Decider as one
hosted on the laptop "however identical its configuration" — this ADR is the
point at which the configuration stops being identical too, which makes the
claim cheaper to believe.

## Considered Options

- **The same GGUF, served by vLLM.** The literal reading of "serve the same
  model". vLLM's in-tree GGUF support has moved out to the `vllm-gguf-plugin`
  package; the current docs call GGUF "highly experimental and under-optimized",
  and nothing confirms it works on the CPU backend at all. Taking it would mean
  an experimental plugin on an unsupported path on a second-class
  architecture — three unknowns stacked, to win a byte-identity nobody is
  measuring.
- **`meta-llama/Llama-3.2-3B-Instruct`, the canonical repo.** The same
  safetensors from the first-party source. It is a gated HuggingFace repo: a
  licence acceptance and an `HF_TOKEN` on the box, on a machine that
  deliberately carries no long-lived secrets and is destroyed daily. The
  `unsloth` mirror is the identical weights, ungated, so the token buys nothing.
- **llama.cpp or Ollama on the box instead of vLLM.** Serves the exact GGUF the
  laptop does, and is genuinely faster for quantised CPU inference. Rejected
  because vLLM was asked for, and because the thing being built here is
  experience with the serving stack rather than the fastest possible remote
  Bot.

## Consequences

`--max-model-len 8192`, well below Llama 3.2's native 131072. The KV cache for
the full context does not fit in 16 GB alongside bf16 weights, and the
**Decider**'s prompt — ranking sixteen pieces and answering `{"to":"e4"}` —
needs nothing close to 8k. This flag is the one most likely to OOM the box, so
it is a stated number rather than a default.

The committed default stays local. `.env.example` keeps
`BOT_DECIDER_MODEL=llama3.2:3b`, so `make bot-login-llm` works on a fresh clone
with no AWS account, no running box and no tunnel. The remote model is the
documented target, pointed at deliberately.

> **Renamed since.** `BOT_DECIDER_MODEL` and `BOT_DECIDER_TIMEOUT_MS` are now
> read per **Part** — `CANDIDATE_BOT_DECIDER_MODEL`, `BASELINE_BOT_DECIDER_MODEL`
> and so on — per [`.scratch/bot-vs-bot/spec.md`](../../.scratch/bot-vs-bot/spec.md#config).
> The decision this ADR records is unaffected; only the key names are.

`BOT_DECIDER_TIMEOUT_MS` is **not** changed here. Its 60000 was sized against
Metal and hosted APIs; bf16 on eight Graviton cores is a third set of numbers
and nobody has measured them. The number changes once somebody has, which is
tracked as its own issue.
