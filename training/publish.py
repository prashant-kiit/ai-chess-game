"""A trained adapter becomes a model the **Gateway** can name.

    python3 -I training/publish.py --adapter training/adapters/0010k
    python3 -I training/publish.py --adapter training/adapters/0010k --dry-run
    python3 -I training/publish.py --adapter training/adapters/0010k --delete
    python3 -I training/publish.py --origin --adapter training/adapters/origin

Three steps, in order: **merge** the adapter into the base weights, **convert**
the merged model to an unquantized GGUF, **create** an Ollama model from a
committed `Modelfile`. After it, a point of the curve is one `model_name` in
`bot/gateway/config.yaml` and nothing in `bot/src` has changed
([ADR-0012](../docs/adr/0012-the-remote-model-is-not-the-laptops-model.md)).

**A separate command from the trainer, deliberately.** Training happens on a
remote machine with a GPU and serving happens on the laptop
([ADR-0026](../docs/adr/0026-the-training-stack-is-os-neutral.md)); one command
could not span both, and on the training machine the serving half would be dead
code. What travels between them is an adapter directory, which is a few MB.

**The origin goes through the same command, with `--origin`.** The base model is
a point of the curve too, and ADR-0012 says it has to come through the same
engine as the trained points or the curve measures the serving stack. So it takes
the same route -- exported at the same precision, converted by the same script to
an f16 GGUF, registered from a Modelfile with the same template and the same
sampling settings -- with the merge replaced by a plain save. Pulling a ready-made
BF16 GGUF would have been one command and a precision difference between the
origin and every point read against it.

**`--dry-run` writes the Modelfile and the provenance and then stops**, rather
than writing nothing: those two are generated artefacts meant to be committed, and
regenerating them should not cost a multi-minute merge and 1.2 GB of disk. What a
dry run does not do is invoke llama.cpp or Ollama. It prints the exact commands it
would have run instead.

**No quantization.** At 0.6B the saving is irrelevant, and a quantization step is
one more way for two points of the curve to differ.

**Every sampling setting is in the repo.** Ollama otherwise applies the settings
that ship inside the model blob -- the pulled Qwen3 base carries
`temperature 0.6`, `top_p 0.95` and a full chat template -- and a setting that
can change a **Reply** and lives outside version control is the provenance
failure this file exists to avoid. So the `Modelfile` is generated, committed,
and copied verbatim into the point's own provenance.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

POINT = re.compile(r"(\d+)\s*([km])", re.I)
"""How a curve point is written, in one place. Both the name a point is
*published* under and the point *read back out* of a set's filename go through
it, because two regexes for one notion are two regexes that drift."""

BASE = "Qwen/Qwen3-0.6B-Base"

ORIGIN = "qwen3-0.6b-base"
"""The origin's model name. No curve-point suffix, and it sorts before every
`qwen3-0.6b-lora-NNNNk` because `b` precedes `l` -- so a provenance table reads
origin first and then up the curve."""

SAMPLING = {
    "temperature": 0,
    "top_p": 1,
    "top_k": 1,
    "repeat_penalty": 1,
    "seed": 0,
    "num_ctx": 2048,
    "num_predict": 64,
}
"""The sampling settings, pinned, identical at every point including the origin.

**`temperature 0`**, because ADR-0023 measures one **Reply** per **Position**,
uncorrected and unmasked. A sampled Reply would make the **Illegal** rate partly
a measurement of chance, and would widen the intervals that ADR-0024's "not
separated" rule depends on. `top_p`, `top_k` and `repeat_penalty` are pinned to
their no-op values beside it so that nothing is left to Ollama's defaults, which
are not 0 and not 1.

`num_predict 64` because the whole answer is `{"move":"e2e4"}`, and a base model
handed no stop would carry on writing chess.
"""

STOP = ["\n"]
"""The completion `sets.ts` trains on is one line of JSON with no newline in it,
so a newline is where the answer ended. Ollama strips a stop string from the
reply, which is why it is a newline and not `}`."""

TEMPLATE = "{{ .Prompt }}"
"""**The prompt reaches the model byte-identical.** Qwen3-0.6B-Base is a base
model and the prompt is `question()`'s exact text (ADR-0025); a chat template
wrapped around it would ask a question no point of the curve was trained on, and
that is precisely how issue 04's origin came to echo the prompt back."""


