/**
 * Regresso del ledger dei round e del mutex fra i due fixer.
 *
 * Questi test eseguono i blocchi bash reali dei workflow con un `gh` finto:
 * non basta verificare che una regex compaia nello YAML, perché il difetto
 * nasce precisamente dal codice che trasformava errori API in valori vuoti o
 * ignorava un commento non scritto prima di avviare Codex.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REDFLAG = readFileSync(path.join(ROOT, '.github/workflows/pr-redflag-fixer.yml'), 'utf8');
const REDCHECK = readFileSync(path.join(ROOT, '.github/workflows/pr-redcheck-fixer.yml'), 'utf8');

function stepBlockFrom(source, name) {
  const start = source.indexOf(`      - name: ${name}`);
  assert.notEqual(start, -1, `step «${name}» non trovato`);
  const rest = source.slice(start + 1);
  const next = rest.indexOf('\n      - name: ');
  return next === -1 ? rest : rest.slice(0, next);
}

function runScript(source, name) {
  const block = stepBlockFrom(source, name);
  const match = /\n {8}run: \|\n([\s\S]*)$/.exec(block);
  assert.ok(match, `lo step «${name}» non contiene run: |`);
  return match[1]
    .split('\n')
    .map((line) => line.startsWith(' '.repeat(10)) ? line.slice(10) : line)
    .join('\n');
}

function fakeExecutable(dir, name, source) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${source}\n`);
  chmodSync(file, 0o755);
}

function executeWorkflowStep({ source, name, env = {}, ghSource, nodeSource = '', grepSource = '' }) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'pr-fixer-round-ledger-'));
  const bin = path.join(temp, 'bin');
  mkdirSync(bin);
  const output = path.join(temp, 'github-output');
  const ghLog = path.join(temp, 'gh.log');
  writeFileSync(output, '');
  writeFileSync(ghLog, '');
  fakeExecutable(bin, 'gh', ghSource);
  if (nodeSource) fakeExecutable(bin, 'node', nodeSource);
  if (grepSource) fakeExecutable(bin, 'grep', grepSource);

  try {
    const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', runScript(source, name)], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        GH_LOG: ghLog,
        REPO: 'example/repo',
        PR_NUMBER: '7',
        GITHUB_PAT_NANAKO: 'pat-for-test',
        RUNNER_TEMP: temp,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    result.outputFile = output;
    result.outputText = readFileSync(output, 'utf8');
    result.ghLog = readFileSync(ghLog, 'utf8');
    return result;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function guardGh() {
  return String.raw`
echo "$*" >> "$GH_LOG"
if echo "$*" | grep -q 'issues/.*/comments'; then
  reads=$(cat "$GH_COMMENT_READS" 2>/dev/null || echo 0)
  reads=$((reads + 1))
  printf '%s\n' "$reads" > "$GH_COMMENT_READS"
  if [ "$COMMENTS_STATUS" -ne 0 ]; then exit "$COMMENTS_STATUS"; fi
  if [ "$reads" -gt 1 ] && [ "$CONFIRM_STATUS" -ne 0 ]; then exit "$CONFIRM_STATUS"; fi
  if [ "$reads" -eq 1 ]; then printf '%s' "$COMMENTS_FIRST"; else printf '%s' "$COMMENTS_CONFIRMED"; fi
  exit 0
