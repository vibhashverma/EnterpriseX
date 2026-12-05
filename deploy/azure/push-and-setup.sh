#!/usr/bin/env bash
# Run from the repository root on the developer PC (Git Bash). Ships the committed code to the VM, starts the setup script
# there and waits for it. Usage: bash deploy/azure/push-and-setup.sh <public-dns-name> [ssh-key]
set -euo pipefail
host="${1:?public dns name}"
key="${2:-$HOME/.ssh/enterprisex_azure}"
remote="erpadmin@$host"
tmp=$(mktemp -d)
git -c core.autocrlf=false archive --format=tar.gz -o "$tmp/app.tar.gz" HEAD -- . ':(exclude)videos' ':(exclude)evidence' ':(exclude)reports'
scp -q -i "$key" "$tmp/app.tar.gz" "$remote:/tmp/enterprisex.tar.gz"
ssh -i "$key" -o ServerAliveInterval=30 "$remote" "tar -xzf /tmp/enterprisex.tar.gz -C /opt/enterprisex && cd /opt/enterprisex && \
  sg docker -c 'bash deploy/azure/setup-on-vm.sh $host' > setup.log 2>&1; rc=\$?; grep -E '^==|ERROR|error:' setup.log | cut -c1-220 | tail -30; echo '--- tail'; tail -15 setup.log | cut -c1-220; echo EXIT:\$rc"
