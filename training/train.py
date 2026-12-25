"""One curve point: a LoRA adapter over the base model, at one data size.

    python3 -I training/train.py --set sets/train-10k.jsonl \
        --valid sets/held-out.jsonl --out training/adapters/0010k

Thin on purpose. The training is PyTorch + `peft` + `trl`; what is in here is
the data shaping, **the hyperparameters, pinned**, and a readback that proves
they arrived.

**Nothing in here is Apple-only**, and that is the point of the file
([ADR-0026](../docs/adr/0026-the-training-stack-is-os-neutral.md)). The same
script runs on Kaggle's free T4, on a rented NVIDIA box, on a Linux desktop and
on a Mac, because a curve whose points can only be produced on one brand of
laptop is a curve almost nobody can reproduce.

**One rank, one set of target modules, every point**
([ADR-0025](../docs/adr/0025-a-fine-tuned-decider-is-measured-on-the-prompt-it-was-trained-for.md)).
Rank is a second thing a curve can be about, and a flat top under a small
adapter reads as "the data ran out" when it may be the adapter that did. So it
is a constant in here rather than a flag, and it is recorded beside every number
the point produces.

**Each point stops on its own held-out loss**, which answers "what can this much
data buy". It is done by **selection**: the adapter is checkpointed every
`EVAL_EVERY` steps, the validation losses are read out of the run's own
`trainer_state.json`, and the checkpoint with the lowest one becomes the point's
adapter. Which is early stopping with the training thrown away rather than the
stopping -- the same checkpoint, reached by spending the whole budget.

`--fixed-steps` keeps the last checkpoint instead, whatever its loss. That is the
second arm: it controls for the objection that the selected points saw different
amounts of useful compute. Both arms come out of **one run** -- run it again with
`--fixed-steps --select-only` and it re-selects from the checkpoints already on
disk, touching no GPU, so the second arm costs a selection pass rather than a
second point's worth of GPU hours.

**Runs in a notebook as well as a shell.** Kaggle's execution model is a
notebook, so `main()` takes an argument list:

    from train import main
    main(["--set", "train-10k.jsonl", "--valid", "held-out.jsonl",
          "--out", "/kaggle/working/0010k"])

**Resumable**, because a free platform caps a session. `--resume` picks up from
the newest checkpoint under `<out>/checkpoints`, so hitting a 12-hour cap costs
one interval rather than the run.
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import os
import platform
import shutil
import sys
from pathlib import Path

# --- pinned, and the same at every point of the curve ---

RANK = 16
"""LoRA rank. 16 over a 0.6B model is a few million trainable parameters -- big
enough that a format and a move distribution both fit, small enough to train in
a few GB. Not a flag: see the module docstring.

**Read back after the model is wrapped, never assumed.** The trainer this one
replaces set this constant, recorded it in the manifest, and never passed it:
the 1k point trained at the library's default of 8 under a manifest claiming 16,
and that adapter has been deleted rather than kept. `confirm_applied` and
`confirm_adapter` exist so the same bug cannot ship twice."""

SCALE = 20.0
"""`lora_alpha`. `mlx_lm`'s `scale`, under `peft`'s name for it. Carried across
unchanged so that the port is a change of library and not a change of adapter."""

DROPOUT = 0.0

LAYERS = 16
TOTAL_LAYERS = 28
"""**The top 16 of Qwen3-0.6B's 28, not a count of any 16.** `mlx_lm` said this
with `--num-layers 16`, which meant the last 16; `peft` says it with an explicit
list of modules to transform. Translating it as "16 layers" and letting the
library choose which would silently change what an adapter is, so the indices are
resolved here and asserted in the manifest."""

TARGET_PROJECTIONS = ("q_proj", "v_proj")
"""Which projections inside each of those layers carry an adapter. `mlx_lm`'s
default pair for a Qwen model, pinned here under the same reasoning as the rank:
the target module set defines the adapter as much as the rank does."""

BATCH = 4
MAX_SEQ = 1024
"""A rendered question is ~549 tokens and the completion ~8, so 1024 clears every
example with room for a long legal-move list. Measured rather than guessed, over
`train-1k` with the Qwen tokenizer: 557 tokens an example, longest 792.
`question()` grows with the number of legal Moves."""

LEARNING_RATE = 1e-5
EVAL_EVERY = 50
"""How often the held-out loss is measured and the adapter checkpointed. The two
are the same number on purpose: a checkpoint without a loss beside it cannot be
selected, and a loss without a checkpoint cannot be returned to. It is also what
makes a capped session survivable -- the cadence is set by selection and reused
as the resume point."""

VALID_EXAMPLES = 500
"""How much of the held-out set is used for the stopping signal. The rest is left
alone, because the held-out set is also a **test** set and a slice used to decide
when to stop is not held out from anything."""

PRECISION = "fp16"
"""**Every point, at every arm, in fp16 -- and recorded.** Kaggle's T4 is
`sm_75`, which has no native bf16; note that `torch.cuda.is_bf16_supported()`
returns `True` there because it counts emulation, so compute capability is the
signal and that function is not. The decision is not "fp16 is better" but
"precision is constant", so that a difference between two points is data and
never numerics."""

SEED = 0
"""`mlx_lm`'s default, kept, so the port does not move the shuffle."""