def main(argv: list[str] | None = None) -> int:
    parsed = parser().parse_args(argv)
    adapter = Path(parsed.adapter)

    record = adapter / "manifest.json"
    if parsed.origin:
        # The origin has no adapter and no training run, so it has no manifest to
        # read -- one is written instead, naming the base model and the precision,
        # so that the zero point carries the same kind of record as every point
        # read against it.
        adapter.mkdir(parents=True, exist_ok=True)
        provenance = {"model": parsed.base, "fineTuneType": "base", "precision": "fp16"}
        point, name = "0", ORIGIN
    else:
        if not record.is_file():
            print(
                f"{record} is missing — an adapter without provenance is not a point",
                file=sys.stderr,
            )
            return 2
        provenance = json.loads(record.read_text("utf8"))
        point = parsed.point or point_of(provenance, adapter)
        name = model_name(point, parsed.kind or provenance.get("fineTuneType", "lora"))
    gguf = adapter / f"{name}.gguf"
    merged = adapter / "merged"
    modelfile = adapter / "Modelfile"

    if parsed.delete:
        return remove(name, merged, gguf, dry_run=parsed.dry_run)

    # Written before anything runs, because the convert and create steps both
    # read it and because it is the artefact that gets committed.
    modelfile.write_text(modelfile_text(gguf.name), "utf8")

    provenance["serving"] = {
        "engine": "ollama",
        "modelName": name,
        "base": parsed.base,
        "gguf": gguf.name,
        "quantization": "none",
        "outtype": "f16",
        "modelfile": str(modelfile),
        "template": TEMPLATE,
        "sampling": dict(SAMPLING),
        "stop": list(STOP),
    }
    record.write_text(json.dumps(provenance, indent=2), "utf8")

    converter = Path(parsed.llama_cpp) / "convert_hf_to_gguf.py"
    if not parsed.dry_run and parsed.stage in ("all", "convert") and not converter.is_file():
        # Checked first, because the merge ahead of it takes minutes and writes
        # 1.2 GB, and finding out afterwards that there is no converter is the
        # one failure this ordering can cheaply prevent.
        print(f"no converter at {converter} — pass --llama-cpp <checkout>", file=sys.stderr)
        return 2

    sequence = commands(
        name=name, adapter=adapter, merged=merged, gguf=gguf, modelfile=modelfile,
        base=parsed.base, llama_cpp=Path(parsed.llama_cpp), origin=parsed.origin,
    )
    print(json.dumps({"point": point, "modelName": name, "gguf": str(gguf)}, indent=2))
    for label, command in sequence:
        print(f"\n# {label}\n{' '.join(command)}")
    if parsed.dry_run:
        return 0

    stages = {"all": ("merge", "convert", "create")}.get(parsed.stage, (parsed.stage,))
    for label, command in sequence:
        if label not in stages:
            continue
        if label == "merge":
            merge(parsed.base, None if parsed.origin else adapter / "adapter", merged)
            continue
        code = subprocess.call(command)
        if code != 0:
            return code
    print(f"\nserved as `{name}` — add it to bot/gateway/config.yaml")
    return 0


# --- naming ---


def point_of(provenance: dict, adapter: Path) -> str:
    """Which point of the curve this adapter is, from the set it was trained on.

    The set's filename and not the directory's, because the directory is
    whatever somebody typed after `--out` and the set is what the point *is*.
    """
    for where in (Path(provenance.get("set", "")).name, adapter.name):
        found = POINT.search(where)
        if found:
            return f"{found.group(1)}{found.group(2).lower()}"
    raise SystemExit(
        f"cannot tell which point {adapter} is from {provenance.get('set')!r} "
        "or its directory name — pass --point"
    )


def model_name(point: str, kind: str = "lora") -> str:
    """The name the **Gateway** knows this checkpoint by.

    **It sorts in curve order.** The count is written in thousands and padded, so
    the names a reader meets in a provenance table or a `ollama list` run in the
    order of the curve: `0001k`, `0010k`, `0100k`, `1000k`. The obvious
    `-1k`/`-10k`/`-100k` sorts `100k` first, which puts the last point of the
    curve at the top of every table it ever appears in.

    The origin keeps its own name, `qwen3-0.6b-base`, and sorts before all of
    them because `b` precedes `f` and `l`.
    """
    found = POINT.fullmatch(point.strip())
    if not found:
        raise SystemExit(f"{point!r} is not a curve point like 1k, 10k, 100k or 1m")
    count = int(found.group(1)) * (1000 if found.group(2) == "m" else 1)
    return f"qwen3-0.6b-{kind}-{count:04d}k"


