# The remote Decider is reached over SSM, not an open port

The box in [`infra/`](../../infra) now runs a **Decider**'s model, and the
**Gateway** on the laptop has to reach it. It is reached through an AWS Systems
Manager port-forwarding session — `make vllm-tunnel` — which maps the box's
port 8000 to `localhost:8000` on the laptop. Nothing is published to the
internet and no security group rule is added. The price is that the box now
carries an IAM instance profile with `AmazonSSMManagedInstanceCore`, which
reverses [ADR-0010](./0010-the-model-host-matches-the-dev-machine-not-the-workload.md)'s
"the box holds no AWS permissions at all; one gets attached when it genuinely
needs S3 or ECR, and not before". This is that moment, for a different reason
than the one anticipated.

The part that is awkward to walk back is the **address**. Because the tunnel
terminates on the laptop, `bot/gateway/config.yaml` names
`http://host.docker.internal:8000/v1` — a constant. There is no Elastic IP, so
the box's public address changes on every `make tf-up`; a config file naming
that address would be wrong after every apply, and nothing in the **Bot** or
the Gateway is built to re-read it. Every alternative below puts a changing
address into a file that a person maintains by hand.

## Considered Options

- **Open port 8000 in the security group to the same `/32`.** The obvious
  answer, and the one this ADR exists to reject. It inherits
  [issue 03](../../.scratch/ec2-base/issues/03-ssh-times-out-from-this-machine.md)
  wholesale: if a NAT pool presenting a different source address is why SSH
  times out from this machine, port 8000 fails identically and for the same
  invisible reason. It also makes the model server internet-adjacent, so vLLM
  needs a real `--api-key` and the key needs somewhere to live. And it puts the
  changing public IP into `config.yaml`.
- **Fix issue 03, then tunnel over SSH.** Correct, and blocked on an open
  investigation whose cheapest next step — widening the rule to `0.0.0.0/0`
  briefly — was already offered and refused. Waiting on it would have blocked
  this work behind a question nobody has chosen to answer.
- **A Tailscale or WireGuard mesh.** A stable private address and the nicest
  end state. An entire extra network to install, key and keep running, on a box
  destroyed at the end of every session.

## Consequences

The laptop needs the AWS CLI **and** the `session-manager-plugin`, which is a
separate install. `make vllm-up` and `make vllm-tunnel` check for both and
print the install command rather than installing anything, which is the same
stance `make ollama-check` takes.

The tunnel runs in the **foreground** and Ctrl-C ends it, like `make
bot-login`. This is deliberate: a backgrounded session that dies quietly looks
exactly like a slow **Decider**, and
[ADR-0008](./0008-every-game-is-played-on-a-clock.md) turns a slow Decider into
a lost **Game**. A failure that looks like a **Timeout** is the one failure
mode worth spending a terminal window to avoid.

The tcp/22 ingress rule is **kept**, now optional. SSM makes it unnecessary for
everything this feature does, and removing it would both close issue 03 by
deleting the thing under investigation and turn `infra/ssh-check.sh` — the only
working test in `infra/` — into dead code. A box with no inbound ports at all
is the better end state and is written down as a follow-up, not done here.