GPUS = 1
"""**One device a point, even on Kaggle's two-GPU machine.** `accelerate` would
happily shard across both, which multiplies the effective batch size -- and batch
is pinned. The second T4 is left idle on purpose, by masking it before `torch` is
imported (`pin_one_gpu`).

It counts *devices trained on*, not cards present, so a CPU box and a Mac both
report 1 and satisfy it. A machine where two cards are still visible by the time
`torch` is imported reports 2 and fails, which is the case worth catching."""

COMPLETION_ONLY_LOSS = False
"""Whether the loss is taken over the completion alone or the whole sequence.
`False` matches `mlx_lm`'s `mask_prompt: false`, which is what the removed
trainer did. Training on the eight-token completion alone is arguably the better
idea; it is also a different point, and this spec moves a toolchain and changes
nothing about what is claimed. Pinned and recorded so the next person can change
it deliberately."""

GRADIENT_CHECKPOINTING = True
"""Recompute activations in the backward pass rather than keeping them.

**Not a hyperparameter**, and the distinction matters: it changes what the run
*costs*, never what it produces. The gradients, the weights and the selected
checkpoint are the same with it on or off, so it is not a second thing the curve
could be about -- unlike rank, which is (ADR-0025).

On, because a T4 will not otherwise hold `trl`'s loss: `compute_loss` builds a
`batch x sequence x vocab` logits tensor and Qwen3's vocabulary is ~152k, so a
full-length batch of 4 is gigabytes before `.contiguous()` copies it. Measured:
the 2026-12-25 run died of it at step 52 of 2000. Expect roughly a third longer
for the same result."""

ALLOCATOR = "expandable_segments:True"
"""How `torch` arranges GPU memory, via `PYTORCH_CUDA_ALLOC_CONF`.

Also not a hyperparameter. The 2026-12-25 run failed a 3.45 GiB allocation while
5.30 GiB of the same card sat reserved-but-unallocated -- fragmentation, not
capacity. An expandable arena gives that back. **Read when the allocator first
runs, so it has to be set before anything touches CUDA**, which is why the Kaggle
launcher sets it too, above its own preflight."""


