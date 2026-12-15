# The account's default VPC, not one built here. A purpose-built VPC — subnets,
# internet gateway, route tables — is what a real deployment wants, and it is
# sixty lines that teach this box nothing. It gets written when there is a real
# service to put inside it.
data "aws_vpc" "default" {
  default = true
}

# Not every Availability Zone offers every instance type. us-east-1e has no
# Graviton at all, and the default VPC has a subnet there — so picking the
# first default subnet fails with "Unsupported" roughly one time in six,
# depending on the order the API happens to return them in. Ask which zones
# actually offer the type, and choose a subnet from one of those.
data "aws_ec2_instance_type_offerings" "supported" {
  filter {
    name   = "instance-type"
    values = [var.instance_type]
  }

  location_type = "availability-zone"
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }

  filter {
    name   = "availability-zone"
    values = data.aws_ec2_instance_type_offerings.supported.locations
  }
}

# Resolved through SSM rather than an `aws_ami` data source with filters: this
# parameter is Canonical's own, always points at the current 24.04 arm64 build,
# and cannot match somebody else's AMI the way a name filter can.
data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id"
}

# Only consulted when var.ssh_cidr is empty. Returns this machine's public IP.
data "http" "my_ip" {
  count = var.ssh_cidr == "" ? 1 : 0
  url   = "https://checkip.amazonaws.com"
}

locals {
  ssh_cidr = var.ssh_cidr != "" ? var.ssh_cidr : "${chomp(data.http.my_ip[0].response_body)}/32"

  # Sorted, so a re-apply does not move the box between zones just because the
  # API returned the same subnets in a different order.
  subnet_id = sort(data.aws_subnets.default.ids)[0]
}

# The public half of a key that already exists on this machine. Terraform is
# not asked to generate one: a generated key puts its private half into the
# state file in plaintext, where it outlives the box it was made for.
resource "aws_key_pair" "this" {
  key_name   = var.name
  public_key = file(pathexpand(var.public_key_path))
}

resource "aws_security_group" "this" {
  name        = var.name
  description = "SSH from one address; egress anywhere."
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "SSH from ${local.ssh_cidr}"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [local.ssh_cidr]
  }

  # Outbound is open because the box has to fetch packages and model weights.
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "this" {
  ami           = data.aws_ssm_parameter.ubuntu.value
  instance_type = var.instance_type
  subnet_id     = local.subnet_id

  key_name               = aws_key_pair.this.key_name
  vpc_security_group_ids = [aws_security_group.this.id]

  associate_public_ip_address = true

  # Exactly one permission set, and it is the way in: the SSM agent needs it to
  # register, which is what makes `make vllm-up` and `make vllm-tunnel` work
  # without opening a port. See
  # docs/adr/0011-the-remote-decider-is-reached-over-ssm.md, which reverses the
  # "the box holds no AWS permissions at all" line that stood here.
  iam_instance_profile = aws_iam_instance_profile.ssm.name

  # IMDSv2 required, not optional: with tokens optional, any request-forgery
  # bug on this box reads the instance's credentials over plain HTTP.
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }

  root_block_device {
    volume_size = var.root_volume_gb
    volume_type = "gp3"
    encrypted   = true
  }

  # No user_data. This is a bare box by decision: a boot script that half-fails
  # still lets you log in, which would make the SSH check answer a different
  # question than the one it is asked. Provisioning is its own issue.
}

# --- SSM: the only way in that this feature uses ---
#
# The SSM agent on the box registers itself with Systems Manager using the
# instance's own credentials, so reaching the Decider over a port-forwarding
# session (docs/adr/0011-the-remote-decider-is-reached-over-ssm.md) costs the
# box an IAM role. AmazonSSMManagedInstanceCore and nothing else: no S3, no
# ECR, no logs. The weights come off HuggingFace over open egress, not out of
# this account, so the box needs no read access to anything in it.
resource "aws_iam_role" "ssm" {
  name = var.name

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ec2.amazonaws.com" }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.ssm.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "ssm" {
  name = var.name
  role = aws_iam_role.ssm.name
}
