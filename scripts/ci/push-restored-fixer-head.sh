#!/usr/bin/env bash
# Only a runner-owned snapshot of this step receives CORPUS_RUNTIME_PAT.
set -euo pipefail

repo=consolatoliechtenstein-art/frontaliere-articles
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ ! "${ISSUE:-}" =~ ^[1-9][0-9]*$ || -z "${CORPUS_RUNTIME_PAT:-}" ]] ||
  [[ "${CORPUS_ROUTING_NODE:-}" != /* || ! -x "$CORPUS_ROUTING_NODE" ]] ||
  ! "$CORPUS_ROUTING_NODE" "$root/ci/run-corpus-routing-with-pat.mjs" --verify-fixer-context; then
  echo "::error::No authorized credential for the restored corpus fixer branch."
  exit 1
fi

/bin/bash "$root/lib/clear-checkout-git-credentials.sh"

# Git receives the credential from stdin/stdout of its helper, never in its
# remote, config value or command line. Disable hooks and redirects on push.
# shellcheck disable=SC2016 # Git expands the credential only in its helper.
credential='!f() {
  [ "$1" = get ] || return 0
  protocol= host= path=
  while IFS= read -r field && [ -n "$field" ]; do
    case "$field" in
      protocol=*) protocol=${field#protocol=} ;;
      host=*) host=${field#host=} ;;
      path=*) path=${field#path=} ;;
    esac
  done
  [ "$protocol/$host/$path" = "https/github.com/consolatoliechtenstein-art/frontaliere-articles.git" ] || return 0
  printf "username=x-access-token\npassword=%s\n" "$CORPUS_RUNTIME_PAT"
}; f'
GIT_TERMINAL_PROMPT=0 /usr/bin/git \
  -c core.hooksPath=/dev/null \
  -c http.followRedirects=false \
  -c credential.helper= \
  -c credential.useHttpPath=true \
  -c "credential.helper=$credential" \
  push "https://github.com/$repo.git" "HEAD:refs/heads/fix/issue-$ISSUE"
