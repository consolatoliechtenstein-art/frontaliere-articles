#!/usr/bin/env bash
# retry-cmd.sh — ritenta un comando QUALUNQUE. Fratello generico di
# `scripts/lib/npm-ci-retry.sh`, che copre solo `npm ci`.
#
#   run: bash scripts/ci/retry-cmd.sh npx -y tsx@4.23.15 scripts/build-api.mjs
#   run: bash scripts/ci/retry-cmd.sh npm install --no-save esbuild@0.28.2
#
# ── Perche' esiste, dato che npm-ci-retry.sh esiste gia' (issue #98) ─────────
#
# La PR #91 ha messo il retry sui 9 punti con `npm ci` letterale. Restano
# scoperti i punti che `npm ci` non sono, e il piu' caro e' in questo file:
#
#   .github/workflows/publish-api.yml → npx -y tsx@4.23.15 scripts/build-api.mjs
#
# `npx -y` scarica tsx dal registro a ogni run. Li' un ETIMEDOUT non costa un
# articolo: costa la pubblicazione dell'INTERA superficie dati — manifest,
# articles.json, slugs.json, le due sitemap blog, i dieci feed RSS, il ticker.
#
# MISURATO (2026-08-09): `publish-api.yml` ha 40 run su 40 riuscite, quindi il
# rischio non e' ancora materializzato. E' l'unico punto in cui un blip di rete
# costa la superficie pubblica invece di un articolo, ed e' per questo che vale
# la pena coprirlo prima e non dopo.
#
# ── La retry NON e' sempre corretta: e' il CHIAMANTE a doverlo sapere ────────
#
# `npm-ci-retry.sh` puo' ritentare alla cieca per una ragione precisa e scritta:
# `npm ci` cancella `node_modules` da solo prima di ogni run, quindi un
# tentativo interrotto non lascia stato che avveleni il successivo. Non varrebbe
# per `npm install`, che muta il lockfile.
#
# Questo wrapper e' generico e quella garanzia NON puo' darla. Ogni call-site
# deve giustificare la propria idempotenza:
#
#   - `npx -y tsx@4.23.15 scripts/build-api.mjs` — build-api.mjs fa
#     `fs.rmSync(OUT, { recursive: true, force: true })` sulla propria cartella
#     di output alla riga 71, prima di scrivere qualunque cosa. E' esattamente
#     la proprieta' che rende sicuro ritentare `npm ci`: un tentativo a meta'
#     non puo' lasciare un `dist/api/` misto. VERIFICATO leggendo il sorgente,
#     non dedotto.
#   - `npm install ... esbuild@<pin>` in una directory usa-e-getta sotto
#     RUNNER_TEMP, che nessun altro step legge o scrive.
#   - `npx -y tsx@4.23.15 --test 'host/tests/*.test.mjs'` in generator-ci.yml — i due
#     test del SiteShellContract sono di sola lettura: leggono
#     `host/shell-contract-fingerprint.json` e
#     `host/tests/shell-contract-functions.golden.json`, importano
#     `host/siteShellBootstrap.ts` e asseriscono. L'unico ramo che scrive e'
#     `--record` in shell-contract-functions.test.mjs, che richiede il flag
#     esplicito e qui non viene passato; il `new WriteCollector(...)` della
#     probe punta a `/tmp/nonexistent-probe` e non viene mai flushato.
#     VERIFICATO leggendo i due sorgenti. Un tentativo interrotto non lascia
#     stato che il successivo possa leggere.
#   - `npx -y tsx@4.23.15 scripts/publish-section-pages.mjs` nel loop live di
#     `fast-publish-section.yml` (2 tentativi per ogni HEAD) — il render riusa
#     lo stesso scratch e gli upload R2 sono PUT sulle stesse chiavi.
#     `publish-section-pages.mjs` verifica `EXPECTED_MAIN_HEAD` prima degli
#     upload; dopo l'ultimo tentativo fallito il workflow ricontrolla main e
#     rifà il checkout solo se è avanzata. VERIFICATO nel publisher e nel loop.
#
# Se aggiungi un call-site, scrivi qui perche' ritentarlo e' sicuro. Un wrapper
# di retry applicato a un comando non idempotente non ripara un guasto: ne
# fabbrica uno nuovo e piu' difficile da leggere.
#
# ── Cosa NON fa ─────────────────────────────────────────────────────────────
#
# Non trasforma un guasto vero in un successo. Esaurite le attempt esce 1 —
# quello e' il punto: un wrapper che ingoia un fallimento reale e' peggio di
# nessun wrapper. E non elimina la dipendenza dalla rete, la accorcia soltanto;
# la mitigazione strutturale e' la cache npm (`cache: 'npm'` sul setup-node) e,
# per il classe di guasto fuori registro, le chiavi in `.npmrc`.
set -euo pipefail

