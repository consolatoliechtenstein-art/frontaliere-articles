import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const workflow = readFileSync(new URL('../../.github/workflows/refresh-shared-renderer.yml', import.meta.url), 'utf8');
const publisher = readFileSync(new URL('../../.github/workflows/fast-publish-article.yml', import.meta.url), 'utf8');
const source = '1'.repeat(40);
const nextCursor = 'frontaliere::ImE6OmIi';

function stepCommands(yaml, step) {
  const block = yaml.split(`      - name: ${step}\n`)[1]?.split('\n      - name: ')[0];
  assert.ok(block?.includes('        run: |\n'));
  return block.split('        run: |\n')[1].replace(/^ {10}/gm, '');
}

function runBash(commands, setup, environment = {}) {
  const fixture = mkdtempSync(join(tmpdir(), 'renderer-refresh-'));
  const output = join(fixture, 'output');
  const summary = join(fixture, 'summary');
  const calls = join(fixture, 'calls');
  for (const file of [output, summary, calls]) writeFileSync(file, '');
  try {
    const result = spawnSync('/bin/bash', ['-c', setup + commands], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        CORPUS_RUNTIME_PAT: 'mock',
        GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        RUNNER_TEMP: fixture,
        HANDOFF_NONCE: 'renderer-refresh-99-1',
        TEST_CALLS: calls,
        ...environment,
      },
    });
    assert.ifError(result.error);
    return {
      ...result,
      outputs: readFileSync(output, 'utf8'),
      summary: readFileSync(summary, 'utf8'),
      calls: readFileSync(calls, 'utf8'),
    };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test('il refresh registra un handoff durevole prima del dispatch', () => {
  assert.match(workflow, /^concurrency:\n  group: refresh-shared-renderer\n  queue: max\n  cancel-in-progress: false/m);
  assert.match(workflow, /^  workflow_dispatch:[\s\S]*?after_cursor:[\s\S]*?source_commit:/m);
  assert.match(workflow, /git merge-base --is-ancestor "\$source_commit" "\$GITHUB_SHA"/);
  assert.match(workflow, /renderer-refresh-plan\.mjs[\s\S]*?--after-cursor "\$REFRESH_AFTER_CURSOR"/);
  assert.match(workflow, /Record renderer refresh handoff[\s\S]*?steps\.plan\.outputs\.live == 'true'[\s\S]*?read-main-head\.sh/);
  assert.match(workflow, /Upload renderer refresh handoff[\s\S]*?if-no-files-found: error[\s\S]*?Dispatch one bounded batch/);
  assert.match(workflow, /inputs\[article_ids\]=\$article_ids/);
  assert.match(workflow, /inputs\[source_commit\]=\$PUBLISH_COMMIT/);
  assert.match(workflow, /inputs\[dispatch_nonce\]=\$HANDOFF_NONCE/);
  assert.doesNotMatch(workflow, /workflows\/refresh-shared-renderer\.yml\/dispatches|hard_deadline|sleep 30/);
});

test('il push su main usa il diff Git completo e distingue assenza, modifica ed errore', () => {
  assert.match(workflow, /^  push:\n    branches: \[main\]\n  workflow_dispatch:/m);
  const commands = stepCommands(workflow, 'Check the complete push diff for shared renderer changes');
  const mocks = String.raw`
git() {
  printf '%s\n' "$*" >> "$TEST_CALLS"
  return "$DIFF_STATUS"
}
`;
  for (const [status, output] of [[0, 'changed=false'], [1, 'changed=true'], [128, '']]) {
    const result = runBash(commands, mocks, {
      PUSH_BEFORE: 'a'.repeat(40),
      GITHUB_SHA: 'b'.repeat(40),
      DIFF_STATUS: String(status),
    });
    assert.equal(result.status, status < 2 ? 0 : status, result.stdout + result.stderr);
    assert.equal(result.outputs.trim(), output);
    assert.match(result.calls, /diff --quiet a{40} b{40} -- scripts\/ci\/fast-publish-section\.mjs/);
  }
});

test('solo il publisher armato con handoff verificato può avanzare dopo il gate fingerprint', () => {
  assert.match(publisher, /refresh_verified: \$\{\{ steps\.verify_served_fingerprint\.outcome == 'success' \}\}/);
  const continuation = publisher.split('  continue_renderer_refresh:\n')[1];
  assert.ok(continuation);
  assert.match(continuation, /needs: \[resolve, publish\]/);
  assert.match(continuation, /github\.actor == 'consolatoliechtenstein-art' && github\.run_attempt == '1'/);
  assert.match(continuation, /inputs\.dry_run == false && startsWith\(inputs\.dispatch_nonce, 'renderer-refresh-'\)/);
  assert.match(continuation, /needs\.publish\.result == 'success' && needs\.publish\.outputs\.refresh_verified == 'true'/);
  assert.match(continuation, /Verify the refresh parent[\s\S]*?Upload renderer refresh handoff[\s\S]*?artifact-ids: \$\{\{ steps\.parent\.outputs\.artifact_id \}\}/);
  assert.match(continuation, /steps\.continuation\.outputs\.remaining != '0'[\s\S]*?inputs\[after_cursor\]=\$REFRESH_CURSOR[\s\S]*?inputs\[source_commit\]=\$SOURCE_COMMIT/);
  assert.match(publisher, /verify-served-fingerprint\.mjs write/);
  assert.match(publisher, /node scripts\/ci\/verify-served-fingerprint\.mjs "\$\{args\[@\]\}"/);
});

