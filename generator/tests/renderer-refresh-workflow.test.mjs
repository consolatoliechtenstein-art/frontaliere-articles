import { readFileSync } from 'node:fs';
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
  assert.match(workflow, /^concurrency:\n  group: refresh-shared-renderer\n  cancel-in-progress: false/m);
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
  assert.match(workflow, /hard_deadline=\$\(\(wait_started \+ 8400\)\)/);
  assert.match(workflow, /if \[ "\$conclusion" != success \]; then[\s\S]*?exit 1[\s\S]*?if \[ "\$\(jq -r '\.remainingCount' "\$REFRESH_PLAN"\)" -gt 0 \]; then/);
  assert.match(workflow, /Verify the article is actually readable" and \.conclusion == "success"/);
  assert.match(publisher, /verify-served-fingerprint\.mjs write/);
  assert.match(publisher, /node scripts\/ci\/verify-served-fingerprint\.mjs "\$\{args\[@\]\}"/);
});

test('il cursore continua automaticamente dopo un batch verificato', () => {
  assert.match(workflow, /if \[ "\$\(jq -r '\.remainingCount' "\$REFRESH_PLAN"\)" -gt 0 \]; then[\s\S]*?workflows\/refresh-shared-renderer\.yml\/dispatches/);
  assert.match(workflow, /inputs\[after_cursor\]=\$\(jq -r '\.nextCursor' "\$REFRESH_PLAN"\)/);
  assert.match(workflow, /inputs\[scope\]=\$REFRESH_SCOPE/);
  assert.match(workflow, /inputs\[after_cursor\][\s\S]*inputs\[source_commit\]=\$SOURCE_COMMIT/);
  assert.match(workflow, /inputs\[dry_run\]=false/);
});
