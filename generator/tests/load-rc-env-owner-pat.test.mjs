import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  EXPECTED_ABSENT_RC_KEYS,
  RC_TO_ENV,
  flattenServerTemplate,
  isServerRcMapping,
  rcMappingEnvKeys,
  serverRcEntriesRequested,
} from '../scripts/load-rc-env.mjs';
import { readCorpusGitHubPat, readSitePublisherGitHubPat } from '../scripts/lib/corpus-github-pat.mjs';

const LOADER = fileURLToPath(new URL('../scripts/load-rc-env.mjs', import.meta.url));
const OWNER_PAT_KEY = 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART';

test('the owner PAT is a server-namespace mapping delivered as CORPUS_RUNTIME_PAT, behind an opt-in', () => {
  const mapping = RC_TO_ENV[OWNER_PAT_KEY];
  assert.equal(isServerRcMapping(mapping), true);
  assert.equal(mapping.source, 'server');
  assert.equal(mapping.optIn, 'CORPUS_RC_LOAD_OWNER_PAT');
  assert.deepEqual(rcMappingEnvKeys(mapping), ['CORPUS_RUNTIME_PAT']);
  assert.deepEqual(rcMappingEnvKeys(['A', 'B']), ['A', 'B']);
  assert.equal(isServerRcMapping(['A']), false);
});

test('the suspended account token is no longer mapped anywhere', () => {
  assert.equal(Object.hasOwn(RC_TO_ENV, 'GITHUB_PAT_NANAKO'), false);
  assert.equal(EXPECTED_ABSENT_RC_KEYS.has('GITHUB_PAT_NANAKO'), false);
  assert.ok(!JSON.stringify(RC_TO_ENV).includes('GITHUB_PAT_NANAKO'));
});

test('server entries are requested only by the exact opt-in value', () => {
  assert.equal(serverRcEntriesRequested({}), false);
  assert.equal(serverRcEntriesRequested({ CORPUS_RC_LOAD_OWNER_PAT: 'true' }), false);
  assert.equal(serverRcEntriesRequested({ CORPUS_RC_LOAD_OWNER_PAT: '1' }), true);
});

test('grouped server parameters are flattened without losing top-level ones', () => {
  const flat = flattenServerTemplate({
    parameters: { TOP: { defaultValue: { value: 'a' } } },
    parameterGroups: { corpus: { parameters: { [OWNER_PAT_KEY]: { defaultValue: { value: 'pat' } } } } },
  });
  assert.deepEqual(Object.keys(flat.parameters).sort(), [OWNER_PAT_KEY, 'TOP'].sort());
});

function runLoader(t, { optIn, serverTemplate }) {
  const dir = mkdtempSync(join(tmpdir(), 'rc-owner-pat-'));
  const githubEnv = join(dir, 'github-env');
  const requests = join(dir, 'requests.json');
  writeFileSync(githubEnv, '');
  const stub = join(dir, 'stub.mjs');
  writeFileSync(stub, `
import { appendFileSync } from 'node:fs';
const clientTemplate = ${JSON.stringify({ parameters: { BING_API_KEY: { defaultValue: { value: 'client-value' } } } })};
const serverTemplate = ${JSON.stringify(serverTemplate)};
globalThis.fetch = async (url, options) => {
  const target = new URL(String(url));
  appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ path: target.pathname, project: target.searchParams.get('project'), auth: options?.headers?.Authorization }) + '\\n');
  if (target.origin !== 'https://firebaseremoteconfig.googleapis.com') throw new Error('unexpected origin');
  const body = target.pathname.includes('/namespaces/firebase-server/') ? serverTemplate : clientTemplate;
  if (!body) return new Response('{}', { status: 404 });
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};
`);
  const env = {
    PATH: process.env.PATH,
    GITHUB_ENV: githubEnv,
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'federated-fixture',
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture-project',
  };
  if (optIn) env.CORPUS_RC_LOAD_OWNER_PAT = optIn;
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, LOADER], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const seen = readFileSync(requests, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { githubEnv: readFileSync(githubEnv, 'utf8'), seen, stdout: result.stdout };
}

