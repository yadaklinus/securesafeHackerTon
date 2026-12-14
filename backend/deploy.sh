#!/usr/bin/env bash
set -Eeuo pipefail

BACKEND_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(git -C "$BACKEND_DIR" rev-parse --show-toplevel)"
DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
LOCK_FILE="${TMPDIR:-/tmp}/secureship-backend-deploy.lock"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "Another SecureShip backend deployment is already running." >&2
  exit 1
fi

cd "$REPO_DIR"
CURRENT_BRANCH="$(git branch --show-current)"
if [[ "$CURRENT_BRANCH" != "$DEPLOY_BRANCH" ]]; then
  echo "Expected checkout branch '$DEPLOY_BRANCH', found '$CURRENT_BRANCH'." >&2
  exit 1
fi

git fetch origin "$DEPLOY_BRANCH"
git pull --ff-only origin "$DEPLOY_BRANCH"

cd "$BACKEND_DIR"
npm ci --include=dev
npm run build
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save

for attempt in {1..20}; do
  if curl --fail --silent http://127.0.0.1:3140/health >/dev/null; then
    echo "SecureShip backend is healthy."
    exit 0
  fi
  sleep 2
done

pm2 logs secureship-backend --lines 80 --nostream || true
echo "SecureShip backend did not become healthy on port 3140." >&2
exit 1
