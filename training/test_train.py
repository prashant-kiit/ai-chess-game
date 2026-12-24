"""The trainer, at its command-line seam.

**Nothing in here trains anything, and nothing in here needs a GPU** -- which is
the whole reason it can run in CI and on a laptop with no `torch` installed. What
is tested is the trainer's *external* contract: what goes in, what lands on disk,
what the process exits with. The training library beneath it is not tested, and
should not be: it will be replaced again, and these tests should survive it.

Prior art is `training/test_v6.py` and `bot/src/training/sets.test.ts`, both of
which test a boundary rather than an internal.

    python3 -I training/test_train.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import train  # noqa: E402

HERE = Path(__file__).parent
FAILURES: list[str] = []


def check(what: str, got, want) -> None:
    if got != want:
        FAILURES.append(f"{what}\n  got:  {got!r}\n  want: {want!r}")


def refuses(what: str, run) -> None:
    try:
        run()
    except SystemExit as stop:
        if stop.code in (None, 0):
            FAILURES.append(f"{what} exited 0")
    else:
        FAILURES.append(f"{what} was accepted instead of refused")


def example(n: int) -> dict:
    """One row as `sets.ts` writes it: the two keys the trainer wants, and the
    two it must drop."""
    return {
        "prompt": f"Position, in FEN: {n}\n",
        "completion": json.dumps({"move": "e2e4"}),
        "fen": f"fen-{n}",
        "game": f"game-{n}",
    }


def jsonl(path: Path, count: int) -> Path:
    path.write_text("".join(json.dumps(example(n)) + "\n" for n in range(count)), "utf8")
    return path


def cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-I", str(HERE / "train.py"), *args],
        capture_output=True, text=True,
    )


# ---- data shaping

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    sets = jsonl(room / "train.jsonl", 20)
    held = jsonl(room / "held-out.jsonl", train.VALID_EXAMPLES + 40)
    out = room / "point"
    done = cli("--set", str(sets), "--valid", str(held), "--out", str(out), "--dry-run")
    check("a dry run exits 0", done.returncode, 0)

    shaped = [json.loads(line) for line in (out / "data" / "train.jsonl").read_text().splitlines()]
    check("the auditing keys are dropped", sorted(shaped[0]), ["completion", "prompt"])
    check("the prompt is preserved verbatim", shaped[0]["prompt"], example(0)["prompt"])
    check("the completion is preserved verbatim", shaped[0]["completion"], example(0)["completion"])
    check("every training example is kept", len(shaped), 20)

    slice_ = (out / "data" / "valid.jsonl").read_text().splitlines()
    check("the held-out slice is the pinned size", len(slice_), train.VALID_EXAMPLES)

    # ---- the manifest, field by field

    record = json.loads((out / "manifest.json").read_text())
    for field, want in [
        ("rank", 16),
        ("scale", 20.0),
        ("dropout", 0.0),
        ("layers", 16),
        ("totalLayers", 28),
        ("batch", 4),
        ("maxSeq", 1024),
        ("learningRate", 1e-5),
        ("evalEvery", 50),
        ("precision", "fp16"),
        ("seed", 0),
        ("gpus", 1),
        ("fineTuneType", "lora"),
        ("trainExamples", 20),
        ("validExamples", train.VALID_EXAMPLES),
        ("arm", "selected-on-held-out-loss"),
    ]:
        check(f"the manifest records {field}", record.get(field), want)
    check(
        "the manifest records the stack that performed the run",
        sorted(set(record["stack"]) & {"torch", "transformers", "peft", "trl"}),
        ["peft", "torch", "transformers", "trl"],
    )
    check("the manifest records the layers it adapts", record["layerIndices"], list(range(12, 28)))

    # ---- determinism

    twin = room / "twin"
    cli("--set", str(sets), "--valid", str(held), "--out", str(twin), "--dry-run")
    check(
        "two runs over the same inputs produce the same manifest",
        json.loads((twin / "manifest.json").read_text()),
        record,
    )
    check(
        "and the same configuration",
        train.plan(model="m", out=twin, steps=2000)["lora"],
        train.plan(model="m", out=twin, steps=2000)["lora"],
    )

    # ---- the fixed-steps arm is a flag on the same run

    arm = room / "arm"
    cli("--set", str(sets), "--valid", str(held), "--out", str(arm), "--dry-run", "--fixed-steps")
    check(
        "--fixed-steps records the other arm",
        json.loads((arm / "manifest.json").read_text())["arm"],
        "fixed-steps",
    )

# ---- an empty set is refused

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    empty = jsonl(room / "empty.jsonl", 0)
    full = jsonl(room / "full.jsonl", 10)
    done = cli("--set", str(empty), "--valid", str(full), "--out", str(room / "x"), "--dry-run")
    check("an empty training set exits non-zero", done.returncode != 0, True)
    done = cli("--set", str(full), "--valid", str(empty), "--out", str(room / "y"), "--dry-run")
    check("an empty held-out set exits non-zero", done.returncode != 0, True)

# ---- the configuration: every pinned value reaches it

settings = train.plan(model="Qwen/Qwen3-0.6B-Base", out=Path("/tmp/point"), steps=2000)

# Rank, explicitly, as a regression test: the trainer this one replaces recorded
# 16 and trained at 8, because the value never reached the library.
check("the pinned rank reaches the configuration", settings["lora"]["r"], 16)
check("the pinned scale reaches it", settings["lora"]["lora_alpha"], 20.0)
check("the pinned dropout reaches it", settings["lora"]["lora_dropout"], 0.0)
check("the pinned batch reaches it", settings["sft"]["per_device_train_batch_size"], 4)
check("the pinned sequence length reaches it", settings["sft"]["max_length"], 1024)
check("the pinned learning rate reaches it", settings["sft"]["learning_rate"], 1e-5)
check("the pinned seed reaches it", settings["sft"]["seed"], 0)
check("fp16 is on", settings["sft"]["fp16"], True)
check("bf16 is off, because a T4 has no native bf16", settings["sft"]["bf16"], False)
check("the step budget reaches it", settings["sft"]["max_steps"], 2000)
check(
    "evaluation and checkpointing are on the same cadence",
    (settings["sft"]["eval_steps"], settings["sft"]["save_steps"]),
    (50, 50),
)
check("no checkpoint is thrown away", settings["sft"]["save_total_limit"], None)

# ---- layer targeting: the top 16 of 28, not an arbitrary 16

check("the adapter attaches to the top 16 layers", train.layer_indices(), list(range(12, 28)))
targets = settings["lora"]["target_modules"]
check("one entry per layer per projection", len(targets), 32)
check("the first is the 13th layer, not the first", targets[0], "model.layers.12.self_attn.q_proj")
check("the last is the 28th", targets[-1], "model.layers.27.self_attn.v_proj")
check(
    "no layer below the top 16 is named",
    [one for one in targets if int(one.split(".")[2]) < 12],
    [],
)

# ---- precision, mapped once and read back the same way

check("fp16 sets one flag and clears the other", train.precision_flags("fp16"),
      {"fp16": True, "bf16": False})
check("bf16 is the other way round", train.precision_flags("bf16"),
      {"fp16": False, "bf16": True})
check("fp32 clears both", train.precision_flags("fp32"), {"fp16": False, "bf16": False})
refuses("a precision this trainer does not know", lambda: train.precision_flags("int8"))


# ---- the readback guard

applied = {
    "rank": 16, "scale": 20.0, "dropout": 0.0, "batch": 4, "maxSeq": 1024,
    "learningRate": 1e-5, "precision": "fp16", "seed": 0, "gpus": 1,
    "targetModules": sorted(targets),
}
train.confirm_applied(applied, settings)  # the happy path raises nothing

refuses(
    "a readback reporting the library's default rank",
    lambda: train.confirm_applied({**applied, "rank": 8}, settings),
)
refuses(
    "a readback reporting bf16 on a machine pinned to fp16",
    lambda: train.confirm_applied({**applied, "precision": "bf16"}, settings),
)
refuses(
    "a readback reporting two GPUs, which would double the batch",
    lambda: train.confirm_applied({**applied, "gpus": 2}, settings),
)
# A CPU box and a Mac have no CUDA device to count, and both train on exactly
# one device. The guard counts devices trained on, not cards present.
train.confirm_applied({**applied, "gpus": 1}, settings)
refuses(
    "a readback with a rank missing altogether",
    lambda: train.confirm_applied({key: value for key, value in applied.items() if key != "rank"},
                                  settings),
)


def checkpoint(room: Path, step: int, *, rank: int = 16, weights: bool = True,
               losses: list[tuple[int, float]] | None = None) -> Path:
    """A checkpoint directory shaped the way `transformers` writes one."""
    where = room / "checkpoints" / f"checkpoint-{step}"
    where.mkdir(parents=True)
    (where / "adapter_config.json").write_text(
        json.dumps({"r": rank, "target_modules": train.target_modules()}), "utf8"
    )
    if weights:
        (where / "adapter_model.safetensors").write_bytes(b"not really safetensors")
    history = [{"step": at, "eval_loss": loss} for at, loss in (losses or [])]
    (where / "trainer_state.json").write_text(json.dumps({"log_history": history}), "utf8")
    return where


# ---- the same guard again, from what the library wrote to disk

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    checkpoint(room, 50)
    train.confirm_adapter(room / "checkpoints")
    refuses("an adapter_config.json with no rank in it at all",
            lambda: train.confirm_adapter(room / "nothing"))

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    checkpoint(room, 50, rank=8)
    refuses("a saved adapter at the library's default rank",
            lambda: train.confirm_adapter(room / "checkpoints"))

# ---- the mask is narrowed, not defaulted

import os  # noqa: E402

for before, after in [(None, "0"), ("0,1", "0"), ("1", "1"), ("", "0")]:
    kept = os.environ.pop("CUDA_VISIBLE_DEVICES", None)
    if before is not None:
        os.environ["CUDA_VISIBLE_DEVICES"] = before
    train.pin_one_gpu()
    check(
        f"CUDA_VISIBLE_DEVICES={before!r} is narrowed to one card",
        os.environ["CUDA_VISIBLE_DEVICES"],
        after,
    )
    os.environ.pop("CUDA_VISIBLE_DEVICES", None)
    if kept is not None:
        os.environ["CUDA_VISIBLE_DEVICES"] = kept


# ---- selection, against a fixture log

FIXTURE = [(50, 0.9), (100, 0.6), (150, 0.7), (200, 0.75)]

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    for step, _ in FIXTURE:
        checkpoint(room, step, losses=FIXTURE)
    chosen = train.select(room, fixed_steps=False)
    check("the selected arm takes the lowest held-out loss", chosen["step"], 100)
    check("and records the loss that chose it", chosen["valLoss"], 0.6)
    check("and how many evaluations it chose from", chosen["evaluations"], 4)
    check("and reports the other arm beside it", chosen["lastStep"], 200)
    check(
        "the chosen checkpoint is copied to one stable place",
        (room / "adapter" / "adapter_model.safetensors").is_file(),
        True,
    )

    fixed = train.select(room, fixed_steps=True)
    check("the fixed-steps arm takes the last checkpoint", fixed["step"], 200)
    check("whatever its loss", fixed["valLoss"], 0.75)
    check("and names the same best step, for the record", fixed["bestStep"], 100)

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    checkpoint(room, 50, losses=[])
    refuses("a run that measured no held-out loss",
            lambda: train.select(room, fixed_steps=False))

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    checkpoint(room, 50, losses=FIXTURE)
    checkpoint(room, 100, weights=False, losses=FIXTURE)
    refuses("a selection whose checkpoint file is missing",
            lambda: train.select(room, fixed_steps=False))

# ---- a pinned setting the installed library does not have

import dataclasses  # noqa: E402


@dataclasses.dataclass
class Older:
    max_seq_length: int = 0


refuses(
    "a library with no max_length, which would default the sequence length",
    lambda: train.check_keys(Older, settings["sft"]),
)
train.check_keys(Older, {"max_seq_length": 1024})  # the happy path raises nothing

if FAILURES:
    print(f"{len(FAILURES)} failed:\n\n" + "\n\n".join(FAILURES))
    raise SystemExit(1)
print("trainer: all checks passed")
