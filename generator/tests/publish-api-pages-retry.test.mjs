import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/publish-api.yml'), 'utf8');

function stepBlock(id) {
  const lines = WORKFLOW.split('\n');
  const start = lines.findIndex((line) => line === `      - id: ${id}` || line === `      - name: ${id}`);
  assert.notEqual(start, -1, `${id}: step assente`);
  const end = lines.findIndex((line, index) => index > start && /^      - (?:name:|id:|uses:)/.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join('\n');
}

test('Pages deploy gets one retry on the same artifact and gates every later publisher step', () => {
  const first = stepBlock('deploy');
  const retry = stepBlock('Retry Pages deployment once after a failed attempt');
  const artifactName = 'artifact_name: github-pages-${{ github.run_attempt }}';

  assert.match(first, /if: env\.PUBLISH_API_SKIP != 'true'/);
  assert.match(first, /continue-on-error: true/);
  assert.match(first, /uses: actions\/deploy-pages@v5/);
  assert.ok(first.includes(artifactName));

  assert.match(retry, /if: success\(\) && steps\.deploy\.outcome == 'failure'/);
  assert.match(retry, /uses: actions\/deploy-pages@v5/);
  assert.ok(retry.includes(artifactName));
  assert.doesNotMatch(retry, /continue-on-error/);
  assert.match(
    WORKFLOW,
    /url: \$\{\{ steps\.deploy_retry\.outputs\.page_url \|\| steps\.deploy\.outputs\.page_url \}\}/,
  );

  const deployed = "steps.deploy.outcome == 'success' || steps.deploy_retry.outcome == 'success'";
  for (const name of [
    'Verify source is still current before edge upload',
    'Verify source before edge document publish',
    'Push the article sitemaps and the blog index to the edge',
    'Verify source is still current before edge flip',
    'Publish the canton sections release to the edge',
    'Authenticate Remote Config for the site notification',
  ]) {
    assert.ok(stepBlock(name).includes(deployed), `${name}: deve attendere un deploy Pages riuscito`);
  }
  assert.equal((WORKFLOW.split(deployed).length - 1), 6, 'tutti e soli i sei consumer del deploy devono accettare il retry');
});
