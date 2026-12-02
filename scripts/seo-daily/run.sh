#!/usr/bin/env bash
# Page pipeline, one run: decide whether a page should be written and, if so, write it
# and open a pull request.
#
# The run is a daily check, not a daily page. A page is written only when a backlog topic
# clears the demand threshold and passes the overlap checks, and at most as many times a
# week as config.json allows (topics.weeklyCap). Otherwise the run logs why and stops.
#
# Runs from cron in a clone of the repo kept only for this job (never the live checkout),
# because it switches branches. See "Daily SEO page" in deploy/DEPLOY.md.
#
#   SEO_BOT_DIR        the dedicated clone        (default /opt/sujood-seo-bot)
#   SEO_MAX_OPEN_PRS   stop when this many pages wait for review   (default 7)
#
# Needs: git with push access to origin, gh logged in, node/npm, and ANTHROPIC_API_KEY in
# $SEO_BOT_DIR/.env.

set -euo pipefail

BOT_DIR="${SEO_BOT_DIR:-/opt/sujood-seo-bot}"
MAX_OPEN="${SEO_MAX_OPEN_PRS:-7}"
LABEL="seo-daily"
TODAY="$(date -u +%F)"
BRANCH="seo/$TODAY"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

cd "$BOT_DIR"

# One run at a time.
exec 9>"$BOT_DIR/.git/seo-daily.lock"
if ! flock -n 9; then
  log "another run is in progress; exiting"
  exit 0
fi

OUT="$(mktemp -d)"
cleanup() {
  rm -rf "$OUT"
  # Leave the clone on main with no leftovers, whatever happened.
  git checkout -q -f main 2>/dev/null || true
  git clean -q -fd src/seo/generated 2>/dev/null || true
}
trap cleanup EXIT

git fetch -q --prune origin
git checkout -q -f -B main origin/main
git clean -q -fd src/seo/generated

if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
  log "branch $BRANCH already exists; today's page was already written"
  exit 0
fi

gh label create "$LABEL" --description "Page written by the SEO pipeline" --color 0E8A16 >/dev/null 2>&1 || true

OPEN_TITLES="$(gh pr list --state open --label "$LABEL" --limit 100 --json title --jq '.[].title')"
OPEN_COUNT="$(printf '%s' "$OPEN_TITLES" | grep -c . || true)"
if [ "$OPEN_COUNT" -ge "$MAX_OPEN" ]; then
  log "$OPEN_COUNT pages are waiting for review (limit $MAX_OPEN); not writing another"
  exit 0
fi
# When each recent page was opened, for the weekly cap.
RECENT_PR_DATES="$(gh pr list --state all --label "$LABEL" --limit 50 --json createdAt --jq '.[].createdAt')"

# Reinstall dependencies only when the lockfile changed.
LOCK_HASH="$(sha256sum package-lock.json | cut -d' ' -f1)"
if [ ! -d node_modules ] || [ "$(cat .git/seo-lock-hash 2>/dev/null || true)" != "$LOCK_HASH" ]; then
  log "installing dependencies"
  npm ci --no-audit --no-fund >/dev/null
  echo "$LOCK_HASH" > .git/seo-lock-hash
fi

# Backlog, rejected log and reports live on the seo-state branch.
npm run --silent seo:state -- pull

# Search data refreshes itself once a week; the backlog is rebuilt from it every run.
npm run --silent seo:research || log "search research failed; using the data already collected"
SEO_AVOID="$OPEN_TITLES" npm run --silent seo:topics | tail -n +2 > "$OUT/backlog.txt" || { log "building the backlog failed"; cat "$OUT/backlog.txt"; exit 1; }

git checkout -q -b "$BRANCH"

log "choosing a topic and writing the page"
set +e
SEO_AVOID="$OPEN_TITLES" SEO_RECENT_PR_DATES="$RECENT_PR_DATES" npm run --silent seo:generate -- --out-dir "$OUT"
STATUS=$?
set -e

# Whatever happened, the backlog and the rejected log record it.
npm run --silent seo:state -- push "Pipeline run $TODAY"

case "$STATUS" in
  0) ;;
  3) log "the page failed the quality gate twice; logged as rejected, no pull request"; exit 0 ;;
  4) log "no page written this run (reason above)"; exit 0 ;;
  *) log "the generator failed with status $STATUS"; exit "$STATUS" ;;
esac

npm run --silent lint

SLUG="$(cat "$OUT/slug.txt")"
git add "src/seo/generated/$SLUG.json"
git -c user.name="Sujood SEO bot" -c user.email="seo-bot@users.noreply.github.com" \
  commit -q -m "Add generated guide: $SLUG"
git push -q origin "$BRANCH"

URL="$(gh pr create --base main --head "$BRANCH" --label "$LABEL" \
  --title "$(cat "$OUT/title.txt")" --body-file "$OUT/body.md")"
log "opened $URL"
