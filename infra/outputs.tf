output "public_ip" {
  description = "Read by infra/ssh-check.sh. Changes on every apply — there is no Elastic IP."
  value       = aws_instance.this.public_ip
}

output "instance_id" {
  value = aws_instance.this.id
}

output "ssh_cidr" {
  description = "The address currently allowed through port 22."
  value       = local.ssh_cidr
}

output "ssh_command" {
  value = "ssh -i ${replace(pathexpand(var.public_key_path), ".pub", "")} ubuntu@${aws_instance.this.public_ip}"
}
