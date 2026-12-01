#!/usr/bin/env bash

corpus_use_owner_git_credentials() {
  local index="${GIT_CONFIG_COUNT:-0}"
  local helper='!f() { node "$CORPUS_OWNER_GIT_HELPER" "$1"; }; f'
  CORPUS_OWNER_GIT_HELPER="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)/generator/scripts/lib/corpus-owner-git-credential.mjs"
  export CORPUS_OWNER_GIT_HELPER GIT_TERMINAL_PROMPT=0
  export "GIT_CONFIG_KEY_$index=credential.helper" "GIT_CONFIG_VALUE_$index="
  index=$((index + 1))
  export "GIT_CONFIG_KEY_$index=credential.useHttpPath" "GIT_CONFIG_VALUE_$index=true"
  index=$((index + 1))
  export "GIT_CONFIG_KEY_$index=credential.helper" "GIT_CONFIG_VALUE_$index=$helper"
  export GIT_CONFIG_COUNT="$((index + 1))"
}