fi
if echo "$*" | grep -q 'pr comment'; then exit "$COMMENT_STATUS"; fi
if echo "$*" | grep -q 'pr view' && echo "$*" | grep -q 'files'; then exit 0; fi
if echo "$*" | grep -q 'pr edit'; then exit 0; fi
exit 64
`;
}

const findingBody = '## Findings (Important: 1, Nit: 0)\n\n`engine/x.mjs:1`: 🔴 Important: finding';
const findingBodyB64 = Buffer.from(findingBody).toString('base64');

function guardEnv(extra = {}) {
  return {
    REVIEW_BODY_B64: findingBodyB64,
    GH_COMMENT_READS: path.join(os.tmpdir(), `pr-fixer-round-reads-${process.pid}-${Math.random()}`),
    // `gh api --paginate` emits raw JSON pages. Keep the fixture at that
    // boundary: the workflow must validate the array/body shape before jq
    // flattens it into the ledger string.
    COMMENTS_FIRST: '[]',
    COMMENTS_CONFIRMED: '[]',
    COMMENTS_STATUS: '0',
    CONFIRM_STATUS: '0',
    COMMENT_STATUS: '1',
    ...extra,
  };
}

for (const [label, source, stepName, marker] of [
  ['redflag', REDFLAG, 'Round cap + capability guard + tier', 'REDFLAG_FIX_ROUND'],
  ['redcheck', REDCHECK, 'Round cap + capability guard + tier', 'REDCHECK_FIX_ROUND'],
]) {
  test(`${label}: errore di lettura del ledger è retryable e non abilita Codex`, () => {
    const result = executeWorkflowStep({
      source,
      name: stepName,
      env: guardEnv({ COMMENTS_STATUS: '41' }),
      ghSource: guardGh(),
      nodeSource: label === 'redcheck'
        ? String.raw`case "$*" in *fetch-pr-files.mjs*) printf '%s' '{"files":[],"expected":0,"count":0,"complete":true}' ;; *) exec "$REAL_NODE" "$@" ;; esac`
        : '',
    });
    assert.equal(result.status, 0, `${label}: il retry deve essere uno skip verde\n${result.stderr}`);
    assert.match(result.outputText, /proceed=false/);
    assert.match(result.outputText, /retryable=true/);
    assert.match(result.outputText, /round_status=read-error/);
    assert.doesNotMatch(result.outputText, /proceed=true/);
    assert.doesNotMatch(result.ghLog, /pr comment/);
  });

  test(`${label}: risposta ledger non-array/non-body è retryable prima del jq`, () => {
    const result = executeWorkflowStep({
      source,
      name: stepName,
      env: guardEnv({ COMMENTS_FIRST: label === 'redflag' ? '{}' : '[{}]' }),
      ghSource: guardGh(),
      nodeSource: label === 'redcheck'
        ? String.raw`case "$*" in *fetch-pr-files.mjs*) printf '%s' '{"files":[],"expected":0,"count":0,"complete":true}' ;; *) exec "$REAL_NODE" "$@" ;; esac`
        : '',
    });
    assert.equal(result.status, 0, `${label}: forma API malformata deve restare retryable\n${result.stderr}`);
    assert.match(result.outputText, /proceed=false/);
    assert.match(result.outputText, /retryable=true/);
    assert.match(result.outputText, /round_status=malformed/);
    assert.doesNotMatch(result.outputText, /proceed=true/);
    assert.doesNotMatch(result.ghLog, /pr comment/);
  });

  test(`${label}: commento round non scritto non porta a Codex`, () => {
    const result = executeWorkflowStep({
      source,
      name: stepName,
      env: guardEnv({ COMMENT_STATUS: '41' }),
      ghSource: guardGh(),
      nodeSource: label === 'redcheck'
        ? String.raw`case "$*" in *fetch-pr-files.mjs*) printf '%s' '{"files":[],"expected":0,"count":0,"complete":true}' ;; *) exec "$REAL_NODE" "$@" ;; esac`
        : '',
    });
    assert.equal(result.status, 0, `${label}: il fallimento del commento deve restare retryable\n${result.stderr}`);
    assert.match(result.outputText, /proceed=false/);
    assert.match(result.outputText, /retryable=true/);
    assert.match(result.outputText, /round_status=write-error/, `stdout=${result.stdout}\nstderr=${result.stderr}\ngh=${result.ghLog}`);
    assert.doesNotMatch(result.outputText, /proceed=true/);
    assert.match(result.ghLog, /pr comment/);
  });

  test(`${label}: proceed arriva solo dopo la conferma del marker`, () => {
    const next = '<!-- ' + marker + ': 1 -->';
    const result = executeWorkflowStep({
      source,
      name: stepName,
      env: guardEnv({
        COMMENTS_FIRST: '[]',
        COMMENTS_CONFIRMED: JSON.stringify([{ body: next }]),
        COMMENT_STATUS: '0',
      }),
      ghSource: guardGh(),
      nodeSource: label === 'redcheck'
        ? String.raw`case "$*" in *fetch-pr-files.mjs*) printf '%s' '{"files":[],"expected":0,"count":0,"complete":true}' ;; *) exec "$REAL_NODE" "$@" ;; esac`
        : '',
    });
    assert.equal(result.status, 0, `${label}: marker confermato\n${result.stderr}`);
    assert.match(result.outputText, /proceed=true/, `stdout=${result.stdout}\nstderr=${result.stderr}\ngh=${result.ghLog}`);
    assert.match(result.outputText, /round_status=confirmed/);
    assert.match(result.outputText, /round=1/);
  });

  test(`${label}: lettura di conferma fallita resta retryable senza Codex`, () => {
    const result = executeWorkflowStep({
      source,
      name: stepName,
      env: guardEnv({ COMMENT_STATUS: '0', CONFIRM_STATUS: '41' }),
      ghSource: guardGh(),
      nodeSource: label === 'redcheck'
        ? String.raw`case "$*" in *fetch-pr-files.mjs*) printf '%s' '{"files":[],"expected":0,"count":0,"complete":true}' ;; *) exec "$REAL_NODE" "$@" ;; esac`
        : '',
    });
    assert.equal(result.status, 0, `${label}: conferma illeggibile deve restare retryable\n${result.stderr}`);
    assert.match(result.outputText, /proceed=false/);
    assert.match(result.outputText, /retryable=true/);
    assert.match(result.outputText, /round_status=confirm-read-error/);
    assert.doesNotMatch(result.outputText, /proceed=true/);
  });
}

function preflightGh({ mode }) {
  return String.raw`
