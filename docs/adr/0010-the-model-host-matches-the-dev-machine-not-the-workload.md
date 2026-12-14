# The model host matches the dev machine, not the workload

The first remote box for running a **Decider**'s model is a `c7g.2xlarge` —
8 vCPU, 16 GB, arm64 — chosen because it is the closest honest match to the
machine the **Bot** already runs on: an Apple M4 with 10 cores and 16 GB. It is
described in [`infra/`](../../infra).

It has no GPU. The laptop does: an M4's integrated GPU shares all 16 GB as
unified memory, and Ollama reaches it through Metal. So the box matches the
laptop on the two numbers that were asked for and loses badly on the one that
was not. `llama3.2:3b` will answer in seconds on Graviton where it answers in
hundreds of milliseconds on the laptop, and
[ADR-0008](./0008-every-game-is-played-on-a-clock.md) has already said what
happens to a **Player** whose **Decider** is slow: it loses on time, and that is
the honest **Result**. A **Decider** hosted here is therefore not the same
**Decider** as one hosted on the laptop, however identical its configuration.

Architecture is the part that is awkward to walk back. arm64 decides which
images build, which wheels resolve, and which base images exist at all — and
almost every GPU instance AWS sells (`g5`, `g6`, `p4`, `p5`) is x86_64. The
moment this box needs a GPU, the architecture choice is reopened, and anything
built against arm64 in the meantime is rebuilt.

## Considered Options

- **A GPU instance from the start** (`g5.xlarge`, x86_64, one A10G). The right
  shape for inference and roughly four times the price, on a box whose only
  job today is to prove SSH works. It also silently abandons the architecture
  the laptop uses, which is the thing this ADR exists to make loud.
- **`m7g.xlarge`** — 4 vCPU, 16 GB, arm64. Half the cores at roughly half the
  price. Matches the memory, not the compute; rejected because CPU inference is
  exactly where cores are the thing being spent.
- **`m7g.2xlarge`** — 8 vCPU, 32 GB. Headroom for a larger model than the
  laptop can hold, which is a different machine from the one that was asked
  for. Worth revisiting when a model, not a laptop, sets the requirement.
- **x86_64 at the same size** (`c7i.2xlarge`): matches the eventual GPU
  instances' architecture and stops matching the dev machine's, so every
  "it works locally" becomes untrustworthy for the opposite reason.

## Consequences

The box is **ephemeral**. `make tf-up` creates it, `make tf-down` destroys it,
and nothing is expected to survive between the two — no Elastic IP, so the
address changes on every apply, and `infra/ssh-check.sh` reads it from
`terraform output` rather than anywhere a person wrote it down. Left running it
costs roughly $0.29/hr, around $210/month, which is the actual reason it is
ephemeral rather than a preference about cleanliness.

It is also a **bare** box: Ubuntu 24.04 and nothing else. No Docker, no Ollama,
no `user_data`. A boot script that half-fails still permits a login, so a box
that provisioned itself would make `make tf-check` answer a vaguer question
than the one it is asked.

Terraform state is a local file, deliberately, and the only thing holding it is
one laptop. A second person, or CI, forces an S3 backend before they touch it.

Two things this ADR knowingly leaves broken. Port 22 admits exactly one
address — this machine's public IP at apply time — so a changed IP locks the
box out until `var.ssh_cidr` is set or Terraform re-applied. And the credential
that creates all of it is the **account root** key, which is tracked as a debt
in `.scratch/ec2-base/` and not fixed here.