def main(argv: list[str] | None = None) -> int:
    parsed = parser().parse_args(argv)
    out = Path(parsed.out)
    data = out / "data"
    data.mkdir(parents=True, exist_ok=True)

    train = rows(Path(parsed.set))
    valid = rows(Path(parsed.valid))[:VALID_EXAMPLES]
    if not train or not valid:
        print("a set is empty", file=sys.stderr)
        return 2

    # The sets from issue 06 are consumed as they are: one JSON object a line
    # with `prompt` and `completion`, plus `fen` and `game`, which are there so a
    # set can be audited. The two auditing keys are dropped here rather than
    # upstream, so the audit survives -- and the shaped copy is written beside
    # the adapter, because what the trainer was actually fed is provenance.
    write(data / "train.jsonl", train)
    write(data / "valid.jsonl", valid)

    settings = plan(model=parsed.model, out=out, steps=parsed.steps)
    record = manifest(
        parsed, settings, train=train, valid=valid, sets=(parsed.set, parsed.valid)
    )
    (out / "manifest.json").write_text(json.dumps(record, indent=2), "utf8")
    print(json.dumps(record, indent=2))

    if parsed.dry_run:
        print("\n" + json.dumps(settings, indent=2))
        return 0

    if parsed.select_only:
        # The second arm, off the first arm's checkpoints. No GPU is touched and
        # nothing is trained, which is the whole of why both arms cost one run.
        applied = json.loads((out / "readback.json").read_text("utf8"))
    else:
        pin_one_gpu()
        applied = run_training(settings, data, resume=parsed.resume)
        (out / "readback.json").write_text(json.dumps(applied, indent=2), "utf8")
    confirm_applied(applied, settings)

    # Both guards run before anything is selected. A point whose rank is not the
    # pinned rank is not the point the manifest describes, and the useful
    # failure is a non-zero exit with the two numbers in it -- not an adapter
    # directory that looks exactly like a good one.
    confirm_adapter(out / "checkpoints")

    record["applied"] = applied
    record["chosen"] = select(out, fixed_steps=parsed.fixed_steps)
    (out / "manifest.json").write_text(json.dumps(record, indent=2), "utf8")
    print(json.dumps({"chosen": record["chosen"]}, indent=2))
    return 0


# --- the configuration, assembled without importing anything heavy ---


def layer_indices() -> list[int]:
    """Which of the model's layers get an adapter: the top `LAYERS` of
    `TOTAL_LAYERS`, as indices and not as a count."""
    return list(range(TOTAL_LAYERS - LAYERS, TOTAL_LAYERS))


def target_modules() -> list[str]:
    """The adapter's target set, named module by module.

    Full paths rather than bare `q_proj`/`v_proj`, because a bare name matches
    every layer in the model and the whole of `LAYERS` is that it matches
    sixteen of twenty-eight.
    """
    return [
        f"model.layers.{index}.self_attn.{projection}"
        for index in layer_indices()
        for projection in TARGET_PROJECTIONS
    ]


def plan(*, model: str, out: Path, steps: int) -> dict:
    """Everything the training libraries are told, as plain data.

    A dict and not a `LoraConfig`, so that the pinned values can be asserted
    without `peft` installed and without a GPU anywhere near the test. The
    library objects are built from this, once, in `train_it` -- which is also
    where a pinned key that the installed version does not have becomes a loud
    failure rather than a silent default.
    """
    checkpoints = out / "checkpoints"
    return {
        "model": model,
        "lora": {
            "r": RANK,
            "lora_alpha": SCALE,
            "lora_dropout": DROPOUT,
            "bias": "none",
            "task_type": "CAUSAL_LM",
            "target_modules": target_modules(),
        },
        "sft": {
            "output_dir": str(checkpoints),
            "per_device_train_batch_size": BATCH,
            "per_device_eval_batch_size": BATCH,
            "gradient_accumulation_steps": 1,
            "max_length": MAX_SEQ,
            "learning_rate": LEARNING_RATE,
            "max_steps": steps,
            "eval_strategy": "steps",
            "eval_steps": EVAL_EVERY,
            "save_strategy": "steps",
            "save_steps": EVAL_EVERY,
            "save_total_limit": None,
            "logging_steps": 10,
            **precision_flags(PRECISION),
            "seed": SEED,
            "data_seed": SEED,
            "completion_only_loss": COMPLETION_ONLY_LOSS,
            # **Memory, not a hyperparameter.** Recomputing activations in the
            # backward pass instead of holding them gives identical gradients
            # and identical weights -- it buys room with time, nothing else, so
            # it is not a second thing the curve could be about (ADR-0025).
            # Needed because `trl`'s loss materialises a batch x 1024 x 152k
            # logits tensor and a T4's 16 GB will not hold it beside the
            # activations: measured, 2026-12-25, OOM at step 52 of 2000.
            "gradient_checkpointing": GRADIENT_CHECKPOINTING,
            "gradient_checkpointing_kwargs": {"use_reentrant": False},
            "report_to": [],
        },
    }