echo "$*" >> "$GH_LOG"
case "$*" in
  *'pr view'*'--json state'*) printf 'OPEN\n' ;;
  *'pr view'*'--json labels'*) printf 'false\n' ;;
  *'branches/'*) printf 'fix/test\n' ;;
  *'run list'*'--workflow=pr-redcheck-fixer.yml'*)
    if [ "$MUTEX_MODE" = "api-error" ]; then exit 42; fi
    if [ "$MUTEX_MODE" = "malformed-object" ]; then printf '{}\n';
    elif [ "$MUTEX_MODE" = "malformed-entry" ]; then printf '[{}]\n';
    else printf '[{"status":"in_progress"}]\n'; fi ;;
  *'run list'*'--workflow=pr-redflag-fixer.yml'*)
    if [ "$MUTEX_MODE" = "api-error" ]; then exit 42; fi
    if [ "$MUTEX_MODE" = "malformed-object" ]; then printf '{}\n';
    elif [ "$MUTEX_MODE" = "malformed-entry" ]; then printf '[{}]\n';
    else printf '[{"status":"in_progress"}]\n'; fi ;;
  *) exit 0 ;;
esac
`;
}

function redflagPreflight(mode) {
  return executeWorkflowStep({
    source: REDFLAG,
    name: 'PR still actionable?',
    env: {
      EVENT_NAME: 'pull_request_review',
      PR_NUMBER: '7',
      HEAD_REF: 'fix/test',
      HEAD_SHA: 'a'.repeat(40),
      REVIEW_BODY_B64: findingBodyB64,
      REVIEW_COMMIT_ID: 'a'.repeat(40),
      REVIEW_USER_TYPE: 'Bot',
      REVIEW_USER_LOGIN: 'claude[bot]',
      IS_DRAFT: 'false',
      PR_AUTHOR_TYPE: 'Bot',
      REDFLAG_MUTEX_MAX_POLLS: '2',
      REDFLAG_MUTEX_SLEEP_SEC: '0',
      MUTEX_MODE: mode,
      REPO: 'example/repo',
    },
    ghSource: preflightGh({ mode }),
    grepSource: String.raw`