const groupedServerTemplate = {
  parameterGroups: { corpus: { parameters: { [OWNER_PAT_KEY]: { defaultValue: { value: 'owner-pat-fixture' } } } } },
};

test('with the opt-in the federated loader exports the owner PAT from the server template only', (t) => {
  const { githubEnv, seen, stdout } = runLoader(t, { optIn: '1', serverTemplate: groupedServerTemplate });
  assert.match(githubEnv, /^CORPUS_RUNTIME_PAT<<FRONTALIERE_CORPUS_RUNTIME_PAT_EOF\nowner-pat-fixture\nFRONTALIERE_CORPUS_RUNTIME_PAT_EOF$/m);
  assert.match(githubEnv, /BING_API_KEY<</);
  const server = seen.filter((request) => request.path.includes('/namespaces/firebase-server/'));
  assert.equal(server.length, 1);
  assert.equal(server[0].project, 'projects/fixture-project');
  assert.equal(server[0].auth, 'Bearer federated-fixture');
  assert.match(stdout, /::add-mask::owner-pat-fixture/);
  assert.doesNotMatch(githubEnv, /GITHUB_PAT_NANAKO/);
});

test('without the opt-in the server namespace is never read and the PAT stays out of GITHUB_ENV', (t) => {
  const { githubEnv, seen } = runLoader(t, { serverTemplate: groupedServerTemplate });
  assert.doesNotMatch(githubEnv, /CORPUS_RUNTIME_PAT/);
  assert.deepEqual(seen.filter((request) => request.path.includes('/namespaces/firebase-server/')), []);
  assert.match(githubEnv, /BING_API_KEY<</);
});

test('an unreadable server namespace leaves the client values loaded and the PAT unset (never breaks the job)', (t) => {
  const { githubEnv } = runLoader(t, { optIn: '1', serverTemplate: null });
  assert.doesNotMatch(githubEnv, /CORPUS_RUNTIME_PAT/);
  assert.match(githubEnv, /BING_API_KEY<</);
});

test('the direct PAT reader retries transient Remote Config failures with the loader retry policy', async () => {
  const requests = [];
  const waits = [];
  const token = await readCorpusGitHubPat({
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'fixture-google-token',
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture-project',
  }, {
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(String(url)), auth: options.headers.Authorization });
      if (requests.length === 1) {
        return new Response(JSON.stringify({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }), { status: 403 });
      }
      if (requests.length === 2) throw new TypeError('fetch failed');
      if (requests.length === 3) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({
        parameterGroups: {
          corpus: { parameters: { [OWNER_PAT_KEY]: { defaultValue: { value: 'fixture-owner-token' } } } },
        },
      }), { status: 200 });
    },
    sleepImpl: async (ms) => waits.push(ms),
  });

  assert.equal(token, 'fixture-owner-token');
  assert.equal(requests.length, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.match(requests[0].url.pathname, /\/namespaces\/firebase-server\/remoteConfig$/);
  assert.equal(requests[0].url.searchParams.get('project'), 'projects/fixture-project');
  assert.equal(requests[0].auth, 'Bearer fixture-google-token');
});

test('the site publisher PAT reader shares transient retries but keeps hard 403s fail-fast', async () => {
  const waits = [];
  let calls = 0;
  const token = await readSitePublisherGitHubPat({
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'fixture-google-token',
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture-project',
  }, {
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({
        parameters: { GITHUB_PAT: { defaultValue: { value: 'fixture-site-token' } } },
      }), { status: 200 });
    },
    sleepImpl: async (ms) => waits.push(ms),
  });
  assert.equal(token, 'fixture-site-token');
  assert.equal(calls, 2);
  assert.deepEqual(waits, [1000]);

  calls = 0;
  waits.length = 0;
  await assert.rejects(readSitePublisherGitHubPat({
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'fixture-google-token',
    CORPUS_REMOTE_CONFIG_PROJECT_ID: 'fixture-project',
  }, {
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), { status: 403 });
    },
    sleepImpl: async (ms) => waits.push(ms),
  }), /site_publisher_remote_config_auth_unavailable/);
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});