def precision_flags(precision: str) -> dict:
    """`PRECISION` as the flags the trainer takes, and the only place the mapping
    is written. `precision_of` reads it back the other way."""
    if precision not in ("fp16", "bf16", "fp32"):
        raise SystemExit(f"{precision!r} is not a precision this trainer knows")
    return {"fp16": precision == "fp16", "bf16": precision == "bf16"}


def precision_of(args) -> str:
    """What the trainer actually set, as `PRECISION` spells it."""
    return "fp16" if args.fp16 else "bf16" if args.bf16 else "fp32"


def manifest(parsed, settings: dict, *, train: list, valid: list, sets) -> dict:
    """Everything a second person would have to match to produce this point.

    Including the stack: a port is only reproducible if the libraries that
    performed it are named, so `torch`, `transformers`, `peft` and `trl` go in
    beside the hyperparameters, as does the precision and the device.
    """
    return {
        "set": sets[0],
        "validSet": sets[1],
        "setSha256": digest(Path(sets[0])),
        "validSetSha256": digest(Path(sets[1])),
        "trainExamples": len(train),
        "validExamples": len(valid),
        "model": settings["model"],
        "fineTuneType": "lora",
        # Everything a second run would have to match to be the same point.
        "rank": RANK,
        "scale": SCALE,
        "dropout": DROPOUT,
        "layers": LAYERS,
        "totalLayers": TOTAL_LAYERS,
        "layerIndices": layer_indices(),
        "targetModules": target_modules(),
        "batch": BATCH,
        "maxSeq": MAX_SEQ,
        "learningRate": LEARNING_RATE,
        "steps": parsed.steps,
        "evalEvery": EVAL_EVERY,
        "completionOnlyLoss": COMPLETION_ONLY_LOSS,
        "precision": PRECISION,
        "seed": SEED,
        "gpus": GPUS,
        "arm": "fixed-steps" if parsed.fixed_steps else "selected-on-held-out-loss",
        "stack": versions(),
    }


def versions() -> dict:
    """The libraries that performed the run, by version, plus the machine.

    Tolerant of absence: this is called to write a manifest on a laptop with no
    `torch`, which is where every test of the manifest runs. An absent library is
    recorded as `null` rather than crashing the record of a dry run.
    """
    found = {"python": platform.python_version(), "platform": platform.platform()}
    for name in ("torch", "transformers", "peft", "trl", "accelerate", "datasets"):
        try:
            found[name] = __import__(name).__version__
        except Exception:
            found[name] = None
    return found


# --- the guards ---


def confirm_applied(applied: dict, settings: dict) -> None:
    """Check what the libraries actually used against what was pinned.

    Not defensive style. The removed trainer wrote `"rank": 16` into a manifest
    while training at 8, and only a readback would have caught it: a point that
    cannot be reproduced must not be mistakable for one that can.
    """
    want = {
        "rank": RANK,
        "scale": SCALE,
        "dropout": DROPOUT,
        "batch": BATCH,
        "maxSeq": MAX_SEQ,
        "learningRate": LEARNING_RATE,
        "precision": PRECISION,
        "seed": SEED,
        "gpus": GPUS,
        "targetModules": sorted(settings["lora"]["target_modules"]),
    }
    wrong = {
        key: (value, applied.get(key))
        for key, value in want.items()
        if applied.get(key) != value
    }
    if wrong:
        lines = "\n".join(
            f"  {key}: asked for {asked!r}, the trainer used {used!r}"
            for key, (asked, used) in sorted(wrong.items())
        )
        raise SystemExit(
            "a pinned hyperparameter did not reach the trainer:\n"
            f"{lines}\n"
            "the adapter is not the point the manifest describes"
        )


def confirm_adapter(checkpoints: Path) -> None:
    """The same check again, from what `peft` itself wrote to disk.

    `adapter_config.json` is the library's own record of the adapter it saved,
    which is a different witness from the in-memory readback and the one a
    reviewer can look at months later. Every checkpoint is checked, because a
    resumed run can mix a checkpoint from a session that was configured
    differently in with the rest.
    """
    configs = sorted(checkpoints.glob("checkpoint-*/adapter_config.json"))
    if not configs:
        raise SystemExit(f"no adapter_config.json under {checkpoints} — nothing to confirm")
    for path in configs:
        config = json.loads(path.read_text("utf8"))
        if config.get("r") != RANK:
            raise SystemExit(
                f"{path} reports rank {config.get('r')!r}, asked for {RANK} — "
                "the adapter is not the point the manifest describes"
            )
        if sorted(config.get("target_modules") or []) != sorted(target_modules()):
            raise SystemExit(
                f"{path} adapts {len(config.get('target_modules') or [])} modules, "
                f"asked for {len(target_modules())} — the top {LAYERS} of "
                f"{TOTAL_LAYERS} layers is what a point is"
            )


