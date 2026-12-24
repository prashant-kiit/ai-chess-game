"""The publisher, at its command-line seam, with no Ollama and no llama.cpp.

That `ollama` serves correctly and that `llama.cpp` converts correctly are other
people's test suites. What is tested here is the contract either side of them:
the `Modelfile` as text, the provenance it is copied into, the model name, the
command sequence, and the refusal.

    python3 -I training/test_publish.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import publish  # noqa: E402

HERE = Path(__file__).parent
FAILURES: list[str] = []


def check(what: str, got, want) -> None:
    if got != want:
        FAILURES.append(f"{what}\n  got:  {got!r}\n  want: {want!r}")


def cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-I", str(HERE / "publish.py"), *args],
        capture_output=True, text=True,
    )


def point(room: Path, name: str = "0010k", set_name: str = "train-10k.jsonl") -> Path:
    where = room / name
    (where / "adapter").mkdir(parents=True)
    (where / "manifest.json").write_text(
        json.dumps({"set": f"/sets/{set_name}", "fineTuneType": "lora", "rank": 16}), "utf8"
    )
    return where


# ---- the name sorts in curve order

check("the 1k point", publish.model_name("1k"), "qwen3-0.6b-lora-0001k")
check("the 10k point", publish.model_name("10k"), "qwen3-0.6b-lora-0010k")
check("the 100k point", publish.model_name("100k"), "qwen3-0.6b-lora-0100k")
check("the 1M point, were it ever run", publish.model_name("1m"), "qwen3-0.6b-lora-1000k")
check("the adapter control", publish.model_name("10k", "full"), "qwen3-0.6b-full-0010k")
check(
    "the names sort in the order of the curve",
    sorted(publish.model_name(one) for one in ("100k", "1k", "10k", "1m")),
    [
        "qwen3-0.6b-lora-0001k",
        "qwen3-0.6b-lora-0010k",
        "qwen3-0.6b-lora-0100k",
        "qwen3-0.6b-lora-1000k",
    ],
)
check(
    "and the origin sorts before all of them",
    sorted(["qwen3-0.6b-base", publish.model_name("1k"), publish.model_name("100k")])[0],
    "qwen3-0.6b-base",
)

try:
    publish.model_name("some-checkpoint")
except SystemExit:
    pass
else:
    FAILURES.append("a name that is not a curve point was accepted")

# ---- the Modelfile, as text

text = publish.modelfile_text("qwen3-0.6b-lora-0010k.gguf")
lines = text.splitlines()
check("it names the GGUF beside it", "FROM ./qwen3-0.6b-lora-0010k.gguf" in lines, True)
check(
    "the template is a passthrough, so the prompt reaches the model byte-identical",
    'TEMPLATE """{{ .Prompt }}"""' in lines,
    True,
)
check("temperature 0", "PARAMETER temperature 0" in lines, True)
check("top_p pinned to its no-op", "PARAMETER top_p 1" in lines, True)
check("top_k pinned to its no-op", "PARAMETER top_k 1" in lines, True)
check("no repeat penalty", "PARAMETER repeat_penalty 1" in lines, True)
check("a fixed seed", "PARAMETER seed 0" in lines, True)
check("a stop, written as an escape and not a real newline",
      'PARAMETER stop "\\n"' in lines, True)
check("no literal newline leaks into a parameter",
      [one for one in lines if one.startswith("PARAMETER") and one.count('"') == 1], [])
check(
    "every pinned setting is in the file and nothing else is",
    sorted(one.split()[1] for one in lines if one.startswith("PARAMETER")),
    sorted([*publish.SAMPLING, "stop"]),
)

# ---- a dry run emits the sequence and invokes nothing

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    where = point(room)
    done = cli("--adapter", str(where), "--llama-cpp", "/opt/llama.cpp", "--dry-run")
    check("a dry run exits 0", done.returncode, 0)
    out = done.stdout
    check("it names the model it would create", "qwen3-0.6b-lora-0010k" in out, True)
    check("it prints the merge step", "--stage merge" in out, True)
    check("it prints the convert step", "/opt/llama.cpp/convert_hf_to_gguf.py" in out, True)
    check("unquantized, at f16", "--outtype f16" in out, True)
    check("it prints the create step", "ollama create qwen3-0.6b-lora-0010k -f" in out, True)

    # ---- the provenance carries what the Modelfile says

    record = json.loads((where / "manifest.json").read_text())
    serving = record["serving"]
    check("the engine is recorded", serving["engine"], "ollama")
    check("the model name is recorded", serving["modelName"], "qwen3-0.6b-lora-0010k")
    check("the base model is recorded", serving["base"], publish.BASE)
    check("the absence of quantization is recorded", serving["quantization"], "none")
    check("the template is recorded", serving["template"], publish.TEMPLATE)
    check("the sampling settings are recorded", serving["sampling"], dict(publish.SAMPLING))
    check("the stop is recorded", serving["stop"], list(publish.STOP))
    check(
        "and every recorded setting is in the committed Modelfile",
        [
            f"PARAMETER {key} {value}"
            for key, value in serving["sampling"].items()
            if f"PARAMETER {key} {value}" not in (where / "Modelfile").read_text().splitlines()
        ],
        [],
    )
    check(
        "the committed Modelfile is the one the record points at",
        serving["modelfile"],
        str(where / "Modelfile"),
    )

    # ---- the point comes from the set, not from whatever the directory is called

    odd = point(room, name="scratch-run-3", set_name="train-100k.jsonl")
    cli("--adapter", str(odd), "--dry-run")
    check(
        "the point is read from the set it was trained on",
        json.loads((odd / "manifest.json").read_text())["serving"]["modelName"],
        "qwen3-0.6b-lora-0100k",
    )

    # ---- deleting a published point names the commands and nothing else

    done = cli("--adapter", str(where), "--delete", "--dry-run")
    check("a delete dry run exits 0", done.returncode, 0)
    check("it removes the Ollama model", "ollama rm qwen3-0.6b-lora-0010k" in done.stdout, True)
    check("and the merged weights", "merged" in done.stdout, True)
    check("the adapter itself survives", (where / "manifest.json").is_file(), True)

# ---- the origin goes through the same command, with no adapter

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    where = room / "origin"
    done = cli("--origin", "--adapter", str(where), "--llama-cpp", "/opt/llama.cpp", "--dry-run")
    check("the origin needs no manifest to start from", done.returncode, 0)
    check("it is named for the origin", f'"modelName": "{publish.ORIGIN}"' in done.stdout, True)
    check("it is converted by the same script", "convert_hf_to_gguf.py" in done.stdout, True)
    check("at the same precision as every trained point", "--outtype f16" in done.stdout, True)
    check("and registered the same way",
          f"ollama create {publish.ORIGIN} -f" in done.stdout, True)
    check(
        "the origin's Modelfile carries the same settings as a checkpoint's",
        [one for one in (where / "Modelfile").read_text().splitlines()
         if one.startswith(("PARAMETER", "TEMPLATE"))],
        [one for one in publish.modelfile_text("x.gguf").splitlines()
         if one.startswith(("PARAMETER", "TEMPLATE"))],
    )
    origin = json.loads((where / "manifest.json").read_text())
    check("and a record of its own", origin["fineTuneType"], "base")
    check("naming the weights it serves", origin["model"], publish.BASE)
    check("with the same sampling settings in it",
          origin["serving"]["sampling"], dict(publish.SAMPLING))


# ---- an adapter without provenance is refused

with tempfile.TemporaryDirectory() as temp:
    room = Path(temp)
    bare = room / "0001k"
    (bare / "adapter").mkdir(parents=True)
    done = cli("--adapter", str(bare), "--dry-run")
    check("an adapter directory missing its manifest exits non-zero", done.returncode != 0, True)
    check("and says why", "manifest.json" in done.stderr, True)

if FAILURES:
    print(f"{len(FAILURES)} failed:\n\n" + "\n\n".join(FAILURES))
    raise SystemExit(1)
print("publisher: all checks passed")
