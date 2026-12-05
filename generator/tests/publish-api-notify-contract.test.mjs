/**
 * Contratto del repository_dispatch emesso dal publisher.
 *
 * Il sito deve poter distinguere la run Publish article data API che ha
 * pubblicato la superficie da un repository_dispatch generico. Il payload è
 * volutamente bounded: event_type più il solo set di attestazione previsto,
 * senza credenziali, override o materiale del corpus.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/publish-api.yml'), 'utf8');

function stepBlock(name) {
  const lines = WORKFLOW.split('\n');
  const start = lines.findIndex((line) => line === `      - name: ${name}`);
  assert.notEqual(start, -1, `${name}: step assente`);
  const end = lines.findIndex((line, index) => index > start && /^      - (?:name:|uses:)/.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

test('notifica soltanto il primo push su main dopo deploy ed edge riusciti', () => {
  const auth = stepBlock('Authenticate Remote Config for the site notification');
  const condition = auth.replace(/\s+/g, ' ');
  for (const requirement of [
    "env.PUBLISH_API_SKIP != 'true'",
    "steps.deploy.outcome == 'success' || steps.deploy_retry.outcome == 'success'",
    "steps.publish_edge.outcome == 'success'",
    "github.event_name == 'push'",
    'github.run_attempt == 1',
    "github.ref == 'refs/heads/main'",
  ]) {
    assert.ok(condition.includes(requirement), requirement);
  }
  assert.match(auth, /create_credentials_file: false/);
  assert.match(auth, /continue-on-error: true/);

  const notify = stepBlock('Notify the site');
  assert.match(notify, /if: steps\.site_notify_auth\.outcome == 'success'/);
  assert.match(notify, /continue-on-error: true/);
  assert.match(notify, /CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: \$\{\{ steps\.site_notify_auth\.outputs\.access_token \}\}/);
  assert.match(notify, /PUBLISHED_SOURCE_COMMIT: \$\{\{ needs\.source_preflight\.outputs\.source_commit \}\}/);
  assert.match(notify, /run: node scripts\/ci\/notify-site-of-article-publication\.mjs/);
  assert.doesNotMatch(notify, /SITE_REPO_PAT|GITHUB_ENV|GITHUB_OUTPUT/);
});
