"""Start a curve point on Kaggle's free GPU from one command, and nothing manual.

    python3 -I training/kaggle_run.py --point 10k \
        --set sets/train-10k.jsonl --valid sets/held-out.jsonl

    python3 -I training/kaggle_run.py --point 10k --status
    python3 -I training/kaggle_run.py --point 10k --fetch --out training/adapters/0010k

**The notebook is the thing being automated away.** Kaggle's own execution model
is a notebook somebody clicks *Save & Run All* in, and a run nobody can start
from a script is a run nobody can repeat -- which is the same objection
[ADR-0026](../docs/adr/0026-the-training-stack-is-os-neutral.md) raises against
an Apple-only toolchain, one layer up. So this wraps Kaggle's public API and
leaves `train.py` untouched: **the trainer stays an ordinary Python script that
knows nothing about Kaggle**, and this file is the only thing that does.

Three steps, each one a real `kaggle` command, all of them printed by
`--dry-run`:

1. **Upload** `train.py` and the two JSONL sets as a private Kaggle **dataset**
   (a new version if it already exists). The sets are a few MB; the ~4 GB Lc0
   archives never leave the laptop.
2. **Push** a generated kernel -- a few lines that pip-install `trl`, print the
   machine, and call `train.main([...])` with the pinned arguments. **A push
   runs it**, headless: that is `Save & Run All`, and it survives the browser
   closing because there is no browser.
3. **Fetch** `<out>/adapter/` and `<out>/manifest.json` back when it finishes.

What it does *not* do is decide anything the trainer decides. Every pinned
hyperparameter still lives in `train.py`; this file passes `--set`, `--valid`,
`--out`, `--steps` and the arm, and nothing else.

**Prerequisites**, checked before anything is uploaded:

    pip install kaggle
    kaggle auth login          # OAuth, no token to manage
    # or: export KAGGLE_API_TOKEN=...   (from kaggle.com/settings/api)
    # or: save it to ~/.kaggle/access_token
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from publish import POINT  # noqa: E402
from train import ALLOCATOR  # noqa: E402

ACCELERATOR = "NvidiaTeslaT4"
"""Kaggle's name for GPU T4 x2, confirmed from the `kaggle` client's own
`--accelerator` help text. **Two cards are requested and one is used**: batch is
pinned, so `train.py` masks the second before `torch` is imported (ADR-0026).
Asking for the single-T4 shape instead would be a different machine from the one
the preflight measured, for no gain."""

TIMEOUT = 12 * 60 * 60
"""The session cap, in seconds, passed explicitly rather than left to the
server's default. Reported as 12 hours and never confirmed from a Kaggle page --
so it is stated here, where a wrong number is visible, rather than assumed."""

TRL = "0.26.0"
"""**Pinned, not latest.** `trl` is the one library Kaggle's image does not ship,
and `transformers` 5.x is a recent major version: an unpinned install is how a
working notebook breaks a week later. Change it deliberately, and re-run a point
if you do."""

DATASET = "ai-chess-searchless-sets"
KERNEL = "ai-chess-train"
"""Slugs, without the owner. The kernel's is suffixed with the padded point, so
one kernel per curve point and the list sorts in curve order."""


def main(argv: list[str] | None = None) -> int:
    parsed = parser().parse_args(argv)
    if not shutil.which("kaggle"):
        print(
            "no `kaggle` on PATH — pip install kaggle, then `kaggle auth login`",
            file=sys.stderr,
        )
        return 2

    user = parsed.user or whoami()
    if not user:
        print(
            "cannot tell who you are on Kaggle — pass --user, or run `kaggle auth login`",
            file=sys.stderr,
        )
        return 2

    point = padded(parsed.point)
    dataset = f"{user}/{parsed.dataset}"
    kernel = f"{user}/{parsed.kernel}-{point}"

    if parsed.status:
        return run(["kaggle", "kernels", "status", kernel], dry_run=parsed.dry_run)
    if parsed.fetch:
        out = Path(parsed.out or f"training/adapters/{point}")
        out.mkdir(parents=True, exist_ok=True)
        return run(["kaggle", "kernels", "output", kernel, "-p", str(out)],
                   dry_run=parsed.dry_run)

    if not parsed.set or not parsed.valid:
        print("--set and --valid are required to start a run", file=sys.stderr)
        return 2

    work = Path(parsed.work)
    data, code = stage(
        work=work, point=point, dataset=dataset, kernel=kernel,
        sets=(Path(parsed.set), Path(parsed.valid)), parsed=parsed,
    )

    sequence = [
        ("upload", upload(dataset, data, point)),
        ("push", [
            "kaggle", "kernels", "push", "-p", str(code),
            "--accelerator", parsed.accelerator, "-t", str(parsed.timeout),
        ]),
    ]
    print(f"staged in {work}\n")
    print((code / "run.py").read_text("utf8"))
    for label, command in sequence:
        print(f"\n# {label}\n{' '.join(command)}")
        if label == "upload":
            print(f"\n# wait until {dataset} reports ready, then:")
    if parsed.dry_run:
        return 0

    print()
    for label, command in sequence:
        code_ = subprocess.call(command)
        if code_ != 0:
            return code_
        if label == "upload":
            # Not cosmetic: see `wait_ready`. Pushing before this returns
            # attaches the kernel to nothing.
            print(f"waiting for {dataset} to be ready on Kaggle ...")
            code_ = wait_ready(dataset)
            if code_ != 0:
                return code_
    print(
        f"\nrunning: https://www.kaggle.com/code/{kernel}\n"
        f"  watch:  python3 -I training/kaggle_run.py --point {parsed.point} --status\n"
        f"  fetch:  python3 -I training/kaggle_run.py --point {parsed.point} --fetch"
    )
    return 0


# --- what gets uploaded ---


def stage(*, work: Path, point: str, dataset: str, kernel: str,
          sets: tuple[Path, Path], parsed) -> tuple[Path, Path]:
    """Lay out the two upload folders the `kaggle` CLI expects.

    Two and not one, because a dataset and a kernel are separate things to
    Kaggle and each wants its own metadata file beside its own payload. Both are
    **flat**: `kaggle datasets create` skips subdirectories unless told
    otherwise, and a silently-missing input is the worst way to lose an hour.
    """
    if work.exists():
        shutil.rmtree(work)
    data, code = work / "data", work / "code"
    data.mkdir(parents=True)
    code.mkdir(parents=True)

    # `train.py` travels with the sets rather than inside the kernel, so the
    # trainer that ran is the trainer in the repo, byte for byte, and the dataset
    # version says which one it was.
    shutil.copyfile(Path(__file__).parent / "train.py", data / "train.py")
    for one in sets:
        if not one.is_file():
            raise SystemExit(f"no set at {one}")
        shutil.copyfile(one, data / one.name)
    (data / "dataset-metadata.json").write_text(
        json.dumps(dataset_metadata(dataset), indent=2), "utf8"
    )

    (code / "run.py").write_text(
        kernel_script(
            dataset=dataset, point=point,  # owner/slug: the mount path needs both
            sets=(sets[0].name, sets[1].name), trl=parsed.trl,
            steps=parsed.steps, fixed_steps=parsed.fixed_steps,
            resume_from=parsed.resume_from,
        ),
        "utf8",
    )
    (code / "kernel-metadata.json").write_text(
        json.dumps(
            kernel_metadata(kernel, dataset, point=point, resume_from=parsed.resume_from),
            indent=2,
        ),
        "utf8",
    )
    return data, code


def dataset_metadata(dataset: str) -> dict:
    """The dataset's own metadata.

    **The title is the slug, for the same reason the kernel's is.** Kaggle
    slugifies the title, and the input directory a kernel sees is named after
    the result -- so a prose title here mounts the sets at a path the kernel was
    never told about. Same trap, second place. See `kernel_metadata`.
    """
    return {
        "title": dataset.split("/")[-1],
        "id": dataset,
        "licenses": [{"name": "CC0-1.0"}],
    }


def kernel_metadata(kernel: str, dataset: str, *, point: str,
                    resume_from: str | None = None) -> dict:
    """The kernel as Kaggle configures it.

    `enable_gpu` *and* `machine_shape`: the first turns the accelerator on at all
    and the second says which, and a kernel with the second and not the first
    runs on a CPU for twelve hours and reports nothing wrong.

    `is_private`, because Kaggle's terms limit free use to "internal, personal,
    non-commercial use" and a public kernel is neither of the first two.
    """
    return {
        "id": kernel,
        # **The title, not the id, decides the slug.** Kaggle slugifies the
        # title and warns -- not errors -- when the result does not match `id`,
        # so a prose title put the first real run at
        # `ai-chess-searchless-fine-tune-0010k` while `--status` asked after
        # `ai-chess-train-0010k` and got a permission error. The title is
        # therefore the slug itself, spelled out.
        "title": f"{kernel.split('/')[-1]}",
        "code_file": "run.py",
        "language": "python",
        "kernel_type": "script",
        "is_private": "true",
        "enable_gpu": "true",
        "enable_tpu": "false",
        # On, because the base model is pulled from Hugging Face and `trl` from
        # PyPI. Without it both fail several minutes in.
        "enable_internet": "true",
        "machine_shape": ACCELERATOR,
        "dataset_sources": [dataset],
        "competition_sources": [],
        "kernel_sources": [resume_from] if resume_from else [],
        "model_sources": [],
    }


def kernel_script(*, dataset: str, point: str, sets: tuple[str, str], trl: str,
                  steps: int, fixed_steps: bool, resume_from: str | None) -> str:
    """The kernel itself: a launcher, and deliberately almost nothing.

    Everything it does is either Kaggle's problem (install `trl`, find the input
    directory) or a record of the machine. **No hyperparameter appears in here**
    -- they are all constants in `train.py`, which is the whole of ADR-0025, and
    a value that could be set in two places is a value that will be.

    The preflight block is not decoration: it is the difference between finding
    out about a CPU-only session in ten seconds and finding out in ten hours.
    """
    arms = ['"--fixed-steps",'] if fixed_steps else []
    resume = ['"--resume",'] if resume_from else []
    lines = [
        "# Generated by training/kaggle_run.py. Do not edit here — edit there and push again.",
        "import subprocess, sys",
        "",
        f'subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "trl=={trl}"])',
        "",
        "# Kaggle's image ships torchao 0.10.0, and peft refuses to sit beside",
        "# anything below 0.16.0: `is_torchao_available()` *raises* from inside the",
        "# LoRA dispatcher, before a single step runs. **Removed, not upgraded** --",
        "# nothing here quantizes (ADR-0026: unquantized f16 everywhere), and an",
        "# upgrade drags a wheel that has to match torch 2.11+cu130 to fix a",
        "# library this run never calls. Measured on the first real run, 2026-12-25.",
        'subprocess.check_call([sys.executable, "-m", "pip", "uninstall", "-y", "-q", "torchao"])',
        "",
        "# **Before the first CUDA call, including the preflight's.** The",
        "# allocator reads this once, when it starts; setting it inside train.py",
        "# would be too late here, because the preflight below has already",
        "# initialised CUDA by then. See train.py's ALLOCATOR.",
        "import os",
        f'os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "{ALLOCATOR}")',
        "",
        "# Preflight, in the run's own log: which card, which precision, which stack.",
        "# A session that quietly came up without a GPU should say so in its first",
        "# ten seconds, not in its twelfth hour.",
        "import torch",
        'print("torch", torch.__version__, "| cuda", torch.cuda.is_available())',
        "if not torch.cuda.is_available():",
        '    raise SystemExit("no GPU in this session — check the accelerator setting")',
        "for i in range(torch.cuda.device_count()):",
        "    p = torch.cuda.get_device_properties(i)",
        '    print(f"  [{i}] {p.name} {p.total_memory/1e9:.1f} GB sm_{p.major}{p.minor}")',
        "",
        "# Measured, not guessed: a kernel mounts a dataset at",
        "# /kaggle/input/datasets/<owner>/<slug>, which the manifest of the",
        "# 2026-12-25 run recorded. The owner is part of it, so this takes",
        "# `dataset` whole rather than its last segment.",
        f'DATA = "/kaggle/input/datasets/{dataset}"',
        "",
        "# **Look, do not assume.** The mount path is Kaggle's to choose, and a",
        "# wrong one is indistinguishable from a missing upload: both arrive as",
        "# `ModuleNotFoundError: No module named 'train'` with nothing to go on.",
        "# Measured on the first real run, 2026-12-25.",
        "import glob",
        'if not os.path.isfile(DATA + "/train.py"):',
        '    print(f"no train.py at {DATA}; what is mounted:")',
        '    for root, _, files in os.walk("/kaggle/input"):',
        '        print("  ", root, sorted(files)[:20])',
        '    found = glob.glob("/kaggle/input/**/train.py", recursive=True)',
        "    if not found:",
        '        raise SystemExit("train.py is in no mounted dataset — re-upload the sets")',
        "    DATA = os.path.dirname(found[0])",
        '    print("using", DATA)',
        "sys.path.insert(0, DATA)",
    ]
    if resume_from:
        lines += [
            "",
            "# A previous run's checkpoints, mounted as this kernel's input, copied",
            "# where train.py expects them. UNTESTED: whether Kaggle lets a kernel",
            "# take its own output as a source is not confirmed.",
            "import shutil, os",
            f'PRIOR = "/kaggle/input/{(resume_from or "").split("/")[-1]}"',
            f'if os.path.isdir(PRIOR + "/{point}/checkpoints"):',
            f'    shutil.copytree(PRIOR + "/{point}", "/kaggle/working/{point}",'
            " dirs_exist_ok=True)",
        ]
    lines += [
        "",
        "from train import main",
        "raise SystemExit(main([",
        f'    "--set", DATA + "/{sets[0]}",',
        f'    "--valid", DATA + "/{sets[1]}",',
        f'    "--out", "/kaggle/working/{point}",',
        f'    "--steps", "{steps}",',
        *[f"    {one}" for one in (*arms, *resume)],
        "]))",
    ]
    return "\n".join(lines) + "\n"


def upload(dataset: str, data: Path, point: str) -> list[str]:
    """Create the dataset the first time and version it afterwards.

    `--keep-tabular`, because the CLI converts tabular files to CSV by default
    and a training set rewritten on upload is a different training set.
    `--dir-mode skip` is the default and is fine: the folder is flat.
    """
    if exists(dataset):
        return ["kaggle", "datasets", "version", "-p", str(data),
                "-m", f"sets and trainer for {point}", "--keep-tabular", "-q"]
    return ["kaggle", "datasets", "create", "-p", str(data), "--keep-tabular", "-q"]


def exists(dataset: str) -> bool:
    done = subprocess.run(
        ["kaggle", "datasets", "status", dataset], capture_output=True, text=True
    )
    return done.returncode == 0 and "404" not in done.stdout


POLL = 10
"""Seconds between asks while waiting for a dataset to finish creating."""

READY = re.compile(r"\bready\b", re.I)


def wait_ready(dataset: str, *, timeout: int = 900) -> int:
    """Block until Kaggle has finished making the dataset.

    **`datasets create` returns when the upload is accepted, not when the
    dataset exists.** A kernel pushed inside that gap is attached to nothing:
    Kaggle answers `The following are not valid dataset sources` -- a warning,
    not an error, so the push succeeds -- and the run starts with no data and
    dies on `from train import main`. Measured on the first real run, 2026-12-25.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        done = subprocess.run(
            ["kaggle", "datasets", "status", dataset], capture_output=True, text=True
        )
        state = (done.stdout or done.stderr).strip()
        if done.returncode == 0 and READY.search(state):
            return 0
        if "error" in state.lower():
            print(f"{dataset} failed to create: {state}", file=sys.stderr)
            return 1
        print(f"  {dataset}: {state or 'pending'}")
        time.sleep(POLL)
    print(f"{dataset} still not ready after {timeout}s -- push by hand once it is",
          file=sys.stderr)
    return 1


