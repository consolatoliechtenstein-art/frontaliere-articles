import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FALLBACK_REPOSITORY,
  HISTORICAL_CORPUS_OWNERS,
  corpusOwner,
  corpusPagesBase,
  corpusPat,
  corpusPatEnvName,
  corpusRepoName,
  corpusRepository,
  corpusTrustedOwners,
  trustedActorRegExp,
} from '../../scripts/lib/corpus-repository.mjs';

const MODULE = fileURLToPath(new URL('../../scripts/lib/corpus-repository.mjs', import.meta.url));

test('GITHUB_REPOSITORY ben formato vince sul ripiego', () => {
  const env = { GITHUB_REPOSITORY: 'acme-corp/corpus.repo' };
  assert.equal(corpusRepository(env), 'acme-corp/corpus.repo');
  assert.equal(corpusOwner(env), 'acme-corp');
  assert.equal(corpusRepoName(env), 'corpus.repo');
  assert.equal(corpusPagesBase(env), 'https://acme-corp.github.io/corpus.repo');
  assert.equal(corpusPatEnvName(env), 'GITHUB_PAT_ACME_CORP');
  assert.equal(corpusPat({ ...env, GITHUB_PAT_ACME_CORP: 'tok' }), 'tok');
});

test('valore assente o malformato ricade sul ripiego', () => {
  for (const GITHUB_REPOSITORY of [undefined, '', 'solo-owner', 'a/b/c', ' ', '/repo', 'owner/']) {
    assert.equal(corpusRepository({ GITHUB_REPOSITORY }), FALLBACK_REPOSITORY, String(GITHUB_REPOSITORY));
  }
  assert.equal(corpusPagesBase({}), 'https://consolatoliechtenstein-art.github.io/frontaliere-articles');
  assert.equal(corpusPatEnvName({}), 'GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART');
  assert.equal(corpusPat({}), '');
  assert.equal(corpusPat({ CORPUS_RUNTIME_PAT: 'rt' }), 'rt');
  assert.equal(corpusPat({ CORPUS_RUNTIME_PAT: 'rt', GITHUB_PAT_CONSOLATOLIECHTENSTEIN_ART: 'own' }), 'own');
});

test('allowlist: solo l\'owner corrente, mai l\'account storico', () => {
  const env = {};
  assert.deepEqual(corpusTrustedOwners(env), [corpusOwner(env)]);
  const re = trustedActorRegExp({ env });
  for (const login of [corpusOwner(env), 'valerielinc-ops', 'claude[bot]', 'github-actions[bot]']) {
    assert.ok(re.test(login), login);
  }
  // L'account sospeso il 2026-11-29 resta solo per leggere i riferimenti storici:
  // un login che non controlliamo piu' non firma claim, lease o PR del ciclo.
  for (const login of HISTORICAL_CORPUS_OWNERS) assert.ok(!re.test(login), login);
  assert.ok(!re.test('someone-else'));
  assert.ok(!re.test(`x${corpusOwner(env)}`));
  // Un elenco vuoto non apre un'alternativa vuota: il login '' non passa.
  const none = trustedActorRegExp({ owners: [] });
  assert.ok(!none.test(''));
  assert.ok(!none.test(corpusOwner(env)));
  assert.ok(none.test('valerielinc-ops'));
});

test('CLI per gli script shell', () => {
  const run = (field, env = {}) => execFileSync(process.execPath, [MODULE, field], {
    env: { PATH: process.env.PATH, ...env }, encoding: 'utf8',
  }).trim();
  assert.equal(run('owner'), 'consolatoliechtenstein-art');
  assert.equal(run('repository', { GITHUB_REPOSITORY: 'o/r' }), 'o/r');
  assert.equal(run('pat-env', { GITHUB_REPOSITORY: 'o-x/r' }), 'GITHUB_PAT_O_X');
  assert.equal(run('pages-base', { GITHUB_REPOSITORY: 'O/r' }), 'https://o.github.io/r');
  assert.throws(() => run('nope'), /uso:/u);
});
