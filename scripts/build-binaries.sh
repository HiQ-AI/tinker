#!/usr/bin/env bash
# Complete native bundles; official pinned Bun is supplied by the builder.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node scripts/build-native.mjs "$@"
