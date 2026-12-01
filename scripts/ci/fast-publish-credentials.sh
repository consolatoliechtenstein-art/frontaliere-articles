#!/usr/bin/env bash
# Credenziali dei job di fast-publish-section.yml, estratte dal workflow per
# restare sotto il limite di dimensione del parser GitHub Actions.
#   prepare  scrive FIREBASE_SERVICE_ACCOUNT_JSON in $RUNNER_TEMP/sa.json ed
#            esporta GOOGLE_APPLICATION_CREDENTIALS per i passi successivi.
#   require  fallisce se dopo il caricamento da Remote Config manca una
#            credenziale R2 o Cloudflare.
set -euo pipefail
case "${1:-}" in
  prepare)
    if [ -z "${FIREBASE_SERVICE_ACCOUNT_JSON:-}" ]; then
      echo '::error::FIREBASE_SERVICE_ACCOUNT_JSON is not set'
      exit 1
    fi
    printf '%s' "$FIREBASE_SERVICE_ACCOUNT_JSON" > "$RUNNER_TEMP/sa.json"
    echo "GOOGLE_APPLICATION_CREDENTIALS=$RUNNER_TEMP/sa.json" >> "$GITHUB_ENV"
    ;;
  require)
    missing=()
    for name in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_S3_ENDPOINT R2_BUCKET CF_API_TOKEN; do
      [ -n "${!name:-}" ] || missing+=("$name")
    done
    if [ "${#missing[@]}" -gt 0 ]; then
      echo "::error::missing after Remote Config load: ${missing[*]}"
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 prepare|require" >&2
    exit 2
    ;;
esac
