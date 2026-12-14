variable "region" {
  description = "AWS region. Defaults to the one the AWS CLI is already configured with."
  type        = string
  default     = "us-east-1"
}

variable "name" {
  description = "Name tag carried by every resource here."
  type        = string
  default     = "ai-chess-game-base"
}

# c7g.2xlarge: 8 vCPU / 16 GB, arm64 (Graviton3). Chosen to match the dev
# machine — an Apple M4, 10 cores / 16 GB — and not the workload. It has no
# GPU, so inference on it is far slower than Metal on the laptop. See
# docs/adr/0010-the-model-host-matches-the-dev-machine-not-the-workload.md.
variable "instance_type" {
  description = "EC2 instance type. arm64, to match the dev machine's architecture."
  type        = string
  default     = "c7g.2xlarge"
}

variable "root_volume_gb" {
  description = "Root volume size. The 8 GB default will not hold model weights plus images."
  type        = number
  default     = 100
}

variable "public_key_path" {
  description = "Public key imported as the instance's key pair. The private half never enters Terraform state."
  type        = string
  default     = "~/.ssh/id_rsa_aws.pub"
}

# Empty means "whatever my public IP is at apply time", looked up over HTTP.
# Set it explicitly when that lookup is wrong for you — a VPN, a shared office
# range, or an IP that changed since the last apply.
variable "ssh_cidr" {
  description = "CIDR allowed to reach port 22. Empty means this machine's current public IP, as a /32."
  type        = string
  default     = ""
}