# --- selection ---


def losses(checkpoints: Path) -> list[tuple[int, float]]:
    """The held-out losses, out of the run's own record of itself.

    Read from `trainer_state.json` rather than recomputed: recomputing would be a
    second measurement of a different thing, and the number that chose the
    checkpoint should be the number on the record. The newest checkpoint's state
    carries the whole history, so it is the one read.
    """
    states = sorted(
        checkpoints.glob("checkpoint-*/trainer_state.json"),
        key=lambda path: step_of(path.parent),
    )
    if not states:
        raise SystemExit(f"no trainer_state.json under {checkpoints} — nothing to select from")
    history = json.loads(states[-1].read_text("utf8")).get("log_history") or []
    return [
        (int(entry["step"]), float(entry["eval_loss"]))
        for entry in history
        if "eval_loss" in entry and "step" in entry
    ]


def step_of(checkpoint: Path) -> int:
    return int(checkpoint.name.split("-")[-1])


def select(out: Path, *, fixed_steps: bool) -> dict:
    """Which checkpoint becomes this point's adapter, and why."""
    checkpoints = out / "checkpoints"
    measured = losses(checkpoints)
    if not measured:
        # Loud. A run that produced no validation loss produced no selection
        # either, and quietly keeping the last checkpoint would publish a point
        # whose arm is not the arm the manifest claims.
        raise SystemExit(f"no validation losses under {checkpoints} — cannot select a checkpoint")

    last = max(measured, key=lambda one: one[0])
    best = min(measured, key=lambda one: one[1])
    step, loss = last if fixed_steps else best

    chosen = checkpoints / f"checkpoint-{step}"
    weights = chosen / "adapter_model.safetensors"
    if not weights.is_file():
        have = sorted(one.name for one in checkpoints.glob("checkpoint-*"))
        raise SystemExit(f"no checkpoint at step {step}; have {have}")

    # Copied to one stable place, because `publish.py` takes an adapter
    # directory and should not have to know how a step number was chosen.
    adapter = out / "adapter"
    if adapter.exists():
        shutil.rmtree(adapter)
    adapter.mkdir(parents=True)
    for name in ("adapter_model.safetensors", "adapter_config.json"):
        shutil.copyfile(chosen / name, adapter / name)

    return {
        "step": step,
        "valLoss": loss,
        "lastStep": last[0],
        "lastValLoss": last[1],
        "bestStep": best[0],
        "bestValLoss": best[1],
        "evaluations": len(measured),
        "from": str(chosen),
    }


# --- the training itself, and the only place a heavy import happens ---


def pin_one_gpu() -> None:
    """Hide every GPU but the first, before `torch` is imported.

    `CUDA_VISIBLE_DEVICES` and not a `device_map`, because by the time
    `accelerate` has seen two cards it has already decided to use both, and
    data-parallel training multiplies the effective batch size. Batch is pinned,
    so the second card is left idle (see `GPUS`).

    **Narrowed rather than defaulted.** Kaggle's image sets the variable itself,
    so `setdefault` would leave `0,1` in place and the mask would be a no-op on
    the one machine it exists for. A value that is already set is cut to its
    first entry, which keeps a deliberate `CUDA_VISIBLE_DEVICES=1` pointing at
    the card the operator chose.
    """
    visible = os.environ.get("CUDA_VISIBLE_DEVICES", "0").split(",")
    os.environ["CUDA_VISIBLE_DEVICES"] = (visible[0].strip() or "0")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    # Fragmentation, not capacity, took the 2026-12-25 run down: 5.30 GiB of a
    # 14.56 GiB card was reserved-but-unallocated when a 3.45 GiB allocation
    # failed. An expandable arena hands that back instead of stranding it.
    # Set here too, for a machine whose launcher does not set it.
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", ALLOCATOR)


