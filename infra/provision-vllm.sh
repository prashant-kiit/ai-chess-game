#!/usr/bin/env bash
# Put vLLM on the box and leave it serving the Decider's model.
#
# Runs ON THE BOX, as root, pushed there by `make vllm-up` over
# `aws ssm send-command`. Not user_data: a boot script that half-fails still
# lets you log in, which is the mistake
# docs/adr/0010-the-model-host-matches-the-dev-machine-not-the-workload.md
# rejected. Nothing here is containerised — no Docker on this box.
#
# Idempotent. A second run on a provisioned box re-downloads nothing, restarts
# nothing, and exits 0.
set -euo pipefail

# `aws ssm get-command-invocation` returns at most 24,000 characters and drops
# the rest, so a chatty step buys its noise with the error message that follows
# it: one apt-get install of build-essential fills the whole budget, and the
# first run of this script failed with nothing legible to say why. So the noisy
# commands write here and the console gets one line each, and any failure
# prints the tail of this file — which is the only part worth the characters.
LOG="/var/log/provision-vllm.log"
: >"$LOG"
trap 'rc=$?; echo "[provision-vllm] FAILED (exit $rc). Last 40 lines of $LOG:"; tail -40 "$LOG"; exit $rc' ERR

# --- what is pinned, and why it is a URL rather than a version ---
#
# vLLM's aarch64 wheels on PyPI are the CUDA build: `vllm==0.35.0` on this box
# pulls nvidia-* and a CUDA torch onto a machine with no GPU, and fails at
# startup. The CPU backend ships as its own wheel, published per commit, and
# that is what this box needs. The URL is pinned to a commit sha, so it names
# one immutable artifact — the same guarantee `vllm==x.y.z` would give.
#
# It is a prebuilt wheel, not a source build: --only-binary below makes pip
# fail rather than spend an hour compiling vLLM with gcc and oneDNN/ACL if
# anything in the set is unavailable for arm64.
VLLM_VERSION="0.35.0rc1.dev928+g44d15cc43.cpu"
VLLM_WHEEL="https://wheels.vllm.ai/44d15cc43dd72c1ef9eca8e37ff08704897eb7b8/vllm-0.35.0rc1.dev928%2Bg44d15cc43.cpu-cp311-abi3-manylinux_2_39_aarch64.whl"

# torch==2.14.0+cpu is what that wheel requires on aarch64, and the +cpu local
# version exists only on PyTorch's own CPU index.
TORCH_INDEX="https://download.pytorch.org/whl/cpu"

# bf16 safetensors from the unsloth mirror: the identical weights to
# meta-llama/Llama-3.2-3B-Instruct, ungated, so this box needs no HF_TOKEN and
# holds no long-lived secret. See
# docs/adr/0012-the-remote-model-is-not-the-laptops-model.md.
MODEL="unsloth/Llama-3.2-3B-Instruct"

# The name the Gateway asks for. Deliberately not `llama3.2:3b`, which is the
# laptop's Q4 GGUF and a different Decider (ADR-0012).
SERVED_NAME="llama3.2-3b-vllm-ec2"

VENV="/opt/vllm"
PORT=8000
UNIT="vllm.service"

# Weights live here rather than in root's home so that a re-run, and anything
# else that ever starts this unit, finds the ~6.4G already on disk instead of
# fetching it again. It is still the ephemeral root volume: it dies with the
# box, by decision — no persistent volume, no S3 cache.
export HF_HOME="$VENV/hf"

log() { echo "[provision-vllm] $*"; }

serving() {
	curl -fsS --max-time 5 "http://localhost:$PORT/v1/models" 2>/dev/null \
		| grep -q "\"$SERVED_NAME\""
}

# --- already done? ---
#
# The idempotency check is the serving model's name and not `systemctl
# is-active`: a unit that is up but serving something else is not a provisioned
# box, and a unit that is up and serving the right name needs nothing done to
# it, least of all a restart.
if systemctl is-active --quiet "$UNIT" && serving; then
	log "$UNIT is active and serving $SERVED_NAME — nothing to do"
	systemctl status "$UNIT" --no-pager --lines=0 || true
	exit 0
fi

