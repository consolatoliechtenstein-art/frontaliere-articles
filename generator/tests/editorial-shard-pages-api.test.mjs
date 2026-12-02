import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editorialShardPagesRequest } from '../../scripts/ci/editorial-shard-pages-api.mjs';

const repo = 'consolatoliechtenstein-art/frontaliere-articolifrontaliere-it';
const commit = 'a'.repeat(40);
const operations = {
  latest: ['GET', `https://api.github.com/repos/${repo}/pages/builds/latest`, 'Bearer fixture', { status: 'built', commit }],
  rebuild: ['POST', `https://api.github.com/repos/${repo}/pages/builds`, 'Bearer fixture', 201],
  probe: ['GET', `https://github.com/${repo}.git/info/refs?service=git-receive-pack`, 'Basic eC1hY2Nlc3MtdG9rZW46Zml4dHVyZQ==', 200],
};

for (const [action, [method, target, header, expected]] of Object.entries(operations)) {
  test(`editorial shard: ${action} authenticates only to the expected endpoint`, async () => {
    assert.deepEqual(await editorialShardPagesRequest(action, repo, {
      readPat: async () => 'fixture',
      fetchImpl: async (url, options) => {
        assert.equal(url, target);
        assert.equal(options.method, method);
        assert.equal(options.headers.Authorization, header);
        assert.equal(options.redirect, 'error');
        return action === 'latest'
          ? Response.json({ status: 'built', commit, untrusted: 'omit' })
          : new Response(null, { status: expected });
      },
    }), expected);
  });
}

test('rejects other targets and operations before loading a credential', async () => {
  const deps = { readPat: async () => assert.fail('unexpected credential read') };
  await assert.rejects(editorialShardPagesRequest('latest', repo.replace('-it', '-es'), deps), /Unexpected editorial shard/);
  await assert.rejects(editorialShardPagesRequest('latest', repo.replace('consolatoliechtenstein-art', 'valerielinc-ops'), deps), /Unexpected editorial shard/);
  await assert.rejects(editorialShardPagesRequest('delete', repo, deps), /Unexpected Pages operation/);
});
