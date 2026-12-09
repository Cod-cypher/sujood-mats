#!/usr/bin/env bash
# Page pipeline, one run. It is a daily check, not a daily page. Each run may:
#
#   1. write one new page, when a backlog topic clears the demand threshold and the
#      overlap checks, at most topics.weeklyCap times in 7 days (config.json);
#   2. propose a refresh of one existing page, at most refresh.weeklyCap times in 7 days.
#
# The two are counted separately. Each opens its own pull request:
#   "New page: ..."  with the label new-page
#   "Refresh: ..."   with the label refresh
# When neither is due, the run logs why and stops.
#
# Runs from cron in a clone of the repo kept only for this job (never the live checkout),
# because it switches branches. See "SEO page pipeline" in deploy/DEPLOY.md.
#
#   SEO_BOT_DIR        the dedicated clone        (default /opt/sujood-seo-bot)
#   SEO_MAX_OPEN_PRS   stop writing new pages when this many wait for review   (default 7)
#
# Needs: git with push access to origin, gh logged in, node/npm, and ANTHROPIC_API_KEY in
# $SEO_BOT_DIR/.env.

set -euo pipefail

BOT_DIR="${SEO_BOT_DIR:-/opt/sujood-seo-bot}"
MAX_OPEN="${SEO_MAX_OPEN_PRS:-7}"
NEW_LABEL="new-page"
REFRESH_LABEL="refresh"
PROPOSAL_LABEL="proposal"
PAUSE_LABEL="seo-paused"
# Pages opened before the labels were renamed still count towards the caps.
OLD_LABEL="seo-daily"
TODAY="$(date -u +%F)"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

cd "$BOT_DIR"

# One run at a time.
exec 9>"$BOT_DIR/.git/seo-daily.lock"
if ! flock -n 9; then
  log "another run is in progress; exiting"
  exit 0
fi

OUT="$(mktemp -d)"
back_to_main() {
  # Leave the clone on main with no leftovers, whatever happened.
  git checkout -q -f main 2>/dev/null || true
  git clean -q -fd src/seo/generated 2>/dev/null || true
  git checkout -q -- src/seo/generated 2>/dev/null || true
}
cleanup() {
  rm -rf "$OUT"
  back_to_main
}
trap cleanup EXIT

git fetch -q --prune origin
git checkout -q -f -B main origin/main
git clean -q -fd src/seo/generated

gh label create "$NEW_LABEL" --description "A new page written by the SEO pipeline" --color 0E8A16 >/dev/null 2>&1 || true
gh label create "$REFRESH_LABEL" --description "A proposed refresh of an existing page" --color 1D76DB >/dev/null 2>&1 || true

# Pull requests of one kind: titles of the open ones, and when the recent ones were opened.
open_titles() { for l in "$@"; do gh pr list --state open --label "$l" --limit 100 --json title --jq '.[].title'; done; }
opened_dates() { for l in "$@"; do gh pr list --state all --label "$l" --limit 50 --json createdAt --jq '.[].createdAt'; done; }

# Commit the one generated file, push it on its own branch and open the pull request.
# $1 = branch prefix, $2 = label, $3 = commit verb. A branch left over from an earlier
# run is replaced, so a second run on the same day cannot be blocked by it.
open_pr() {
  local slug branch url
  slug="$(cat "$OUT/slug.txt")"
  branch="$1/$TODAY-$slug"
  npm run --silent lint
  git checkout -q -B "$branch"
  # A new page or a refresh is one file. A review proposal may remove a page, add a
  # redirect and repoint links in other pages, so everything under these paths is taken.
  git add -A src/seo/generated src/seo/redirects.json
  git -c user.name="Sujood SEO bot" -c user.email="seo-bot@users.noreply.github.com" commit -q -m "$3: $slug"
  git push -q --force origin "$branch"
  url="$(gh pr create --base main --head "$branch" --label "$2" --title "$(cat "$OUT/title.txt")" --body-file "$OUT/body.md")"
  log "opened $url"
  rm -f "$OUT/slug.txt" "$OUT/title.txt" "$OUT/body.md"
  back_to_main
}

# Reinstall dependencies only when the lockfile changed.
LOCK_HASH="$(sha256sum package-lock.json | cut -d' ' -f1)"
if [ ! -d node_modules ] || [ "$(cat .git/seo-lock-hash 2>/dev/null || true)" != "$LOCK_HASH" ]; then
  log "installing dependencies"
  npm ci --no-audit --no-fund >/dev/null
  echo "$LOCK_HASH" > .git/seo-lock-hash
fi

# Backlog, rejected log, refresh log and reports live on the seo-state branch.
npm run --silent seo:state -- pull

OPEN_NEW="$(open_titles "$NEW_LABEL" "$OLD_LABEL")"
NEW_DATES="$(opened_dates "$NEW_LABEL" "$OLD_LABEL")"
OPEN_REFRESH="$(open_titles "$REFRESH_LABEL")"
REFRESH_DATES="$(opened_dates "$REFRESH_LABEL")"

# A pull request the reviewer closed without merging is a rejection. A closed new page:
# the topic is never written again. A closed refresh: the page is left alone for the
# refresh cooldown, as if it had been refreshed.
if gh pr list --state closed --limit 200 --json number,title,body,mergedAt,closedAt,labels > "$OUT/closed.json"; then
  npm run --silent seo:declined -- "$OUT/closed.json" || log "closed pull requests could not be recorded"