if [ "$1" = "-cP" ]; then printf '1\n'; exit 0; fi
exec /usr/bin/grep "$@"
`,
  });
}

test('redflag: mutex busy ha un limite esplicito e lascia il round intatto', () => {
  const result = redflagPreflight('busy');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/, `stdout=${result.stdout}\nstderr=${result.stderr}\ngh=${result.ghLog}`);
  assert.match(result.outputText, /mutex_status=timeout/);
  assert.doesNotMatch(result.outputText, /round=/);
  assert.equal((result.ghLog.match(/run list/g) ?? []).length, 2,
    'il preflight non deve attendere indefinitamente la coda redcheck');
});

test('redflag: errore API del mutex è retryable e non viene trattato come coda vuota', () => {
  const result = redflagPreflight('api-error');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/, `stdout=${result.stdout}\nstderr=${result.stderr}\ngh=${result.ghLog}`);
  assert.match(result.outputText, /mutex_status=api-error/);
  assert.doesNotMatch(result.outputText, /round=/);
  assert.equal((result.ghLog.match(/run list/g) ?? []).length, 1);
});

test('redflag: payload mutex non-array è retryable prima del filtro jq', () => {
  const result = redflagPreflight('malformed-object');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/);
  assert.match(result.outputText, /mutex_status=malformed/);
  assert.doesNotMatch(result.outputText, /round=/);
});

const REDCHECK_HEAD = 'a'.repeat(40);
const REDCHECK_PR = JSON.stringify({
  state: 'open',
  draft: false,
  user: { type: 'Bot', login: 'automation[bot]' },
  head: { ref: 'fix/test', sha: REDCHECK_HEAD },
  labels: [],
  body: 'body',
});

function redcheckPreflightGh() {
  return String.raw`
echo "$*" >> "$GH_LOG"
case "$*" in
  *'api repos/example/repo/pulls/7 --jq .head.sha'*) printf '%s\n' "$REDCHECK_HEAD" ;;
  *'run list'*'--workflow=tests.yml'*) printf '123\n' ;;
  *'api repos/example/repo/pulls/7'*) printf '%s\n' "$REDCHECK_PR" ;;
  *'commits/'*'/check-runs'*) printf '["generator-ci"]\n' ;;
  *'run list'*'--workflow=pr-redflag-fixer.yml'*)
    if [ "$MUTEX_MODE" = "api-error" ]; then exit 43; fi
    if [ "$MUTEX_MODE" = "malformed-object" ]; then printf '{}\n';
    elif [ "$MUTEX_MODE" = "malformed-entry" ]; then printf '[{}]\n';
    else printf '[{"status":"in_progress"}]\n'; fi ;;
  *) exit 64 ;;
esac
`;
}

function redcheckPreflight(mode) {
  return executeWorkflowStep({
    source: REDCHECK,
    name: 'PR azionabile, e il rosso e\' ancora quello della HEAD?',
    env: {
      EVENT_NAME: 'workflow_dispatch',
      DISPATCH_PR: '7',
      RUN_ID: '',
      RUN_SHA: REDCHECK_HEAD,
      RUN_BRANCH: 'fix/test',
      REDCHECK_HEAD,
      REDCHECK_PR,
      MUTEX_MODE: mode,
    },
    ghSource: redcheckPreflightGh(),
  });
}

test('redcheck: mutex busy è retryable senza consumare il round', () => {
  const result = redcheckPreflight('busy');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/);
  assert.match(result.outputText, /mutex_status=busy/);
  assert.doesNotMatch(result.outputText, /round=/);
});

test('redcheck: errore API del mutex è fail-closed e retryable', () => {
  const result = redcheckPreflight('api-error');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/);
  assert.match(result.outputText, /mutex_status=api-error/);
  assert.doesNotMatch(result.outputText, /round=/);
});

test('redcheck: payload mutex con entry senza status è retryable prima del filtro jq', () => {
  const result = redcheckPreflight('malformed-entry');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.outputText, /actionable=false/);
  assert.match(result.outputText, /retryable=true/);
  assert.match(result.outputText, /mutex_status=malformed/);
  assert.doesNotMatch(result.outputText, /round=/);
});
