#!/usr/bin/env bash
# Accoda la recovery della sezione dopo un readiness-timeout oppure una
# release API avanzata e verificata. Il listener API-only non riprende i
# push attribuiti a Fast Publish.
set -euo pipefail

: "${SECTION:?SECTION is required}"
: "${REPOSITORY:?REPOSITORY is required}"
: "${API_COMMIT:?API_COMMIT is required}"
[[ "$SECTION" =~ ^canton-[a-z0-9-]+$ ]] || { echo "::error::sezione non valida: $SECTION"; exit 1; }
[[ "$API_COMMIT" =~ ^[a-f0-9]{40}$ ]] || { echo "::error::commit API atteso non valido: $API_COMMIT"; exit 1; }

# Generazione della recovery: la run originaria e' la 0, ogni recovery ha il
# prefisso `readiness-recovery-g<N>-`. Tetto a 3: una coda che non si smaltisce
# non produce una catena infinita di dispatch (ogni giro attende al massimo 25 minuti fuori slot piu' 10 sotto slot).
max_generation=3
generation=0
if [[ "${PARENT_NONCE:-}" =~ ^readiness-recovery-g([0-9]+)- ]]; then
  generation="${BASH_REMATCH[1]}"
fi
next=$((generation + 1))
if [ "$next" -gt "$max_generation" ]; then
  echo "::warning::limite raggiunto alla generazione $generation: nessuna ulteriore recovery per $SECTION; la riprende il reconciler"
  exit 0
fi

if [ -z "${GH_TOKEN:-}" ]; then
  echo '::error::GH_TOKEN non disponibile: impossibile accodare la recovery'
  exit 1
fi

source_args=()
recovery_kind=readiness-timeout
nonce_variant=''
dispatch_async=false
if [ -n "${ADVANCE_FROM:-}" ] || [ -n "${RENDER_SOURCE:-}" ]; then
  # The failed renderer supplies a candidate only. Prove a strict API
  # advance, with both the rendered source and new release on current main.
  if ! [[ "${ADVANCE_FROM:-}" =~ ^[a-f0-9]{40}$ && "${RENDER_SOURCE:-}" =~ ^[a-f0-9]{40}$ ]] \
    || [ "$API_COMMIT" = "$ADVANCE_FROM" ]; then
    echo '::error::recovery API: revisioni candidate non valide o API invariata'
    exit 1
  fi
  PUSH_BEFORE='' FETCH_MAIN=true bash scripts/ci/fetch-push-base-if-missing.sh
  main="$(git rev-parse refs/remotes/origin/main)"
  if ! [[ "$main" =~ ^[a-f0-9]{40}$ ]] \
    || ! git merge-base --is-ancestor "$ADVANCE_FROM" "$API_COMMIT" \
    || ! git merge-base --is-ancestor "$RENDER_SOURCE" "$API_COMMIT" \
    || ! git merge-base --is-ancestor "$API_COMMIT" "$main"; then
    echo '::error::recovery API: ascendenza non verificata, nessun dispatch'
    exit 1
  fi
  if [ "${TARGET_CLEANUP:-false}" != 'true' ]; then
    # This workflow can replace a pending finalize for the same section.
    # Render the whole section so any articles in that pending target survive.
    TARGET_IDS_JSON='[]'
    TARGET_BOOTSTRAP=true
  elif [ "$API_COMMIT" != "$main" ]; then
    echo '::error::recovery API: la pulizia richiede il rilascio sulla HEAD corrente'
    exit 1
  elif ! git show "$main:generator/data/canton-sections.json" | jq -e --arg section "$SECTION" '
    [.cantons[] | select(.section == $section)] | length == 1 and .[0].enabled == false
  ' >/dev/null; then
    echo "::error::recovery API: disattivazione di $SECTION non confermata sulla HEAD corrente, nessun cleanup accodato"
    exit 1
  fi
  recovery_kind='API advance'
  nonce_variant='api-'
  dispatch_async=true
  source_args=(-f "source_commit=$API_COMMIT" -f "source_main_commit=$API_COMMIT")
fi

nonce="readiness-recovery-g${next}-${nonce_variant}${GITHUB_RUN_ID:-0}-${SECTION}"
title="cover-publish-section / ${SECTION} / nonce=${nonce}"
# Il figlio non può acquisire lo slot della sezione finché il job corrente
# non termina. Per l'avanzamento API basta l'accettazione del dispatch.
REPLAY_DISPATCH_ASYNC="$dispatch_async" bash scripts/ci/dispatch-fast-publish-replay.sh "$REPOSITORY" "$title" --ref main \
  -f "section=$SECTION" \
  -f "article_ids=${TARGET_IDS_JSON:-[]}" \
  -f "missing_page_paths=${TARGET_MISSING_PAGE_PATHS_JSON:-[]}" \
  -f "known_missing_page_paths=${TARGET_KNOWN_MISSING_PAGE_PATHS_JSON:-[]}" \
  -f "bootstrap=${TARGET_BOOTSTRAP:-false}" \
  -f "remove_stale_canton_rss_feeds=${TARGET_REMOVE_STALE:-false}" \
  -f "cleanup_inactive_surface=${TARGET_CLEANUP:-false}" \
  -f 'dry_run=false' \
  -f 'replay_api_after_publish=false' \
  -f 'coordinated_recovery=false' \
  -f "api_release_commit=$API_COMMIT" \
  -f "dispatch_nonce=$nonce" \
  "${source_args[@]}"
echo "::notice::recovery $recovery_kind per $SECTION accodata (generazione $next, release API $API_COMMIT)"
printf -- '- Recovery di %s accodata o già presente con nonce %s, commit API %s.\n' \
  "$SECTION" "$nonce" "$API_COMMIT" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