else
  log "closed pull requests could not be read"
fi

# Search data refreshes itself once a week; the backlog is rebuilt from it every run.
npm run --silent seo:research || log "search research failed; using the data already collected"
SEO_AVOID="$OPEN_NEW" npm run --silent seo:topics > "$OUT/backlog.txt" || { log "building the backlog failed"; cat "$OUT/backlog.txt"; exit 1; }

# The performance review can pause writing by opening an issue labelled seo-paused.
# Nothing is written while one is open; closing it resumes.
PAUSED="$(gh issue list --state open --label "$PAUSE_LABEL" --limit 1 --json number --jq '.[0].number // empty' 2>/dev/null || true)"

# ---- 1. A new page ---------------------------------------------------------------------
OPEN_COUNT="$(printf '%s' "$OPEN_NEW" | grep -c . || true)"
if [ -n "$PAUSED" ]; then
  log "new page: writing is paused by issue #$PAUSED; close it to resume"
elif [ "$OPEN_COUNT" -ge "$MAX_OPEN" ]; then
  log "new page: $OPEN_COUNT pages are waiting for review (limit $MAX_OPEN); not writing another"
elif printf '%s\n' "$NEW_DATES" | grep -q "^$TODAY"; then
  log "new page: one was already opened today"
else
  log "new page: choosing a topic and writing"
  set +e
  SEO_AVOID="$OPEN_NEW" SEO_RECENT_PR_DATES="$NEW_DATES" npm run --silent seo:generate -- --out-dir "$OUT"
  STATUS=$?
  set -e
  case "$STATUS" in
    0) open_pr "new-page" "$NEW_LABEL" "Add generated guide" ;;
    3) log "new page: failed the quality gate twice; logged as rejected, no pull request" ;;
    4) log "new page: nothing written this run (reason above)" ;;
    *) log "new page: the generator failed with status $STATUS" ;;
  esac
  back_to_main
  npm run --silent seo:state -- push "Pipeline run $TODAY: new page step"
fi

# ---- 2. A refresh of an existing page --------------------------------------------------
if [ -n "$PAUSED" ]; then
  log "refresh: writing is paused by issue #$PAUSED; close it to resume"
elif printf '%s\n' "$REFRESH_DATES" | grep -q "^$TODAY"; then
  log "refresh: one was already opened today"
else
  log "refresh: looking for a page that is due"
  set +e
  SEO_RECENT_REFRESH_DATES="$REFRESH_DATES" SEO_OPEN_REFRESH_TITLES="$OPEN_REFRESH" npm run --silent seo:refresh -- --out-dir "$OUT"
  STATUS=$?
  set -e
  case "$STATUS" in
    0) open_pr "refresh" "$REFRESH_LABEL" "Refresh page" ;;
    3) log "refresh: failed the quality gate twice; logged, no pull request" ;;
    4) log "refresh: nothing proposed this run (reason above)" ;;
    *) log "refresh: failed with status $STATUS" ;;
  esac
  back_to_main
  npm run --silent seo:state -- push "Pipeline run $TODAY: refresh step"
fi

# ---- 3. Performance review -------------------------------------------------------------
# Runs when the last review is at least review.everyDays old. It writes a report to the
# state branch, opens proposal pull requests (never changes a page itself), hands refresh
# candidates to step 2 of later runs, and may pause writing.
set +e
npm run --silent seo:review -- --out-dir "$OUT" > "$OUT/review.txt"
STATUS=$?
set -e
case "$STATUS" in
  0)
    log "review: done; report saved on the seo-state branch under reports/"
    COUNT="$(cat "$OUT/proposal-count.txt" 2>/dev/null || echo 0)"
    gh label create "$PROPOSAL_LABEL" --description "A change proposed by the performance review" --color D93F0B >/dev/null 2>&1 || true
    i=0
    while [ "$i" -lt "$COUNT" ]; do
      if npm run --silent seo:review -- --apply "$i" --out-dir "$OUT"; then
        open_pr "proposal" "$PROPOSAL_LABEL" "Review proposal"
      else
        log "review: proposal $i could not be prepared"
        back_to_main
      fi
      i=$((i + 1))
    done
    if [ -f "$OUT/pause.md" ] && [ -z "$PAUSED" ]; then
      gh label create "$PAUSE_LABEL" --description "Open = the SEO pipeline writes nothing" --color B60205 >/dev/null 2>&1 || true
      # Needs a token that may write issues. If it cannot, say so loudly and carry on:
      # the review report on the state branch still records the reason.
      if URL="$(gh issue create --title "SEO pipeline paused: the performance review needs a look" --label "$PAUSE_LABEL" --body-file "$OUT/pause.md" 2>&1)"; then
        log "review: writing is now paused; see $URL"
      else
        log "review: A PAUSE WAS CALLED FOR BUT THE ISSUE COULD NOT BE OPENED ($URL). Give the GitHub token 'Issues: read and write'. Writing continues until then."
      fi
    fi
    npm run --silent seo:state -- push "Pipeline run $TODAY: performance review"
    ;;
  4) log "review: not due yet" ;;
  *) log "review: failed with status $STATUS"; cat "$OUT/review.txt" ;;
esac

log "run finished"