def modelfile_text(gguf: str) -> str:
    """The `Modelfile`, as text, and the only place a sampling setting is written."""
    lines = [
        "# Written by training/publish.py. Committed on purpose: a setting that",
        "# can change a Reply and lives outside version control is the provenance",
        "# failure this file exists to avoid. Regenerate it, do not hand-edit it.",
        f"FROM ./{gguf}",
        "",
        "# Passthrough. The prompt is question()'s exact text and the model is a",
        "# base model (ADR-0025) — nothing may be wrapped around it.",
        f'TEMPLATE """{TEMPLATE}"""',
        "",
    ]
    lines += [f"PARAMETER {key} {value}" for key, value in SAMPLING.items()]
    lines += [f'PARAMETER stop "{escaped(stop)}"' for stop in STOP]
    return "\n".join(lines) + "\n"


def escaped(stop: str) -> str:
    """A stop sequence as a Modelfile writes it. A literal newline in a quoted
    parameter would end the line and the parameter with it."""
    return stop.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


# --- the steps ---


def commands(*, name: str, adapter: Path, merged: Path, gguf: Path, modelfile: Path,
             base: str, llama_cpp: Path, origin: bool = False) -> list[tuple[str, list[str]]]:
    """The full sequence, as runnable commands, in order.

    Returned rather than run so that `--dry-run` prints exactly what `--stage`
    would execute, and so that a step can be re-run by hand after a failure
    without re-reading this file.
    """
    return [
        ("merge", [
            sys.executable, "-I", str(Path(__file__).resolve()),
            "--adapter", str(adapter), "--base", base, "--stage", "merge",
            *(["--origin"] if origin else []),
        ]),
        ("convert", [
            sys.executable, str(llama_cpp / "convert_hf_to_gguf.py"), str(merged),
            "--outfile", str(gguf), "--outtype", "f16",
        ]),
        ("create", ["ollama", "create", name, "-f", str(modelfile)]),
    ]


def merge(base: str, adapter: Path | None, out: Path) -> None:
    """The adapter folded into the base weights, deterministically.

    In-process rather than a shell-out because there is no CLI for it. The output
    is a function of two recorded inputs -- the named base repo and the adapter's
    safetensors -- so the published model is reproducible from the manifest
    alone.

    `adapter` is `None` for the origin, which has nothing to fold in: the base
    weights are saved at the same precision by the same code, so the zero point
    and the trained points differ by the adapter and by nothing else.
    """
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer

    model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float16)
    if adapter is not None:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, str(adapter))
        model = model.merge_and_unload()
    out.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(str(out))
    AutoTokenizer.from_pretrained(base).save_pretrained(str(out))


def remove(name: str, merged: Path, gguf: Path, *, dry_run: bool) -> int:
    """Unpublish a point once its **Assessments** are done.

    Five merged checkpoints at ~1.2 GB apiece against a laptop's free space, and
    an Assessment that has been recorded does not need its model kept. The
    adapter and the manifest stay: they are what the point *is*, and republishing
    from them is two commands.
    """
    command = ["ollama", "rm", name]
    print(" ".join(command))
    print(f"rm -rf {merged} {gguf}")
    if dry_run:
        return 0
    code = subprocess.call(command)
    shutil.rmtree(merged, ignore_errors=True)
    gguf.unlink(missing_ok=True)
    return code


def parser() -> argparse.ArgumentParser:
    it = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    it.add_argument("--adapter", required=True, help="a directory written by train.py")
    it.add_argument("--base", default=BASE, help="the base model, as Hugging Face names it")
    it.add_argument("--point", help="override the curve point, e.g. 10k")
    it.add_argument("--kind", help="override the fine-tune type in the name, e.g. full")
    it.add_argument(
        "--llama-cpp",
        default="llama.cpp",
        help="a llama.cpp checkout, for convert_hf_to_gguf.py",
    )
    it.add_argument(
        "--stage",
        default="all",
        choices=("all", "merge", "convert", "create"),
        help="run one step rather than all three",
    )
    it.add_argument(
        "--origin",
        action="store_true",
        help=f"publish the untrained base model as `{ORIGIN}`, with no adapter",
    )
    it.add_argument("--delete", action="store_true", help="unpublish the model and free the disk")
    it.add_argument(
        "--dry-run",
        action="store_true",
        help="write the Modelfile and the provenance, print the commands, invoke nothing",
    )
    return it


if __name__ == "__main__":
    raise SystemExit(main())
