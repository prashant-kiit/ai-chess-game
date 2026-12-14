#!/usr/bin/env bash
# Does SSH work, and is the box the one that was asked for?
#
# Both halves matter, and they are reported separately. A login that succeeded
# onto a t3.micro would pass a test that only checked the login; a login that
# never happened must not be reported as a login that happened onto a strange
# box. The first version of this script conflated the two and claimed "SSH
# works" after a connection timeout, which is the one failure mode a test like
# this cannot be allowed to have.
set -euo pipefail

cd "$(dirname "$0")"

ip=$(terraform output -raw public_ip)
key=$(terraform output -raw ssh_command | sed -n 's/.*-i \([^ ]*\).*/\1/p')
cidr=$(terraform output -raw ssh_cidr)

ssh_to() {
	ssh -i "$key" \
		-o StrictHostKeyChecking=accept-new \
		-o BatchMode=yes \
		-o ConnectTimeout="$1" \
		"ubuntu@$ip" "${@:2}"
}

# A recycled public IP carries a host key this machine has seen before, under
# which the new box looks like an impersonation. Dropping the entry first is
# what makes `accept-new` usable on a box that is destroyed and recreated.
ssh-keygen -R "$ip" >/dev/null 2>&1 || true

echo "waiting for sshd on $ip (allowed from $cidr)"

connected=0
for _ in $(seq 1 30); do
	if ssh_to 5 true 2>/dev/null; then
		connected=1
		break
	fi
	sleep 5
done

# Reported on its own, before anything is read off the box, so "cannot reach
# it" and "reached it and it is wrong" can never be printed as each other.
if [[ $connected -eq 0 ]]; then
	echo
	echo "FAIL: cannot open an SSH session to $ip after ~150s."
	echo
	echo "The box may be fine and the path to it may not be. Last attempt, in full:"
	ssh_to 10 true || true
	echo
	echo "Worth checking, in this order:"
	echo "  1. Is your public IP still inside $cidr?"
	echo "       curl -s https://checkip.amazonaws.com"
	echo "     If not: terraform -chdir=infra apply -var ssh_cidr=\$(curl -s https://checkip.amazonaws.com)/32"
	echo "  2. Does the box think it booted?"
	echo "       aws ec2 get-console-output --instance-id \$(terraform -chdir=infra output -raw instance_id) --latest --output text"
	echo "  3. Can this machine reach port 22 anywhere at all?"
	echo "       nc -z -w 5 github.com 22"
	echo "     A timeout here is your network, not AWS."
	exit 1
fi

echo "logged in"
read -r arch cores mem_gb <<<"$(ssh_to 10 'echo "$(uname -m) $(nproc) $(free -g | awk "/^Mem:/{print \$2}")"')"

echo "  arch   $arch"
echo "  cores  $cores"
echo "  memory ${mem_gb}G"

fail=0

# arm64 to match the dev machine. x86_64 here means the instance type variable
# was changed without the AMI parameter in infra/main.tf being changed with it.
[[ $arch == aarch64 ]] || { echo "expected aarch64, got $arch"; fail=1; }

# 8, because that is what c7g.2xlarge has. Change this with the instance_type
# variable, not independently of it — a check that adjusted itself to whatever
# it found would never fail, which is the one thing it is here to do.
[[ $cores -eq 8 ]] || { echo "expected 8 cores, got $cores"; fail=1; }

# `free -g` floors, and a 16 GB box reports 15 after firmware takes its share.
[[ $mem_gb -ge 15 ]] || { echo "expected >= 15G usable, got ${mem_gb}G"; fail=1; }

if [[ $fail -ne 0 ]]; then
	echo
	echo "FAIL: SSH works, but the box is not the one that was asked for."
	exit 1
fi

echo
echo "PASS: ssh login works, and the box is $arch / $cores cores / ${mem_gb}G"
