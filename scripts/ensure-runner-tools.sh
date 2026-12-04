#!/usr/bin/env bash
set -euo pipefail
missing=()
for tool in python3 unzip; do command -v "$tool" >/dev/null 2>&1 || missing+=("$tool"); done
if [ "${#missing[@]}" -gt 0 ]; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq "${missing[@]}"
fi
if ! command -v aws >/dev/null 2>&1; then
  work=$(mktemp -d)
  curl -fsSL https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o "$work/awscliv2.zip"
  unzip -q "$work/awscliv2.zip" -d "$work"
  sudo "$work/aws/install"
  rm -rf "$work"
fi
aws --version
