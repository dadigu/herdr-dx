#!/bin/sh
# Git hooks for this clone: pre-commit runs scripts/check.sh, commit-msg checks
# for a conventional commit message.
cd "$(dirname "$0")/.." || exit 1
git config core.hooksPath scripts/hooks
echo "hooks on: scripts/check.sh before each commit, conventional commit messages (skip once with git commit --no-verify)"
