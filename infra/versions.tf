# Pinned deliberately. A `terraform init` that quietly pulled a provider major
# would break this config on a machine that had never touched it before, which
# is the one case where a stale lockfile is worth less than a loud failure.
terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    http = {
      source  = "hashicorp/http"
      version = "~> 3.4"
    }
  }
}

provider "aws" {
  region = var.region

  # Every resource inherits these, so the box is findable in the console and
  # the line item is attributable on the bill.
  default_tags {
    tags = {
      Name    = var.name
      Project = "ai-chess-game"
    }
  }
}
