import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notifySiteOfArticlePublication } from '../../scripts/ci/notify-site-of-article-publication.mjs';
import { readSitePublisherGitHubPat } from '../scripts/lib/corpus-github-pat.mjs';

const sha = '1'.repeat(40);
const push = {
  GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
  GITHUB_REF_NAME: 'main',
  GITHUB_EVENT_NAME: 'push',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_RUN_ID: '1234',
  GITHUB_SHA: sha,
  PUBLISHED_SOURCE_COMMIT: sha,
};

test('notifies Valerie with a first push attested to the published source', async () => {
  const status = await notifySiteOfArticlePublication(push, {
    readPat: async () => 'fixture-valerie-token',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.github.com/repos/valerielinc-ops/frontaliere-si-o-no/dispatches');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer fixture-valerie-token');
      assert.deepEqual(JSON.parse(options.body), {
        event_type: 'articles-published',
        client_payload: {
          schema_version: 1,
          source_repository: push.GITHUB_REPOSITORY,
          source_workflow: 'Publish article data API',
          source_workflow_path: '.github/workflows/publish-api.yml',
          source_run_id: '1234',
          source_run_attempt: '1',
          source_sha: sha,
          source_branch: 'main',
          source_event: 'push',
        },
      });
      return new Response(null, { status: 204 });
    },
  });
  assert.equal(status, 204);
});

test('leaves replay, reruns and adopted main snapshots to scheduled sync', async () => {
  for (const invalid of [
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REF_NAME: 'branch' },
    { GITHUB_RUN_ATTEMPT: '2' },
    { PUBLISH_API_SOURCE_COMMIT: '2'.repeat(40) },
  ]) {
    const status = await notifySiteOfArticlePublication({ ...push, ...invalid }, {
      readPat: async () => assert.fail('no credential lookup for ineligible provenance'),
      fetchImpl: async () => assert.fail('no dispatch for ineligible provenance'),
    });
    assert.equal(status, null);
  }
});

test('selects the existing site token in the client namespace', async () => {
  const token = await readSitePublisherGitHubPat({
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture',
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'fixture-google-token',
  }, {
    fetchImpl: async (url, options) => {
      assert.equal(String(url), 'https://firebaseremoteconfig.googleapis.com/v1/projects/fixture/remoteConfig');
      assert.equal(options.headers.Authorization, 'Bearer fixture-google-token');
      return Response.json({ parameters: { GITHUB_PAT: { defaultValue: { value: 'fixture-site-token' } } } });
    },
  });
  assert.equal(token, 'fixture-site-token');
});