test('l’osservazione del dispatch non aspetta la coda del publisher', () => {
  const commands = stepCommands(workflow, 'Dispatch one bounded batch');
  const mocks = String.raw`
printf '{"selected":[{"id":"a::b"}]}' > "$RUNNER_TEMP/plan"
export REFRESH_PLAN="$RUNNER_TEMP/plan"
timeout() { shift 2; "$@"; }
gh() {
  printf '%s\n' "$*" >> "$TEST_CALLS"
  [[ "$*" == *"X-GitHub-Api-Version: 2022-11-28"* && "$*" == *"-F return_run_details=true"* ]] || return 1
  if [ "$TEST_MODE" = accepted ]; then echo '{"workflow_run_id":11}'; fi
}
`;
  const env = {
    REFRESH_AFTER_CURSOR: 'prior-cursor',
    PUBLISH_COMMIT: source,
    REFRESH_SECTION: 'frontaliere',
    REFRESH_ARTICLE_ONLY: 'false',
  };
  const accepted = runBash(commands, mocks, { ...env, TEST_MODE: 'accepted' });
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.summary, /accepted batch: \[run 11\]/);
  assert.equal(accepted.calls.trim().split('\n').length, 1);
  const ambiguous = runBash(commands, mocks, { ...env, TEST_MODE: 'ambiguous' });
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stdout, /nonce=renderer-refresh-99-1.*prior-cursor/);
  assert.equal(ambiguous.calls.trim().split('\n').length, 1);
});

test('la continuazione rifiuta un handoff con ID o commit diversi dal lotto verificato', () => {
  const commands = stepCommands(publisher, 'Match the published batch to its pinned plan');
  const mocks = String.raw`
mkdir -p "$RUNNER_TEMP/renderer-refresh-handoff"
jq -n --arg nonce "$HANDOFF_NONCE" --arg commit "$EXPECTED_COMMIT" --arg cursor "$EXPECTED_CURSOR" '
  {$nonce, publishCommit: $commit, planCommit: $commit, scope: "all", section: "frontaliere",
    articleIds: ["a", "a::b"], articleOnly: false, nextCursor: $cursor, remainingCount: 1}
' > "$RUNNER_TEMP/renderer-refresh-handoff/renderer-refresh-handoff.json"
`;
  const env = {
    EXPECTED_COMMIT: source,
    EXPECTED_CURSOR: nextCursor,
    RESOLVED_PUBLISH_COMMIT: source,
    PUBLISH_SECTION: 'frontaliere',
    PUBLISH_ARTICLE_IDS: '["a::b","a"]',
    PUBLISH_ARTICLE_ONLY: 'false',
  };
  const accepted = runBash(commands, mocks, env);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.outputs, /^cursor=frontaliere::ImE6OmIi$/m);
  assert.match(accepted.outputs, new RegExp(`^source_commit=${source}$`, 'm'));
  for (const changed of [
    { PUBLISH_ARTICLE_IDS: '["other"]' },
    { RESOLVED_PUBLISH_COMMIT: '2'.repeat(40) },
    { EXPECTED_CURSOR: 'frontaliere::ImMi' },
  ]) {
    const rejected = runBash(commands, mocks, { ...env, ...changed });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stdout, /does not match the renderer refresh handoff/);
    assert.equal(rejected.outputs, '');
  }
});

