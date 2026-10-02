/**
 * Esercita il consumer reale del marker pending con un fake `gh`.
 * Le tabelle verificano la transazione, non solo le stringhe YAML: write
 * capability, provenance, guard SHA/ref, budget condiviso e convergenza al
 * secondo run.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const HELPER = new URL('../../scripts/ci/recycle-stale-prs-transaction.mjs', import.meta.url);
const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const FAKE_GH = String.raw`#!/bin/sh
set -eu
log="\${FAKE_LOG:?}"
token_log="\${FAKE_TOKEN_LOG:?}"
state="\${FAKE_STATE:?}"
comment_file="\${FAKE_COMMENT:?}"
pr_comment_file="\${FAKE_PR_COMMENT:?}"
printf '%s\n' "$*" >>"$log"
printf '%s %s\n' "\${GH_TOKEN:-}" "$*" >>"$token_log"
get_state() {
  awk -F= -v key="$1" '$1 == key { print substr($0, index($0, "=") + 1); exit }' "$state"
}
set_state() {
  key="$1"; value="$2"; tmp="$state.tmp"
  awk -F= -v key="$key" -v value="$value" '$1 == key { print key "=" value; found=1; next } { print } END { if (!found) print key "=" value }' "$state" >"$tmp"
  mv "$tmp" "$state"
}
command="\${1:-}"
shift || true
case "$command" in
  label)
    if [ "\${FAKE_LABEL_CREATE:-ok}" = fail ]; then exit 1; fi
    exit 0
    ;;
  api)
    args="$*"
    if printf '%s' "$args" | grep -q -- 'labels=recycle%3Apending'; then
      if [ "$(get_state LABEL_PENDING)" = true ]; then
        printf '%s\n' '{"number":77,"labels":[{"name":"recycle:pending"}]}'
      fi
      exit 0
    fi
    if printf '%s' "$args" | grep -q -- 'pulls?state=open'; then
      if [ "\${FAKE_LIST_MALFORMED:-false}" = true ]; then printf 'not-json\n'; exit 0; fi
      if [ "$(get_state PR_STATE)" = OPEN ]; then
        printf '%s\n' '{"number":17,"title":"fix stale (#77)","body":"","createdAt":"2020-01-01T00:00:00Z","headRefName":"fix/issue-77","labels":[{"name":"stale-review"},{"name":"agent:autofix"}]}'
      fi
      exit 0
    fi
    if printf '%s' "$args" | grep -q -- 'pulls?state=all'; then
      printf '%s\n' '{"number":17,"headRepo":"owner/repo","headRef":"fix/issue-77"}'
      if [ "\${FAKE_SHARED:-false}" = true ]; then printf '%s\n' '{"number":18,"headRepo":"owner/repo","headRef":"fix/issue-77"}'; fi
      if [ "\${FAKE_SHARED_MALFORMED:-false}" = true ]; then printf '%s\n' '{"number":18,"headRepo":"","headRef":"fix/issue-77"}'; fi
      exit 0
    fi
    if printf '%s' "$args" | grep -q -- '-X DELETE'; then
      set_state REF_PRESENT false
      exit 0
    fi
    if printf '%s' "$args" | grep -q -- '--include'; then
      mode="\${FAKE_REF_MODE:-sha}"
      if [ "$mode" = 404 ] || [ "$(get_state REF_PRESENT)" != true ]; then printf 'HTTP/2 404 Not Found\n\n{"message":"Not Found"}\n'; exit 1; fi
      case "$mode" in
        403) printf 'HTTP/2 403 Forbidden\n\n{"message":"Forbidden"}\n'; exit 1 ;;
        500) printf 'HTTP/2 500 Server Error\n\n{"message":"Server error"}\n'; exit 1 ;;
        timeout) exit 1 ;;
        malformed) printf 'HTTP/2 200 OK\n\n{}\n'; exit 0 ;;
        mismatch) printf 'HTTP/2 200 OK\n\n{"object":{"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}\n'; exit 0 ;;
        *) printf 'HTTP/2 200 OK\n\n{"object":{"sha":"%s"}}\n' "\${FAKE_HEAD_SHA:-${SHA}}"; exit 0 ;;
      esac
    fi
    exit 0
    ;;
  pr)
    sub="\${1:-}"; shift || true
    if [ "$sub" = close ]; then
      if [ "\${FAKE_CLOSE:-ok}" = fail ]; then exit 1; fi
      body=''
      while [ "$#" -gt 0 ]; do
        if [ "$1" = --comment ]; then shift; body="\${1:-}"; fi
        shift || true
      done
      printf '%s' "$body" >"$pr_comment_file"
      set_state PR_COMMENT_PRESENT true
      if [ "\${FAKE_CLOSE:-ok}" != stays-open ]; then set_state PR_STATE CLOSED; fi
      if [ "\${FAKE_STATE_QUERY:-ok}" = unknown ]; then set_state PR_STATE_QUERY UNKNOWN; fi
      exit 0
    fi
    if [ "$sub" = view ]; then
      state_value="$(get_state PR_STATE)"
      if [ "$(get_state PR_STATE_QUERY)" = UNKNOWN ]; then state_value=UNKNOWN; fi
      closed_by="\${FAKE_CLOSED_BY:-frontaliere-automation[bot]}"
      if [ "$state_value" != CLOSED ]; then closed_by=''; fi
      if [ -n "$closed_by" ]; then closed_json="{\"login\":\"$closed_by\"}"; else closed_json=null; fi
      comments='[]'
      if [ "$(get_state PR_COMMENT_PRESENT)" = true ]; then
        body=$(cat "$pr_comment_file")
        comments=$(jq -cn --arg body "$body" --arg author "frontaliere-automation[bot]" '[{body:$body,author:{login:$author}}]')
      fi
      printf '{"state":"%s","commits":[{"committedDate":"2020-01-01T00:00:00Z"}],"headRepository":{"nameWithOwner":"owner/repo"},"headRepositoryOwner":{"login":"owner"},"headRefName":"fix/issue-77","headRefOid":"%s","closedBy":%s,"closedAt":%s,"comments":%s}\n' "$state_value" "\${FAKE_HEAD_SHA:-${SHA}}" "$closed_json" "$( [ "$state_value" = CLOSED ] && printf '"2099-01-01T00:00:00Z"' || printf 'null' )" "$comments"
      exit 0
    fi
    ;;
  issue)
    sub="\${1:-}"; shift || true
    if [ "$sub" = comment ]; then
      if [ "\${FAKE_ISSUE_WRITE:-ok}" = fail ]; then exit 1; fi
      body=''
      while [ "$#" -gt 0 ]; do
        if [ "$1" = --body ]; then shift; body="\${1:-}"; fi
        shift || true
      done
      printf '%s' "$body" >"$comment_file"
      set_state COMMENT_PRESENT true
      exit 0
    fi
    if [ "$sub" = edit ]; then
      if [ "\${FAKE_ISSUE_WRITE:-ok}" = fail ]; then exit 1; fi
      args="$*"
      if printf '%s' "$args" | grep -q -- '--remove-label recycle:pending'; then
        if [ "\${FAKE_REMOVE_PENDING:-ok}" = fail ]; then exit 1; fi
        set_state LABEL_PENDING false; exit 0
      fi
      if printf '%s' "$args" | grep -q -- '--add-label recycle:pending'; then set_state LABEL_PENDING true; exit 0; fi
      if printf '%s' "$args" | grep -q -- '--remove-label agent:fix'; then
        if [ "\${FAKE_REMOVE_AGENT:-ok}" = fail ]; then exit 1; fi
        set_state LABEL_AGENT false; exit 0
      fi
      if printf '%s' "$args" | grep -q -- '--add-label agent:fix'; then
        if [ "\${FAKE_ADD_AGENT:-ok}" = fail ]; then exit 1; fi
        set_state LABEL_AGENT true; exit 0
      fi
      exit 0
    fi
    if [ "$sub" = view ]; then
      labels='[]'
      if [ "$(get_state LABEL_PENDING)" = true ]; then labels=$(printf '%s' "$labels" | jq -c '. + [{"name":"recycle:pending"}]'); fi
      if [ "$(get_state LABEL_AGENT)" = true ]; then labels=$(printf '%s' "$labels" | jq -c '. + [{"name":"agent:fix"}]'); fi
      if [ "\${FAKE_LABEL_QUERY:-ok}" = malformed ]; then printf '%s\n' '{}'; exit 0; fi
      comments='[]'
      if [ "$(get_state COMMENT_PRESENT)" = true ]; then
        body=$(cat "$comment_file")
        comments=$(jq -cn --arg body "$body" --arg author "frontaliere-automation[bot]" '[{body:$body,author:{login:$author}}]')
      fi
      printf '{"state":"OPEN","labels":%s,"comments":%s}\n' "$labels" "$comments"
      exit 0
    fi
    ;;
esac
exit 0
`.replaceAll('\\${', '${');

function makeScenario(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'recycle-stale-transaction-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'gh');
  const log = join(dir, 'gh.log');
  const tokenLog = join(dir, 'gh-token.log');
  const state = join(dir, 'state');
  const comment = join(dir, 'comment');
  const prComment = join(dir, 'pr-comment');
  writeFileSync(fake, FAKE_GH);
  writeFileSync(log, '');
  writeFileSync(tokenLog, '');
  writeFileSync(state, 'LABEL_PENDING=false\nLABEL_AGENT=false\nREF_PRESENT=true\nPR_STATE=OPEN\nPR_STATE_QUERY=\nCOMMENT_PRESENT=false\n');
  writeFileSync(prComment, '');
  if (overrides.PRELOAD_COMMENT !== undefined) writeFileSync(comment, overrides.PRELOAD_COMMENT);
  else writeFileSync(comment, '');
  chmodSync(fake, 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH || ''}`,
    GH_TOKEN: 'base-token', PAT: 'runtime-token', REPO: 'owner/repo', DRY_RUN: 'false',
    MAX_AGE_HOURS: '24', MAX_RECYCLES_PER_RUN: '5', FAKE_LOG: log, FAKE_STATE: state,
    FAKE_COMMENT: comment, FAKE_PR_COMMENT: prComment, FAKE_TOKEN_LOG: tokenLog,
    FAKE_HEAD_SHA: SHA, ...overrides,
  };
  if (overrides.PRELOAD_COMMENT !== undefined) {
    writeFileSync(state, readFileSync(state, 'utf8').replace('COMMENT_PRESENT=false', 'COMMENT_PRESENT=true').replace('LABEL_PENDING=false', 'LABEL_PENDING=true'));
  }
  return { dir, log, state, env };
}

function runOne(scenario) {
  try {
    return { output: execFileSync(process.execPath, [new URL(HELPER).pathname], { encoding: 'utf8', env: scenario.env }), error: null };
  } catch (error) {
    return { output: `${error.stdout || ''}${error.stderr || ''}`, error };
  }
}

function snapshot(scenario) {
  return {
    events: readFileSync(scenario.log, 'utf8').trim().split('\n').filter(Boolean),
    tokenEvents: readFileSync(scenario.env.FAKE_TOKEN_LOG, 'utf8').trim().split('\n').filter(Boolean),
    stateText: readFileSync(scenario.state, 'utf8'),
  };
}

function finish(scenario) {
  const result = snapshot(scenario);
  rmSync(scenario.dir, { recursive: true, force: true });
  return result;
}

test('happy path: marker+pending readback precedono close e handoff usa solo token PAT', () => {
  const scenario = makeScenario();
  const run = runOne(scenario);
  const result = finish(scenario);
  assert.equal(run.error, null);
  const comment = result.events.findIndex((event) => event.startsWith('issue comment 77'));
  const pending = result.events.findIndex((event) => event.includes('--add-label recycle:pending'));
  const close = result.events.findIndex((event) => event.startsWith('pr close 17'));
  const deleted = result.events.findIndex((event) => event.includes('-X DELETE'));
  const add = result.events.findIndex((event) => event.includes('--add-label agent:fix'));
  assert.ok(comment >= 0 && pending > comment && close > pending && deleted > close && add > deleted);
  assert.doesNotMatch(result.events.find((event) => event.startsWith('pr close 17')) || '', /--delete-branch/);
  assert.match(result.stateText, /PR_STATE=CLOSED/);
  assert.match(result.stateText, /REF_PRESENT=false/);
  assert.match(result.stateText, /LABEL_PENDING=false/);
  assert.match(result.stateText, /LABEL_AGENT=true/);
  assert.ok(result.tokenEvents.length > 0 && result.tokenEvents.every((event) => event.startsWith('runtime-token ')),
    'ogni chiamata del transaction consumer deve usare il PAT/App token operativo');
});

test('issue write non autorizzata non chiude la PR', () => {
  const scenario = makeScenario({ FAKE_ISSUE_WRITE: 'fail' });
  const run = runOne(scenario);
  const result = finish(scenario);
  assert.equal(run.error, null);
  assert.doesNotMatch(result.events.join('\n'), /^pr close 17/m);
  assert.doesNotMatch(result.events.join('\n'), /-X DELETE/);
});

test('dispatch dry-run non recupera pending gia esistenti', () => {
  const scenario = makeScenario({ DRY_RUN: 'true', PRELOAD_COMMENT: 'not-a-recycle-marker' });
  const run = runOne(scenario);
  const result = finish(scenario);
  assert.equal(run.error, null);
  assert.doesNotMatch(result.events.join('\n'), /issue edit/);
  assert.doesNotMatch(result.events.join('\n'), /^pr close 17/m);
  assert.doesNotMatch(result.events.join('\n'), /-X DELETE/);
});

test('close con stato ambiguo o provenance umana resta pending senza DELETE', () => {
  for (const overrides of [{ FAKE_STATE_QUERY: 'unknown' }, { FAKE_CLOSED_BY: 'human' }]) {
    const scenario = makeScenario(overrides);
    runOne(scenario);
    const result = finish(scenario);
    assert.doesNotMatch(result.events.join('\n'), /-X DELETE/);
    assert.doesNotMatch(result.events.join('\n'), /--add-label agent:fix/);
    assert.match(result.stateText, /LABEL_PENDING=true/);
  }
});

test('probe/ref guard, fork-like HEAD e branch condiviso sono fail-closed', () => {
  for (const overrides of [
    { FAKE_REF_MODE: '403' }, { FAKE_REF_MODE: '500' }, { FAKE_REF_MODE: 'timeout' },
    { FAKE_REF_MODE: 'malformed' }, { FAKE_REF_MODE: 'mismatch' },
    { FAKE_SHARED: 'true' }, { FAKE_SHARED_MALFORMED: 'true' },
  ]) {
    const scenario = makeScenario(overrides);
    runOne(scenario);
    const result = finish(scenario);
    assert.doesNotMatch(result.events.join('\n'), /-X DELETE/);
    assert.doesNotMatch(result.events.join('\n'), /--add-label agent:fix/);
  }
});

test('second run recupera una PR gia CLOSED senza richiedere close e converge al handoff', () => {
  const scenario = makeScenario({ FAKE_REF_MODE: 'malformed' });
  runOne(scenario);
  const firstEvents = snapshot(scenario).events.length;
  scenario.env.FAKE_REF_MODE = '404';
  runOne(scenario);
  const all = snapshot(scenario);
  const second = all.events.slice(firstEvents).join('\n');
  finish(scenario);
  assert.doesNotMatch(second, /^pr close 17/m);
  assert.doesNotMatch(second, /-X DELETE/);
  assert.match(second, /--add-label agent:fix/);
  assert.match(all.stateText, /LABEL_PENDING=false/);
});

test('second run con snapshot agent:fix positivo non ripete remove/add', () => {
  const scenario = makeScenario({ FAKE_REMOVE_PENDING: 'fail' });
  runOne(scenario);
  const firstEvents = snapshot(scenario).events.length;
  delete scenario.env.FAKE_REMOVE_PENDING;
  runOne(scenario);
  const all = snapshot(scenario);
  const second = all.events.slice(firstEvents).join('\n');
  finish(scenario);
  assert.doesNotMatch(second, /--remove-label agent:fix/);
  assert.doesNotMatch(second, /--add-label agent:fix/);
  assert.match(all.stateText, /LABEL_PENDING=false/);
});

test('pending marker assente/malformato e lista paginata malformata non mutano', () => {
  const markerCase = makeScenario({ PRELOAD_COMMENT: 'not-a-recycle-marker' });
  runOne(markerCase);
  const markerResult = finish(markerCase);
  assert.doesNotMatch(markerResult.events.join('\n'), /-X DELETE/);
  const listCase = makeScenario({ FAKE_LIST_MALFORMED: 'true' });
  runOne(listCase);
  const listResult = finish(listCase);
  assert.doesNotMatch(listResult.events.join('\n'), /^pr close 17/m);
  assert.doesNotMatch(listResult.events.join('\n'), /^label create/m);
});

test('cap non rappresentabile e deadline con headroom bloccano le azioni', () => {
  for (const overrides of [
    { MAX_RECYCLES_PER_RUN: '999999999999999999999999999999999999' },
    { MAX_RECYCLES_PER_RUN: '101' }, { RECYCLE_DEADLINE_EPOCH: '0' },
  ]) {
    const scenario = makeScenario(overrides);
    runOne(scenario);
    const result = finish(scenario);
    assert.doesNotMatch(result.events.join('\n'), /^pr close 17/m);
  }
});
