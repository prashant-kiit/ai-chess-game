"""The Kaggle launcher, at its command-line seam, without a Kaggle account.

**Nothing in here reaches the network and nothing uploads.** What is tested is
what the launcher *stages*: the two metadata files Kaggle reads, the kernel
script it generates, and the command sequence. That `kaggle` uploads correctly
is Kaggle's test suite's problem.

The sharpest check in here is the last one: **no hyperparameter may appear in the
generated kernel.** They are constants in `train.py` (ADR-0025), and a value that
can be set in two places is a value that will be.

    python3 -I training/test_kaggle_run.py
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import kaggle_run  # noqa: E402
import train  # noqa: E402

FAILURES: list[str] = []


def check(what: str, got, want) -> None:
    if got != want:
        FAILURES.append(f"{what}\n  got:  {got!r}\n  want: {want!r}")


# ---- the point's name matches publish.py's, so a run and a model line up

check("the 1k point", kaggle_run.padded("1k"), "0001k")
check("the 10k point", kaggle_run.padded("10k"), "0010k")
check("the 100k point", kaggle_run.padded("100k"), "0100k")
check("the 1M point", kaggle_run.padded("1m"), "1000k")
try:
    kaggle_run.padded("latest")
except SystemExit:
    pass
else:
    FAILURES.append("a name that is not a curve point was accepted")

# ---- the kernel metadata: the two settings that silently cost twelve hours

meta = kaggle_run.kernel_metadata("me/ai-chess-train-0010k", "me/sets", point="0010k")
check("the GPU is turned on", meta["enable_gpu"], "true")
check("and the machine shape says which", meta["machine_shape"], "NvidiaTeslaT4")
check("the internet is on, for the base model and pip", meta["enable_internet"], "true")
check("the kernel is private, as the terms require", meta["is_private"], "true")
check("it is a script, not a notebook", meta["kernel_type"], "script")
check("it runs run.py", meta["code_file"], "run.py")
check("the sets are mounted as its input", meta["dataset_sources"], ["me/sets"])
check("nothing is mounted that was not asked for", meta["kernel_sources"], [])
# Regression, 2026-12-25: a prose title put the first real run at the slug
# `ai-chess-searchless-fine-tune-0010k` while --status asked after
# `ai-chess-train-0010k`. Kaggle names the kernel after the TITLE and only
# warns about the mismatch, so the title has to be the slug.
check("the title slugifies to the id", meta["title"], "ai-chess-train-0010k")
check(
    "a resume names the prior run as a source",
    kaggle_run.kernel_metadata("me/k", "me/sets", point="0010k",
                               resume_from="me/prior")["kernel_sources"],
    ["me/prior"],
)

check(
    "the dataset is uploaded under the slug the kernel mounts",
    kaggle_run.dataset_metadata("me/sets")["id"],
    "me/sets",
)

# ---- the generated kernel

script = kaggle_run.kernel_script(
    dataset="sets", point="0010k", sets=("train-10k.jsonl", "held-out.jsonl"),
    trl=kaggle_run.TRL, steps=2000, fixed_steps=False, resume_from=None,
)
check("it pins trl rather than taking latest",
      f'"trl=={kaggle_run.TRL}"' in script, True)
# The mount path is `/kaggle/input/datasets/<owner>/<slug>`, measured from the
# manifest of the 2026-12-25 run rather than assumed.
check("it reads the sets out of the mounted dataset",
      '/kaggle/input/datasets/sets' in script, True)
check("and it looks for the trainer before trusting that path",
      'glob.glob("/kaggle/input/**/train.py", recursive=True)' in script, True)
check("it calls the trainer rather than reimplementing it", "from train import main" in script, True)
check("it writes where --fetch looks", '"/kaggle/working/0010k"' in script, True)
check("it stops early if the session came up without a GPU",
      "no GPU in this session" in script, True)
check("the first arm does not pass --fixed-steps", "--fixed-steps" in script, False)
check(
    "the second arm does",
    "--fixed-steps" in kaggle_run.kernel_script(
        dataset="sets", point="0010k", sets=("a.jsonl", "b.jsonl"), trl="1",
        steps=2000, fixed_steps=True, resume_from=None),
    True,
)

# **The one that matters.** Every pinned hyperparameter lives in train.py; a
# kernel that named one would be a second place to set it.
#
# Comments are stripped before the search, and deliberately: a value in a
# comment configures nothing, and the first version of this check failed on a
# comment citing `torchao 0.16.0`, whose digits contain both RANK and LAYERS.
# The guard is about what the kernel *sets*, so it reads the kernel's code.
code = "\n".join(
    line for line in script.splitlines() if not line.lstrip().startswith("#")
)
for name in ("RANK", "SCALE", "DROPOUT", "LAYERS", "BATCH", "MAX_SEQ", "LEARNING_RATE"):
    value = getattr(train, name)
    check(f"the kernel does not restate {name}", str(value) in code, False)
check("nor name a hyperparameter flag",
      [one for one in ("--rank", "--batch", "--learning-rate", "--max-seq")
       if one in script],
      [])

# ---- staging, end to end, writing nothing outside the temp folder

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    for name in ("train-10k.jsonl", "held-out.jsonl"):
        (room / name).write_text('{"prompt":"p","completion":"c"}\n', "utf8")
    parsed = kaggle_run.parser().parse_args([
        "--point", "10k",
        "--set", str(room / "train-10k.jsonl"),
        "--valid", str(room / "held-out.jsonl"),
        "--work", str(room / "work"),
    ])
    data, code = kaggle_run.stage(
        work=room / "work", point="0010k", dataset="me/sets", kernel="me/k",
        sets=(room / "train-10k.jsonl", room / "held-out.jsonl"), parsed=parsed,
    )
    check(
        "the trainer travels with the sets, so what ran is what is in the repo",
        (data / "train.py").read_text("utf8"),
        (Path(kaggle_run.__file__).parent / "train.py").read_text("utf8"),
    )
    check("both sets are staged", sorted(one.name for one in data.glob("*.jsonl")),
          ["held-out.jsonl", "train-10k.jsonl"])
    check("the upload folder is flat, because the CLI skips subdirectories",
          [one.name for one in data.iterdir() if one.is_dir()], [])
    check("the dataset metadata is beside its payload",
          json.loads((data / "dataset-metadata.json").read_text())["id"], "me/sets")
    check("the kernel metadata is beside its code",
          sorted(one.name for one in code.iterdir()), ["kernel-metadata.json", "run.py"])

    # A missing set is caught here, before anything is uploaded.
    try:
        kaggle_run.stage(
            work=room / "work2", point="0010k", dataset="me/sets", kernel="me/k",
            sets=(room / "nope.jsonl", room / "held-out.jsonl"), parsed=parsed,
        )
    except SystemExit:
        pass
    else:
        FAILURES.append("a missing set was staged instead of refused")

if FAILURES:
    print(f"{len(FAILURES)} failed:\n\n" + "\n\n".join(FAILURES))
    raise SystemExit(1)
print("kaggle launcher: all checks passed")
