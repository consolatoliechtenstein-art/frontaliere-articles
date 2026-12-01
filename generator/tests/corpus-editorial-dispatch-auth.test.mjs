import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchEditorialWorkflow } from '../../scripts/ci/dispatch-corpus-editorial-workflow.mjs';
import { readCorpusGitHubPat } from '../scripts/lib/corpus-github-pat.mjs';

const repository = 'consolatoliechtenstein-art/frontaliere-articles';
const payload = { ref: 'main', inputs: { chain_depth: '1' } };

test('dispatches both standard and canton generation workflow files with server credentials', async () => {
  for (const workflow of ['generate-article.yml', 'generate-article-ti.yml']) {
    const status = await dispatchEditorialWorkflow({ repository, workflow, payload }, {
      readPat: async () => 'fixture-token',
      fetchImpl: async (url, options) => {
        assert.equal(url, `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`);
        assert.equal(options.headers.Authorization, 'Bearer fixture-token');
        assert.equal(options.method, 'POST');
        assert.equal(options.redirect, 'error');
        assert.deepEqual(JSON.parse(options.body), payload);
        return new Response(null, { status: 204 });
      },
    });
    assert.equal(status, 204);
  }
});

test('rejects a foreign repo, workflow or ref before requesting a credential', async () => {
  const target = { repository, workflow: 'generate-article.yml', payload };
  const forbidden = [
    { repository: 'unrelated/repo' },
    { workflow: 'issue-triage.yml' },
    { workflow: 'generate-article-../ti.yml' },
    { payload: { ...payload, ref: 'other-branch' } },
  ];
  for (const invalid of forbidden) {
    await assert.rejects(dispatchEditorialWorkflow({ ...target, ...invalid }, {
      readPat: async () => assert.fail('credential must not be requested'),
      fetchImpl: async () => assert.fail('request must not be sent'),
    }), /Editorial dispatch target unavailable/);
  }
});

test('uses the short-lived Google token to read the server template without a service account key', async () => {
  const pat = await readCorpusGitHubPat({
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture-project',
  }, {
    getAccessToken: async () => assert.fail('service account key must not be used'),
    fetchImpl: async (url, options) => {
      assert.equal(url.origin, 'https://firebaseremoteconfig.googleapis.com');
      assert.equal(url.pathname, '/v1/projects/fixture-project/namespaces/firebase-server/remoteConfig');
      assert.equal(url.searchParams.get('project'), 'projects/fixture-project');
      assert.equal(options.headers.Authorization, 'Bearer google-fixture');
      return Response.json({
        parameterGroups: {
          corpus: {
            parameters: {
              GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART: { defaultValue: { value: 'pat-fixture' } },
            },
          },
        },
      });
    },
  });
  assert.equal(pat, 'pat-fixture');
});

test('rejects a federated token with no project before making a request', async () => {
  await assert.rejects(readCorpusGitHubPat({
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
  }, {
    fetchImpl: async () => assert.fail('request must not be sent'),
  }), /^Error: corpus_server_remote_config_auth_unavailable$/);
});
