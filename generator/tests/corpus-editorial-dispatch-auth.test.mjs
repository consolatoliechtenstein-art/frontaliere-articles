import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchEditorialWorkflow } from '../../scripts/ci/dispatch-corpus-editorial-workflow.mjs';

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
