import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const workflow = readFileSync(
  new URL('../../.github/workflows/refresh-shared-renderer.yml', import.meta.url),
  'utf8',
);
const publisher = readFileSync(
  new URL('../../.github/workflows/fast-publish-article.yml', import.meta.url),
  'utf8',
);

test('il refresh renderer è manuale, serializzato e riparte da un cursore esplicito', () => {
  assert.match(workflow, /^  workflow_dispatch:/m);
  assert.match(workflow, /^      after_cursor:[\s\S]*?type: string/m);
  assert.match(workflow, /^      source_commit:[\s\S]*?type: string/m);
  assert.match(workflow, /git merge-base --is-ancestor "\$source_commit" "\$GITHUB_SHA"/);
  assert.match(workflow, /GITHUB_REF" != refs\/heads\/main/);
  assert.match(workflow, /^concurrency:\n  group: refresh-shared-renderer\n  queue: max\n  cancel-in-progress: false/m);
  assert.match(workflow, /renderer-refresh-plan\.mjs[\s\S]*?--after-cursor "\$REFRESH_AFTER_CURSOR"/);
  assert.match(workflow, /resume cursor after success/);
  assert.match(workflow, /resume from '\$\{REFRESH_AFTER_CURSOR:-start\}'/);
});

test('ogni batch usa il fast publisher esistente e aspetta la verifica fingerprint prima di continuare', () => {
  assert.match(workflow, /inputs\[article_ids\]=\$article_ids/);
  assert.match(workflow, /inputs\[article_only\]=\$REFRESH_ARTICLE_ONLY/);
  assert.match(workflow, /read-main-head\.sh[\s\S]*inputs\[source_commit\]=\$current_main/);
  assert.match(workflow, /inputs\[dispatch_nonce\]=\$dispatch_nonce/);
  assert.match(workflow, /shell: node scripts\/ci\/run-corpus-routing-with-pat\.mjs/);
  assert.match(workflow, /CORPUS_REMOTE_CONFIG_ACCESS_TOKEN:.*steps\.corpus_rc_auth\.outputs\.access_token/);
  assert.match(workflow, /GH_TOKEN="\$CORPUS_RUNTIME_PAT"/);
  assert.doesNotMatch(workflow, /GITHUB_PAT_NANAKO|FIREBASE_SERVICE_ACCOUNT_JSON/);
  assert.match(workflow, /api_timeout_seconds=60[\s\S]*?timeout --kill-after=5s "\$\{api_timeout_seconds\}s" gh api "\$@"/);
  assert.equal((workflow.match(/\bgh api\b/g) || []).length, 1, 'tutte le chiamate API passano dal timeout');
  const observationMinutes = Number(workflow.match(/hard_deadline=\$\(\(wait_started \+ (\d+) \* 60\)\)/)?.[1]);
  const parentMinutes = Number(workflow.match(/timeout-minutes: (\d+)/)?.[1]);
  const childMinutes = [...publisher.matchAll(/^    timeout-minutes: (\d+)/gm)].map(([, minutes]) => Number(minutes));
  assert.deepEqual(childMinutes, [10, 180]);
  assert.ok(observationMinutes > childMinutes.reduce((sum, minutes) => sum + minutes) && parentMinutes - observationMinutes >= 30);
  assert.ok(parentMinutes <= 360);
  assert.match(workflow, /if \[ "\$conclusion" != success \]; then[\s\S]*?exit 1[\s\S]*?if \[ "\$\(jq -r '\.remainingCount' "\$REFRESH_PLAN"\)" -gt 0 \]; then/);
  assert.match(workflow, /Verify the article is actually readable" and \.conclusion == "success"/);
  assert.match(publisher, /verify-served-fingerprint\.mjs write/);
  assert.match(publisher, /node scripts\/ci\/verify-served-fingerprint\.mjs "\$\{args\[@\]\}"/);
});

test('il cursore continua automaticamente dopo un batch verificato', () => {
  assert.match(workflow, /if \[ "\$\(jq -r '\.remainingCount' "\$REFRESH_PLAN"\)" -gt 0 \]; then[\s\S]*?dispatch_run_id refresh-shared-renderer\.yml/);
  assert.match(workflow, /inputs\[after_cursor\]=\$next_cursor/);
  assert.match(workflow, /inputs\[scope\]=\$REFRESH_SCOPE/);
  assert.match(workflow, /inputs\[after_cursor\][\s\S]*inputs\[source_commit\]=\$SOURCE_COMMIT/);
  assert.match(workflow, /inputs\[dry_run\]=false/);
});

test('il batch preserva il cursore quando GitHub cancella la continuazione o il child è ancora in coda', () => {
  const block = workflow.split('      - name: Dispatch and verify one bounded batch\n')[1];
  assert.ok(block?.includes('        run: |\n'));
  const commands = block.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const fixture = mkdtempSync(join(tmpdir(), 'renderer-refresh-'));
  const plan = join(fixture, 'plan');
  const summary = join(fixture, 'summary');
  const output = join(fixture, 'output');
  const childSeen = join(fixture, 'child-seen');
  const mock = String.raw`
bash() { printf '%040d\n' 0; }
timeout() { shift 2; "$@"; }
sleep() { :; }
date() {
  if [ -f "$TEST_CHILD_SEEN" ]; then echo 20000; else echo 0; fi
}
gh() {
  if [[ "$*" == */dispatches* ]]; then
    [[ "$*" == *"X-GitHub-Api-Version: 2026-03-10"* && "$*" != *"return_run_details"* ]] || return 1
  fi
  case "$*" in
    *fast-publish-article.yml/dispatches*)
      [ "$TEST_MODE" = unconfirmed ] || echo '{"workflow_run_id":11}' ;;
    */runs/11/jobs*)
      echo '[{"jobs":[{"conclusion":"success","steps":[{"name":"Verify the article is actually readable","conclusion":"success"}]}]}]' ;;
    */runs/11)
      if [ "$TEST_MODE" = timeout ]; then
        touch "$TEST_CHILD_SEEN"
        echo '{"status":"queued"}'
      else
        echo '{"status":"completed","conclusion":"success"}'
      fi ;;
    *refresh-shared-renderer.yml/dispatches*)
      echo '{"workflow_run_id":12}' ;;
    */runs/12)
      if [ "$TEST_MODE" = canceled ]; then
        echo '{"status":"completed","conclusion":"cancelled"}'
      else
        echo '{"status":"queued"}'
      fi ;;
    *) echo "Unexpected API call: $*" >&2; return 1 ;;
  esac
}
`;
  writeFileSync(plan, JSON.stringify({
    selected: [{ id: 'a::b' }],
    nextCursor: 'frontaliere::ImE6OmIi',
    remainingCount: 1,
  }));
  function run(mode) {
    writeFileSync(output, '');
    writeFileSync(summary, '');
    rmSync(childSeen, { force: true });
    const result = spawnSync('/bin/bash', ['-c', mock + commands], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        CORPUS_RUNTIME_PAT: 'mock',
        GITHUB_RUN_ID: '99',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        REFRESH_PLAN: plan,
        REFRESH_SECTION: 'frontaliere',
        REFRESH_SCOPE: 'all',
        REFRESH_AFTER_CURSOR: 'prior-cursor',
        REFRESH_ARTICLE_ONLY: 'false',
        SOURCE_COMMIT: '0'.repeat(40),
        TEST_CHILD_SEEN: childSeen,
        TEST_MODE: mode,
      },
    });
    assert.ifError(result.error);
    return { ...result, outputs: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
  }
  try {
    const accepted = run('accepted');
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    assert.match(accepted.outputs, /^continuation_run_id=12$/m);
    assert.match(accepted.summary, /last successful cursor: `frontaliere::ImE6OmIi`/);

    const canceled = run('canceled');
    assert.equal(canceled.status, 1);
    assert.match(canceled.stdout, /Continuation run 12 is not confirmed.*frontaliere::ImE6OmIi/);

    const timeout = run('timeout');
    assert.equal(timeout.status, 1);
    assert.match(timeout.stdout, /Stopped observing fast-publish run 11.*prior-cursor/);
    assert.match(timeout.outputs, /^conclusion=observation_timeout$/m);
    assert.doesNotMatch(timeout.outputs, /continuation_run_id/);

    const unconfirmed = run('unconfirmed');
    assert.equal(unconfirmed.status, 1);
    assert.match(unconfirmed.stdout, /nonce=renderer-refresh-99-1.*prior-cursor/);
    assert.doesNotMatch(unconfirmed.outputs, /continuation_run_id/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
