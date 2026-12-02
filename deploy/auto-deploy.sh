#!/usr/bin/env bash
# Deploys the live site whenever origin/main has moved. Run from cron every few minutes.
# It does what "Redeploying later" in DEPLOY.md does by hand: pull, install, migrate,
# build, restart. The restart happens only if every earlier step succeeded.
#
#   APP_DIR    the live checkout     (default /opt/sujood-mats)
#   PM2_NAME   the pm2 process name  (default sujood)
#
# A commit whose deploy failed is not retried until a newer commit arrives; the reason is
# in this script's log.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/sujood-mats}"
PM2_NAME="${PM2_NAME:-sujood}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

cd "$APP_DIR"

exec 9>"$APP_DIR/.git/auto-deploy.lock"
flock -n 9 || exit 0

git fetch -q origin main
REMOTE="$(git rev-parse origin/main)"

[ "$(git rev-parse HEAD)" = "$REMOTE" ] && exit 0
[ "$(cat .git/auto-deploy-failed 2>/dev/null || true)" = "$REMOTE" ] && exit 0

fail() {
  echo "$REMOTE" > .git/auto-deploy-failed
  log "DEPLOY FAILED at ${REMOTE:0:7}: $1. The site keeps running the previous build."
  exit 1
}

log "deploying ${REMOTE:0:7}"

# Never overwrite edits someone made by hand on the server.
git diff --quiet && git diff --cached --quiet || fail "the live checkout has uncommitted changes"
git merge -q --ff-only origin/main || fail "main cannot be fast-forwarded"

npm ci --no-audit --no-fund >/dev/null || fail "npm ci"
npm run --silent db:deploy || fail "database migration"
npm run --silent build >/dev/null || fail "build"
pm2 restart "$PM2_NAME" >/dev/null || fail "pm2 restart"

rm -f .git/auto-deploy-failed
log "deployed ${REMOTE:0:7}"
