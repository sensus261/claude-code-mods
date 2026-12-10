#!/usr/bin/env bash
# Watch one GitHub Actions run until it completes, for the Monitor tool (each stdout line is an event).
# Emits: the run URL, each failed step as soon as it fails, and on completion one summary
# (conclusion, queue time, per-step durations). Then exits. Always exits 0; the outcome is in the lines.
#
#   bash watch-gh-run.sh <owner/repo> <run-id>
#   bash watch-gh-run.sh <owner/repo> --sha <sha> [--workflow <path>] [--event <event>]
#
# Defaults: --workflow .github/workflows/tests.yml, --event pull_request. Env: WATCH_INTERVAL (s, 30),
# WATCH_MAX_SECONDS (1680: stops before Monitor's 30 min cap and says to re-arm).
#
# Rules this script exists for (both broke earlier monitors):
# - Never parse JSON from a shell variable with `echo ... | jq`: zsh's echo expands "\n" inside JSON strings
#   (a commit message), jq fails, the loop never sees "completed" and the errors go to stderr, unseen.
#   Every field here comes from `gh api --jq` directly.
# - Find the run by head SHA and workflow path, never by name (run names carry a run-name prefix).
# - Silence is not success: unreadable state, no run found and the deadline each emit a line and exit.
set -u

repo=${1:?usage: watch-gh-run.sh <owner/repo> <run-id> | --sha <sha> [--workflow <path>] [--event <event>]}
shift
run_id="" sha="" workflow=".github/workflows/tests.yml" event="pull_request"
while [ $# -gt 0 ]; do
  case "$1" in
    --sha) sha=$2; shift 2 ;;
    --workflow) workflow=$2; shift 2 ;;
    --event) event=$2; shift 2 ;;
    *) run_id=$1; shift ;;
  esac
done
interval=${WATCH_INTERVAL:-30}
deadline=$(( $(date +%s) + ${WATCH_MAX_SECONDS:-1680} ))
max_bad=5 # consecutive polls with an unreadable state before giving up loudly

if [ -z "$run_id" ]; then
  [ -n "$sha" ] || { echo "ERROR: give a run id or --sha"; exit 0; }
  for _ in $(seq 1 20); do
    run_id=$(gh api "repos/$repo/actions/runs?head_sha=$sha&per_page=50" \
      --jq "[.workflow_runs[] | select(.path == \"$workflow\" and .event == \"$event\")] | sort_by(.id) | last | .id // empty" 2>/dev/null)
    [ -n "$run_id" ] && break
    [ "$(date +%s)" -ge "$deadline" ] && break
    sleep "$interval"
  done
  [ -n "$run_id" ] || { echo "NO RUN: no $workflow ($event) run for ${sha:0:7} after waiting; check the PR is not a draft"; exit 0; }
fi
echo "Watching https://github.com/$repo/actions/runs/$run_id"

seen="" bad=0 last_error=""
while true; do
  if run_state=$(gh api "repos/$repo/actions/runs/$run_id" --jq '.status' 2>&1) && [ -n "$run_state" ]; then
    bad=0
  else
    bad=$((bad + 1)) last_error=$run_state run_state=""
    if [ "$bad" -ge "$max_bad" ]; then
      echo "ERROR: cannot read the run state ($bad polls in a row): ${last_error:0:200}"
      exit 0
    fi
  fi

  # On an HTTP error gh prints the error body to stdout: ignore the output unless the call succeeded.
  failed=$(gh api "repos/$repo/actions/runs/$run_id/jobs?per_page=100" \
    --jq '.jobs[] | .name as $j | .steps[]? | select(.conclusion == "failure") | "FAILED step: \($j) / \(.name)"' 2>/dev/null) || failed=""
  while IFS= read -r line; do
    case "$line" in "FAILED step: "*) ;; *) continue ;; esac
    if ! printf '%s\n' "$seen" | grep -Fxq -- "$line"; then
      echo "$line"
      seen=$(printf '%s\n%s' "$seen" "$line")
    fi
  done <<< "$failed"

  if [ "$run_state" = "completed" ]; then
    gh api "repos/$repo/actions/runs/$run_id" --jq '"Run completed: conclusion=\(.conclusion), attempt \(.run_attempt), \(.html_url)"' 2>&1
    gh api "repos/$repo/actions/runs/$run_id/jobs?per_page=100" --jq '
      def secs(a; b): if a != null and b != null then ((b | fromdate) - (a | fromdate) | tostring) + "s" else "?" end;
      .jobs[] | "job \(.name): \(.conclusion), queued \(secs(.created_at; .started_at)), ran \(secs(.started_at; .completed_at))",
        (.steps[]? | "  \(.name): \(.conclusion) \(secs(.started_at; .completed_at))")' 2>&1 \
      || echo "(could not read job timings)"
    exit 0
  fi

  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "STILL RUNNING: state=${run_state:-unreadable} at the watch deadline; re-arm: bash $0 $repo $run_id"
    exit 0
  fi
  sleep "$interval"
done