def run_training(settings: dict, data: Path, *, resume: bool) -> dict:
    """Train, and report back what the libraries actually used.

    The one function in this file that needs a GPU, and the one nothing tests:
    that `peft` trains correctly is `peft`'s test suite's problem. What is tested
    is everything either side of it -- the configuration going in, and the
    readback coming out.
    """
    import torch
    from datasets import load_dataset
    from peft import LoraConfig
    from transformers import AutoModelForCausalLM, AutoTokenizer
    from trl import SFTConfig, SFTTrainer

    check_keys(SFTConfig, settings["sft"])

    tokenizer = AutoTokenizer.from_pretrained(settings["model"])
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = AutoModelForCausalLM.from_pretrained(settings["model"], dtype=torch.float32)

    sets = load_dataset(
        "json",
        data_files={"train": str(data / "train.jsonl"), "valid": str(data / "valid.jsonl")},
    )
    trainer = SFTTrainer(
        model=model,
        args=SFTConfig(**settings["sft"]),
        train_dataset=sets["train"],
        eval_dataset=sets["valid"],
        peft_config=LoraConfig(**settings["lora"]),
        processing_class=tokenizer,
    )
    trainer.train(resume_from_checkpoint=resume or None)

    adapter = trainer.model.peft_config["default"]
    args = trainer.args
    return {
        "rank": adapter.r,
        "scale": float(adapter.lora_alpha),
        "dropout": float(adapter.lora_dropout),
        "targetModules": sorted(adapter.target_modules),
        "batch": args.per_device_train_batch_size * args.gradient_accumulation_steps,
        "maxSeq": args.max_length,
        "learningRate": args.learning_rate,
        "precision": precision_of(args),
        "seed": args.seed,
        "gpus": max(1, torch.cuda.device_count()),
        "device": str(args.device),
        "completionOnlyLoss": bool(getattr(args, "completion_only_loss", False)),
    }


def check_keys(config_class, settings: dict) -> None:
    """Refuse to start if a pinned setting is not a setting this library has.

    A library that does not know `max_length` would otherwise take the rest of
    the configuration, default the sequence length, and produce a point whose
    manifest names a number nothing read. `trl` renamed exactly that field once.
    """
    known = {field.name for field in dataclasses.fields(config_class)}
    unknown = sorted(key for key in settings if key not in known)
    if unknown:
        raise SystemExit(
            f"{config_class.__name__} has no setting {unknown} — "
            "a pinned hyperparameter would be silently defaulted; pin the library version"
        )


# --- plumbing ---


def parser() -> argparse.ArgumentParser:
    it = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    it.add_argument("--set", required=True, help="the training set for this curve point")
    it.add_argument("--valid", required=True, help="the held-out set, for the stopping signal")
    it.add_argument("--out", required=True, help="where the adapter and its manifest go")
    it.add_argument(
        "--model",
        default="Qwen/Qwen3-0.6B-Base",
        help="the base model, as Hugging Face names it",
    )
    it.add_argument("--steps", type=int, default=2000, help="how many gradient steps to train")
    it.add_argument(
        "--fixed-steps",
        action="store_true",
        help="keep the last checkpoint whatever its loss, rather than the best one",
    )
    it.add_argument(
        "--resume",
        action="store_true",
        help="carry on from the newest checkpoint under <out>/checkpoints",
    )
    it.add_argument(
        "--select-only",
        action="store_true",
        help="re-select from an existing run's checkpoints without training again",
    )
    it.add_argument("--dry-run", action="store_true", help="print the configuration and stop")
    return it


def rows(path: Path) -> list[dict]:
    out = []
    for line in path.read_text("utf8").splitlines():
        if not line.strip():
            continue
        one = json.loads(line)
        out.append({"prompt": one["prompt"], "completion": one["completion"]})
    return out


def write(path: Path, examples: list[dict]) -> None:
    with path.open("w", encoding="utf8") as handle:
        for one in examples:
            handle.write(json.dumps(one, separators=(",", ":")) + "\n")


def digest(path: Path) -> str:
    """A set's sha256, so "the same set" is a checkable claim and not a filename."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


if __name__ == "__main__":
    raise SystemExit(main())
