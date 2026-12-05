#!/usr/bin/env bash
# Risolve la provenienza (before/after/source) della run di fast-publish-section:
# push, workflow_run di publish-api o dispatch con range esplicito. Estratto dal
# workflow (limite di 64 KiB del parser GitHub); logica e messaggi invariati.
#
# Env: EVENT_NAME, REPO, GH_TOKEN, PUSH_BEFORE, PUSH_AFTER, WORKFLOW_RUN_ID,
#   WORKFLOW_RUN_HEAD_SHA, WORKFLOW_RUN_EVENT, WORKFLOW_RUN_DISPLAY_TITLE,
#   DISPATCH_PUSH_BEFORE, DISPATCH_PUSH_AFTER, SOURCE_COMMIT_INPUT,
#   SOURCE_MAIN_COMMIT_INPUT. Scrive before/after/source su $GITHUB_OUTPUT.
# Gira dalla radice del checkout pinned (usa scripts/ci/resolve-workflow-run-push-range.mjs
# e `git rev-parse HEAD` di quel checkout), ma lo script arriva dalla revisione
# del workflow (.replay-dispatcher-source).
set -euo pipefail
parse_range() {
  while IFS='=' read -r key value; do
    case "$key" in
      before) before="$value" ;;
      after) after="$value" ;;
      source) range_source="$value" ;;
    esac
  done <<< "$1"
}
before="${PUSH_BEFORE:-}"
after="${PUSH_AFTER:-}"
if [ "$EVENT_NAME" = 'workflow_run' ]; then
  if [ -z "${WORKFLOW_RUN_HEAD_SHA:-}" ] || ! [[ "$WORKFLOW_RUN_HEAD_SHA" =~ ^[a-f0-9]{40}$ ]]; then
    echo "::error::workflow_run head SHA non valido"
    exit 1
  fi
  if [ "$WORKFLOW_RUN_EVENT" = 'push' ]; then
    range_output="$(
      REPO="$REPO" \
      WORKFLOW_RUN_HEAD_SHA="$WORKFLOW_RUN_HEAD_SHA" \
      WORKFLOW_RUN_ID="$WORKFLOW_RUN_ID" \
        node scripts/ci/resolve-workflow-run-push-range.mjs
    )"
    before=''
    after=''
    range_source=''
    parse_range "$range_output"
    if [ "$after" != "$WORKFLOW_RUN_HEAD_SHA" ]; then
      echo "::error::resolver della push ha restituito una HEAD inattesa: $after"
      exit 1
    fi
    echo "::notice::range push originaria risolta via $range_source: $before -> $after"
  elif [ "$WORKFLOW_RUN_EVENT" = 'workflow_dispatch' ]; then
    range_output="$(WORKFLOW_RUN_DISPLAY_TITLE="$WORKFLOW_RUN_DISPLAY_TITLE" \
      node scripts/ci/resolve-workflow-run-push-range.mjs --fast-publish-range)" || {
      range_output=''
    }
    if [ -n "$range_output" ]; then
      range_source=''
      parse_range "$range_output"
      if [ "$range_source" != 'fast-publish-range-title' ] \
        && [ "$after" != "$WORKFLOW_RUN_HEAD_SHA" ]; then
        echo '::error::range Fast Publish nel titolo non coincide con la HEAD del workflow_run API'
        exit 1
      fi
      echo "::notice::range Fast Publish originario risolto dal titolo: $before -> $after"
    fi
  elif [ "$WORKFLOW_RUN_EVENT" != 'schedule' ] && [ "$WORKFLOW_RUN_EVENT" != 'workflow_dispatch' ]; then
    echo "::error::workflow_run event non supportato: $WORKFLOW_RUN_EVENT"
    exit 1
  fi
elif [ "$EVENT_NAME" = 'push' ]; then
  range_source='push-event'
elif [ "$EVENT_NAME" = 'workflow_dispatch' ]; then
  if [ -n "${SOURCE_COMMIT_INPUT:-}" ] && ! [[ "$SOURCE_COMMIT_INPUT" =~ ^[a-f0-9]{40}$ ]]; then
    echo "::error::source_commit richiede una SHA completa"
    exit 1
  fi
  if [ -n "${SOURCE_COMMIT_INPUT:-}" ]; then
    if [ -z "${SOURCE_MAIN_COMMIT_INPUT:-}" ] || ! [[ "$SOURCE_MAIN_COMMIT_INPUT" =~ ^[a-f0-9]{40}$ ]]; then
      echo "::error::source_main_commit e' obbligatorio e richiede una SHA completa quando source_commit e' valorizzato"
      exit 1
    fi
    if [ "$SOURCE_COMMIT_INPUT" != "$SOURCE_MAIN_COMMIT_INPUT" ]; then
      echo "::error::source_commit deve coincidere con source_main_commit nel replay bounded"
      exit 1
    fi
    if [ "$(git rev-parse HEAD)" != "$SOURCE_COMMIT_INPUT" ]; then
      echo "::error::checkout non coincide con source_commit"
      exit 1
    fi
  fi
  dispatch_before="${DISPATCH_PUSH_BEFORE:-}"
  dispatch_after="${DISPATCH_PUSH_AFTER:-}"
  if [ -n "$dispatch_before" ] || [ -n "$dispatch_after" ]; then
    if [ -z "$dispatch_before" ] || [ -z "$dispatch_after" ] \
      || ! [[ "$dispatch_before" =~ ^[a-f0-9]{40}$ ]] \
      || ! [[ "$dispatch_after" =~ ^[a-f0-9]{40}$ ]]; then
      echo "::error::push_before/push_after richiedono una provenienza completa di SHA"
      exit 1
    fi
    before="$dispatch_before"
    after="$dispatch_after"
    range_source='dispatch-input'
  fi
fi
{
  echo "before=$before"
  echo "after=$after"
  echo "source=${range_source:-}"
} >> "$GITHUB_OUTPUT"