test('una continuazione esistente non si ridispatcha e una cancellata mantiene il checkpoint', () => {
  const commands = stepCommands(publisher, 'Continue the verified renderer refresh');
  const mocks = String.raw`
timeout() { shift 2; "$@"; }
sleep() { :; }
gh() {
  printf '%s\n' "$*" >> "$TEST_CALLS"
  case "$*" in
    *refresh-shared-renderer.yml/runs*)
      if [ "$TEST_MODE" = duplicate ]; then
        echo '[{"total_count":1,"workflow_runs":[{"id":12,"display_title":"refresh-shared-renderer / nonce=renderer-refresh-99-1-next"}]}]'
      else
        echo '[{"total_count":0,"workflow_runs":[]}]'
      fi ;;
    *refresh-shared-renderer.yml/dispatches*)
      [[ "$*" == *"X-GitHub-Api-Version: 2022-11-28"* && "$*" == *"-F return_run_details=true"* ]] || return 1
      if [ "$TEST_MODE" != ambiguous ]; then echo '{"workflow_run_id":12}'; fi ;;
    */runs/12)
      if [ "$TEST_MODE" = canceled ]; then
        echo '{"status":"completed","conclusion":"cancelled","display_title":"refresh-shared-renderer / nonce=renderer-refresh-99-1-next"}'
      elif [ "$TEST_MODE" = delayed ] &&
        [ "$(grep -c '/runs/12$' "$TEST_CALLS")" -eq 1 ]; then
        echo '{"status":"pending","display_title":"refresh-shared-renderer"}'
      else
        echo '{"status":"queued","display_title":"refresh-shared-renderer / nonce=renderer-refresh-99-1-next"}'
      fi ;;
    *) echo "Unexpected API call: $*" >&2; return 1 ;;
  esac
}
`;
  const env = {
    REFRESH_SCOPE: 'all',
    REFRESH_CURSOR: nextCursor,
    SOURCE_COMMIT: source,
    PARENT_CREATED: '2026-12-05T00:00:00Z',
  };
  const accepted = runBash(commands, mocks, { ...env, TEST_MODE: 'accepted' });
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.summary, /continuation: \[run 12\]/);
  assert.match(accepted.calls, /inputs\[after_cursor\]=frontaliere::ImE6OmIi/);

  const delayed = runBash(commands, mocks, { ...env, TEST_MODE: 'delayed' });
  assert.equal(delayed.status, 0, delayed.stdout + delayed.stderr);
  assert.equal((delayed.calls.match(/POST/g) || []).length, 1);
  assert.equal((delayed.calls.match(/\/runs\/12$/gm) || []).length, 2);

  const duplicate = runBash(commands, mocks, { ...env, TEST_MODE: 'duplicate' });
  assert.equal(duplicate.status, 0, duplicate.stdout + duplicate.stderr);
  assert.doesNotMatch(duplicate.calls, /POST/);

  const canceled = runBash(commands, mocks, { ...env, TEST_MODE: 'canceled' });
  assert.equal(canceled.status, 1);
  assert.match(canceled.stdout, /Continuation run 12 is not confirmed.*frontaliere::ImE6OmIi/);

  const ambiguous = runBash(commands, mocks, { ...env, TEST_MODE: 'ambiguous' });
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stdout, /Continuation not confirmed.*renderer-refresh-99-1-next/);
  assert.equal((ambiguous.calls.match(/POST/g) || []).length, 1);
});

test('il publisher accetta solo un artefatto univoco del parent owner su main dopo upload riuscito', () => {
  const commands = stepCommands(publisher, 'Verify the refresh parent and locate its handoff');
  const mocks = String.raw`
timeout() { shift 2; "$@"; }
gh() {
  printf '%s\n' "$*" >> "$TEST_CALLS"
  case "$*" in
    */runs/99/attempts/1/jobs)
      jq -cn --arg outcome "$UPLOAD_OUTCOME" '{jobs:[{name:"refresh",run_id:99,steps:[{name:"Upload renderer refresh handoff",conclusion:$outcome}]}]}' ;;
    */runs/99/attempts/1)
      jq -cn --arg repo "$GITHUB_REPOSITORY" --arg actor "$PARENT_ACTOR" --arg event "$PARENT_EVENT" --arg sha "$EXPECTED_COMMIT" '
        {id:99,run_attempt:1,event:$event,path:".github/workflows/refresh-shared-renderer.yml",
         head_branch:"main",head_sha:$sha,repository:{full_name:$repo},head_repository:{full_name:$repo},
         actor:{login:$actor},triggering_actor:{login:$actor},created_at:"2026-12-05T00:00:00Z"}' ;;
    */runs/99/artifacts*)
      jq -cn --arg name "$HANDOFF_NONCE" --arg sha "$EXPECTED_COMMIT" --argjson count "$ARTIFACT_COUNT" '
        {total_count:$count, artifacts:[{id:31, name:$name, expired:false,
         workflow_run:{id:99,head_branch:"main",head_sha:$sha}}]}' ;;
    *) echo "Unexpected API call: $*" >&2; return 1 ;;
  esac
}
`;
  const env = {
    EXPECTED_COMMIT: source,
    PARENT_ACTOR: 'consolatoliechtenstein-art',
    PARENT_EVENT: 'workflow_dispatch',
    UPLOAD_OUTCOME: 'success',
    ARTIFACT_COUNT: '1',
  };
  const accepted = runBash(commands, mocks, env);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.match(accepted.outputs, /^artifact_id=31$/m);
  const push = runBash(commands, mocks, { ...env, PARENT_ACTOR: 'merge-bot', PARENT_EVENT: 'push' });
  assert.equal(push.status, 0, push.stdout + push.stderr);
  assert.match(push.outputs, /^artifact_id=31$/m);
  for (const changed of [{ PARENT_ACTOR: 'another-owner' }, { PARENT_EVENT: 'pull_request' }, { UPLOAD_OUTCOME: 'failure' }, { ARTIFACT_COUNT: '2' }]) {
    const rejected = runBash(commands, mocks, { ...env, ...changed });
    assert.equal(rejected.status, 1);
    assert.equal(rejected.outputs, '');
  }
});
