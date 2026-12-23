"""One curve point: a LoRA adapter over the base model, at one data size.

    python3 -I training/lora.py --set sets/train-10k.jsonl \
        --valid sets/held-out.jsonl --out adapters/10k

Thin on purpose. The training is `mlx_lm.lora`, which is the thing on this
machine that fine-tunes a 0.6B model in a few GB; what is in here is the data
shaping and **the hyperparameters, pinned**.

**One rank, one set of target modules, every point**
([ADR-0025](../docs/adr/0025-a-fine-tuned-decider-is-measured-on-the-prompt-it-was-trained-for.md)).
Rank is a second thing a curve can be about, and a flat top under a small
adapter reads as "the data ran out" when it may be the adapter that did. So it
is a constant in here rather than a flag, and it is recorded beside every number
the point produces.

**Each point stops on its own held-out loss**, which answers "what can this much
data buy". `mlx_lm.lora` has no early stopping, so it is done by **selection**:
the adapter is checkpointed every `EVAL_EVERY` steps, the validation losses are
read out of the run's own output, and the checkpoint with the lowest one becomes
the point's adapter. Which is early stopping with the training thrown away rather
than the stopping -- the same checkpoint, reached by spending the whole budget.

`--fixed-steps` keeps the last checkpoint instead, whatever its loss. That is the
second arm: it controls for the objection that the selected points saw different
amounts of useful compute. Both arms are reported, the first as the headline.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

# --- pinned, and the same at every point of the curve ---

RANK = 16
"""LoRA rank. 16 over a 0.6B model is a few million trainable parameters -- big
enough that a format and a move distribution both fit, small enough to train in
about 3 GB. Not a flag: see the module docstring.

`mlx_lm.lora` has **no `--rank` flag** -- rank lives in `lora_parameters`, which
is reachable only through `-c <config>.yaml`, and its default is 8. So this is
written to a config file beside the adapter and passed with `-c`, and the run's
reported rank is checked against it afterwards. An earlier version set this
constant, recorded it in the manifest, and never passed it: the 1k point trained
at the default 8 under a manifest claiming 16."""

SCALE = 20.0
DROPOUT = 0.0
"""The rest of `lora_parameters`. `mlx_lm`'s own defaults, pinned here and
recorded, because they define the adapter as much as the rank does and a default
that moves between releases would move a curve point with it."""

LAYERS = 16
"""How many of the model's layers get an adapter. All of Qwen3-0.6B's 28 would be
more faithful to a full fine-tune and does not fit comfortably beside a batch;
16 is the top half, where a fine-tune of this kind does its work."""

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
selected, and a loss without a checkpoint cannot be returned to."""

VALID_EXAMPLES = 500
"""How much of the held-out set is used for the stopping signal. The rest is left
alone, because the held-out set is also a **test** set and a slice used to decide
when to stop is not held out from anything."""


def main() -> int:
    parsed = parser().parse_args()
    data = Path(parsed.out) / "data"
    data.mkdir(parents=True, exist_ok=True)

    train = rows(Path(parsed.set))
    valid = rows(Path(parsed.valid))[:VALID_EXAMPLES]
    if not train or not valid:
        print("a set is empty", file=sys.stderr)
        return 2

    # `mlx_lm.lora` reads `train.jsonl` and `valid.jsonl` from one directory, and
    # takes `prompt`/`completion` and nothing else. `sets.ts` also writes `fen`
    # and `game`, which are there so a set can be audited -- they are dropped
    # here rather than upstream, so the audit survives.
    write(data / "train.jsonl", train)
    write(data / "valid.jsonl", valid)

    # Rank has no flag, so it travels in a config file. Only `lora_parameters`
    # goes in here: `mlx_lm` fills from a config only where the command line left
    # a value unset ("Prefer parameters from command-line arguments"), so a
    # narrow file cannot quietly override a pinned flag below.
    config = Path(parsed.out) / "lora.yaml"
    config.write_text(
        "# Written by lora.py. Rank has no command-line flag in mlx_lm.\n"
        "lora_parameters:\n"
        f"  rank: {RANK}\n"
        f"  scale: {SCALE}\n"
        f"  dropout: {DROPOUT}\n",
        "utf8",
    )

    command = [
        sys.executable,
        "-m",
        "mlx_lm",
        "lora",
        "--model",
        parsed.model,
        "--train",
        "--data",
        str(data),
        "--adapter-path",
        str(Path(parsed.out) / "adapter"),
        "--num-layers",
        str(LAYERS),
        "--batch-size",
        str(BATCH),
        "--max-seq-length",
        str(MAX_SEQ),
        "--learning-rate",
        str(LEARNING_RATE),
        "--iters",
        str(parsed.steps),
        # Evaluated often, because the selected arm is the headline and a
        # stopping signal read every few hundred steps is not a stopping signal.
        "--steps-per-eval",
        str(EVAL_EVERY),
        "--val-batches",
        "20",
        # Checkpointed on the same cadence, so every measured loss has an adapter
        # behind it that can actually be selected.
        "--save-every",
        str(EVAL_EVERY),
        "-c",
        str(config),
    ]

    manifest = {
        "set": parsed.set,
        "trainExamples": len(train),
        "validExamples": len(valid),
        "model": parsed.model,
        # Everything a second run would have to match to be the same point.
        "rank": RANK,
        "scale": SCALE,
        "dropout": DROPOUT,
        "layers": LAYERS,
        "batch": BATCH,
        "maxSeq": MAX_SEQ,
        "learningRate": LEARNING_RATE,
        "steps": parsed.steps,
        "evalEvery": EVAL_EVERY,
        "arm": "fixed-steps" if parsed.fixed_steps else "selected-on-held-out-loss",
    }
    out = Path(parsed.out)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), "utf8")
    print(json.dumps(manifest, indent=2))

    if parsed.dry_run:
        print("\n" + " ".join(command))
        return 0

    # The run's output is both watched and kept: the validation losses are in it
    # and nowhere else, and a point whose selection cannot be re-derived from a
    # log is a point nobody can check.
    log = out / "train.log"
    with log.open("w", encoding="utf8") as handle:
        code = subprocess.call(command, stdout=handle, stderr=subprocess.STDOUT)
    print(log.read_text("utf8")[-2000:])
    if code != 0:
        return code

    confirm_rank(log)
    chosen = select(out, log, fixed_steps=parsed.fixed_steps)
    manifest["chosen"] = chosen
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), "utf8")
    print(json.dumps({"chosen": chosen}, indent=2))
    return 0