RETRY_CMD_ACTIVE_PGID=''
RETRY_CMD_SIGNAL=''

_retry_cmd_signal_handler() {
  local signal="$1"
  if [[ -z "$RETRY_CMD_SIGNAL" ]]; then RETRY_CMD_SIGNAL="$signal"; fi
  if [[ -n "$RETRY_CMD_ACTIVE_PGID" ]]; then
    # `retry_cmd` enables Bash job control while the command runs, making its
    # PID the leader of a process group. Forwarding to that group reaches npx
    # and its Node child without signalling the workflow shell itself.
    kill -s "$signal" -- "-$RETRY_CMD_ACTIVE_PGID" 2>/dev/null || true
    return
  fi
  if [ "$signal" = 'INT' ]; then
    exit 130
  fi
  exit 143
}

# When sourced by a workflow, this shell is the signal entry point. Keep the
# same implementation for direct `bash retry-cmd.sh ...` callers and the
# workflow's long-lived freshness loop.
trap '_retry_cmd_signal_handler INT' INT
trap '_retry_cmd_signal_handler TERM' TERM

retry_cmd() {
  local attempts="${RETRY_CMD_ATTEMPTS:-3}"
  local backoff_step="${RETRY_CMD_BACKOFF:-10}"
  local attempt=1
  local command_pid
  local command_status
  local monitor_was_enabled=0

  # Stessi default di scripts/lib/npm-ci-retry.sh (3 tentativi, backoff
  # lineare da 10s). `generator/tests/retry-cmd.test.mjs` verifica che i due
  # non divergano.
  if [[ "$-" == *m* ]]; then monitor_was_enabled=1; fi

  # Un wrapper senza comando eseguirebbe `"$@"` vuoto, che in bash e' un no-op
  # con stato 0: il modo piu' economico di scrivere un falso verde.
  if [ "$#" -eq 0 ]; then
    echo "::error::retry-cmd.sh chiamato senza comando da eseguire. Uscita 2: senza questa guardia sarebbe un successo silenzioso." >&2
    return 2
  fi

  RETRY_CMD_SIGNAL=''
  while true; do
    if [ -n "$RETRY_CMD_SIGNAL" ]; then
      if [ "$RETRY_CMD_SIGNAL" = 'INT' ]; then return 130; fi
      return 143
    fi

    # Job control gives the command a process group of its own. GHA signals
    # the workflow Bash; its trap relays cancellation to this group and waits
    # until the command tree has exited before the publisher can release a
    # held image lease.
    set -m
    "$@" &
    command_pid=$!
    RETRY_CMD_ACTIVE_PGID="$command_pid"

    if wait "$command_pid"; then
      command_status=0
    else
      command_status=$?
    fi

    if [ -n "$RETRY_CMD_SIGNAL" ]; then
      # The npx/tsx leader may exit before the publisher Node child finishes
      # its lease cleanup. Waiting only for the direct child would let the
      # workflow step return while that writer is still alive. Drain the
      # entire isolated process group before allowing retry/step completion.
      while kill -0 -- "-$command_pid" 2>/dev/null; do sleep 0.05; done
      wait "$command_pid" 2>/dev/null || true
      RETRY_CMD_ACTIVE_PGID=''
      if [ "$monitor_was_enabled" -eq 0 ]; then set +m; fi
      if [ "$RETRY_CMD_SIGNAL" = 'INT' ]; then return 130; fi
      return 143
    fi

    RETRY_CMD_ACTIVE_PGID=''
    if [ "$monitor_was_enabled" -eq 0 ]; then set +m; fi
    if [ "$command_status" -eq 0 ]; then
      if [ "$attempt" -gt 1 ]; then
        echo "retry-cmd: '$1' riuscito al tentativo $attempt/$attempts"
      fi
      return 0
    fi

    if [ "$attempt" -ge "$attempts" ]; then
      echo "::error::retry-cmd: '$*' fallito dopo $attempts tentativi. Se il log mostra ETIMEDOUT/ENETUNREACH verso il registro npm e' un blip di rete e un re-run di solito basta; se mostra un errore del comando, il retry ha solo confermato che e' deterministico."
      return 1
    fi

    local delay=$(( attempt * backoff_step ))
    echo "::warning::retry-cmd: '$1' fallito (tentativo $attempt/$attempts) — riprovo fra ${delay}s"
    sleep "$delay"
    attempt=$(( attempt + 1 ))
  done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  retry_cmd "$@"
fi