def whoami() -> str | None:
    """The Kaggle account this machine is logged in as.

    Read from the CLI rather than asked for, so the common case is one command
    with no account name in it. `kaggle config view` prints the configured
    username; an OAuth login without one falls back to `--user`.
    """
    done = subprocess.run(["kaggle", "config", "view"], capture_output=True, text=True)
    found = re.search(r"username:\s*(\S+)", done.stdout)
    return found.group(1) if found else None


def padded(point: str) -> str:
    """The curve point as a sorting name, the same way `publish.py` writes it."""
    found = POINT.fullmatch(point.strip())
    if not found:
        raise SystemExit(f"{point!r} is not a curve point like 1k, 10k, 100k or 1m")
    count = int(found.group(1)) * (1000 if found.group(2).lower() == "m" else 1)
    return f"{count:04d}k"


def run(command: list[str], *, dry_run: bool) -> int:
    print(" ".join(command))
    return 0 if dry_run else subprocess.call(command)


def parser() -> argparse.ArgumentParser:
    it = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    it.add_argument("--point", required=True, help="which curve point, e.g. 10k")
    it.add_argument("--set", help="the training set for this point")
    it.add_argument("--valid", help="the held-out set, for the stopping signal")
    it.add_argument("--steps", type=int, default=2000, help="how many gradient steps")
    it.add_argument("--fixed-steps", action="store_true", help="train the second arm")
    it.add_argument("--trl", default=TRL, help="the trl version to install on the machine")
    it.add_argument("--user", help="your Kaggle username (read from the CLI if omitted)")
    it.add_argument("--dataset", default=DATASET, help="the dataset slug to upload into")
    it.add_argument("--kernel", default=KERNEL, help="the kernel slug prefix")
    it.add_argument("--accelerator", default=ACCELERATOR, help="Kaggle's machine shape")
    it.add_argument("--timeout", type=int, default=TIMEOUT, help="session cap, in seconds")
    it.add_argument(
        "--resume-from",
        help="a previous run's kernel (owner/slug) to take checkpoints from — UNTESTED",
    )
    it.add_argument("--work", default=".kaggle-run", help="where to stage the uploads")
    it.add_argument("--status", action="store_true", help="print this point's run status")
    it.add_argument("--fetch", action="store_true", help="download this point's output")
    it.add_argument("--out", help="where --fetch writes")
    it.add_argument("--dry-run", action="store_true", help="stage and print, upload nothing")
    return it


if __name__ == "__main__":
    raise SystemExit(main())