def confirm_rank(log: Path) -> None:
    """Check the rank the run reported against the rank that was asked for.

    `mlx_lm` prints `lora · <n> layers · rank <r>` in its banner, which is the
    only place the rank it actually used appears. Checked rather than trusted,
    because the manifest is written before the run and a silently-defaulted rank
    is exactly the failure this file already shipped once: a point that cannot be
    reproduced must not be mistakable for one that can.
    """
    found = re.search(r"rank\s+(\d+)", log.read_text("utf8"))
    if not found:
        raise SystemExit(f"no rank in {log} — cannot confirm the adapter's rank")
    if int(found.group(1)) != RANK:
        raise SystemExit(
            f"{log} reports rank {found.group(1)}, asked for {RANK} — "
            "the adapter is not the point the manifest describes"
        )


def select(out: Path, log: Path, *, fixed_steps: bool) -> dict:
    """Which checkpoint becomes this point's adapter, and why.

    The losses come out of the run's own output, which prints a line per
    evaluation. Parsed rather than recomputed: recomputing would be a second
    measurement of a different thing, and the number that chose the checkpoint
    should be the number on the record.
    """
    adapters = out / "adapter"
    losses = [
        (int(step), float(loss))
        for step, loss in re.findall(
            r"Iter (\d+): Val loss ([0-9.]+)", log.read_text("utf8")
        )
    ]
    if not losses:
        # Loud. A run that produced no validation loss produced no selection
        # either, and quietly keeping the last adapter would publish a point
        # whose arm is not the arm the manifest claims.
        raise SystemExit(f"no validation losses in {log} — cannot select a checkpoint")

    last = max(losses, key=lambda one: one[0])
    best = min(losses, key=lambda one: one[1])
    step, loss = last if fixed_steps else best

    # mlx_lm writes `<step>_adapters.safetensors` beside the final
    # `adapters.safetensors`. Copying the chosen one over the final name is what
    # makes `--adapter-path <adapter>` serve the point the manifest describes.
    checkpoint = adapters / f"{step:07d}_adapters.safetensors"
    if not checkpoint.is_file():
        candidates = sorted(one.name for one in adapters.glob("*_adapters.safetensors"))
        raise SystemExit(f"no checkpoint at step {step}; have {candidates}")
    shutil.copyfile(checkpoint, adapters / "adapters.safetensors")

    return {
        "step": step,
        "valLoss": loss,
        "lastStep": last[0],
        "lastValLoss": last[1],
        "bestStep": best[0],
        "bestValLoss": best[1],
        "evaluations": len(losses),
    }


def parser() -> argparse.ArgumentParser:
    it = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    it.add_argument("--set", required=True, help="the training set for this curve point")
    it.add_argument("--valid", required=True, help="the held-out set, for the stopping signal")
    it.add_argument("--out", required=True, help="where the adapter and its manifest go")
    it.add_argument(
        "--model",
        default="Qwen/Qwen3-0.6B-Base",
        help="the base model, as mlx-lm names it",
    )
    it.add_argument("--steps", type=int, default=2000, help="how many iterations to train")
    it.add_argument(
        "--fixed-steps",
        action="store_true",
        help="keep the last checkpoint whatever its loss, rather than the best one",
    )
    it.add_argument("--dry-run", action="store_true", help="print the command and stop")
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


if __name__ == "__main__":
    raise SystemExit(main())
