#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
ln -sf ../../scripts/git-hooks/pre-push .git/hooks/pre-push
echo "pre-push hook installed"