arch=$(uname -m)
log "arch $arch, vLLM $VLLM_VERSION, model $MODEL"
if [[ $arch != aarch64 ]]; then
	log "FAIL: this script pins an aarch64 CPU wheel and this box is $arch"
	exit 1
fi

export DEBIAN_FRONTEND=noninteractive
log "installing python3-venv and build basics"
apt-get update -qq >>"$LOG" 2>&1
apt-get install -y -qq python3-venv python3-dev build-essential curl >>"$LOG" 2>&1

if [[ ! -x "$VENV/bin/python" ]]; then
	log "creating the venv at $VENV"
	python3 -m venv "$VENV" >>"$LOG" 2>&1
fi
"$VENV/bin/pip" install --quiet --upgrade pip >>"$LOG" 2>&1

installed=$("$VENV/bin/pip" show vllm 2>/dev/null | sed -n 's/^Version: //p')
if [[ $installed == "$VLLM_VERSION" ]]; then
	log "vLLM $VLLM_VERSION already installed"
else
	log "installing vLLM $VLLM_VERSION (~165M wheel, plus torch)"
	# --only-binary=:all: is the "a wheel, not a source build" guarantee: pip
	# stops with "no matching distribution" rather than compiling anything.
	"$VENV/bin/pip" install \
		--only-binary=:all: \
		--extra-index-url "$TORCH_INDEX" \
		"vllm @ $VLLM_WHEEL" >>"$LOG" 2>&1

	installed=$("$VENV/bin/pip" show vllm | sed -n 's/^Version: //p')
	if [[ $installed != "$VLLM_VERSION" ]]; then
		log "FAIL: asked for vLLM $VLLM_VERSION, pip resolved $installed"
		exit 1
	fi
	torch=$("$VENV/bin/pip" show torch | sed -n 's/^Version: //p')
	if [[ $torch != *"+cpu" ]]; then
		log "FAIL: torch $torch is not the CPU build — this box has no GPU"
		exit 1
	fi
	log "installed vLLM $installed on torch $torch"
fi

log "writing /etc/systemd/system/$UNIT"
cat >"/etc/systemd/system/$UNIT" <<UNITFILE
[Unit]
Description=vLLM serving $SERVED_NAME for the chess Bot's Decider
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=HF_HOME=$HF_HOME
# The CPU backend preallocates its KV cache in plain RAM. 4 GiB alongside
# ~6.4 GiB of bf16 weights is what keeps a 16 GB box off the OOM killer; it is
# the other half of --max-model-len 8192 below. Lower both before reaching for
# a bigger instance, which would reopen ADR-0010.
Environment=VLLM_CPU_KVCACHE_SPACE=4
ExecStart=$VENV/bin/vllm serve $MODEL \\
	--served-model-name $SERVED_NAME \\
	--dtype bfloat16 \\
	--max-model-len 8192 \\
	--max-num-seqs 1 \\
	--port $PORT
# No --api-key. Nothing but the SSM tunnel can reach this port, which is the
# whole argument of ADR-0011; a key here would be a secret on a box that is
# meant to hold none.
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
UNITFILE

systemctl daemon-reload
systemctl enable --quiet "$UNIT"
log "starting $UNIT — the first start fetches ~6.4G of weights, then loads them"
systemctl restart "$UNIT"

# Fail loudly rather than leaving a half-started box behind: a target that
# reports success on a server that never came up is the one failure mode worth
# spending twenty minutes of patience to avoid.
deadline=$((SECONDS + 1500))
while ! serving; do
	if ! systemctl is-active --quiet "$UNIT"; then
		log "FAIL: $UNIT died. Last 50 lines:"
		journalctl -u "$UNIT" --no-pager --lines=50
		exit 1
	fi
	if ((SECONDS > deadline)); then
		log "FAIL: $UNIT is up but /v1/models has not answered in 25 minutes. Last 50 lines:"
		journalctl -u "$UNIT" --no-pager --lines=50
		exit 1
	fi
	sleep 15
done

log "serving $SERVED_NAME on localhost:$PORT"
curl -fsS "http://localhost:$PORT/v1/models"
echo
log "full install log on the box: $LOG"
