import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The publishers source shard-git-helpers.sh through a path RELATIVE to the
// repository root and then `cd` into a staging clone before calling its
// functions. Resolving BASH_SOURCE[0] inside a function re-reads that relative
// path against the clone ("cd: scripts/lib: No such file or directory", then
// "Cannot find module '/corpus-repository.mjs'"). These tests source the file
// the same way, move away, and call the functions that locate a sibling module.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const HELPERS_REL = 'scripts/lib/shard-git-helpers.sh';
const HELPERS_DIR = realpathSync(join(repoRoot, 'scripts/lib'));

function runFromElsewhere(statements, env = {}) {
  const elsewhere = mkdtempSync(join(tmpdir(), 'shard-helpers-cwd-'));
  try {
    const script = `set -uo pipefail; source "${HELPERS_REL}"; cd "${elsewhere}"; ${statements}`;
    return execFileSync('bash', ['-c', script], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } finally {
    rmSync(elsewhere, { recursive: true, force: true });
  }
}

test('no function re-derives the helper directory from BASH_SOURCE', () => {
  const source = readFileSync(join(repoRoot, HELPERS_REL), 'utf8');
  const uses = source
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#') && line.includes('BASH_SOURCE'));
  assert.deepEqual(uses, [
    'SHARD_GIT_HELPERS_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"',
  ]);
});

test('SHARD_GIT_HELPERS_DIR is absolute and survives a cd after a relative source', () => {
  const dir = runFromElsewhere('printf "%s" "$SHARD_GIT_HELPERS_DIR"');
  assert.ok(isAbsolute(dir), `expected an absolute path, got ${dir}`);
  assert.equal(realpathSync(dir), HELPERS_DIR);
});

test('shard_corpus_owner finds corpus-repository.mjs after a cd', () => {
  const out = runFromElsewhere('shard_corpus_owner', {
    GITHUB_REPOSITORY: 'example-owner/example-repo',
  });
  assert.equal(out, 'example-owner');
});

test('shard_use_editorial_https_credentials points at an existing absolute helper after a cd', () => {
  const out = runFromElsewhere(
    'shard_use_editorial_https_credentials; printf "%s" "$EDITORIAL_CREDENTIAL_HELPER"',
  );
  assert.ok(isAbsolute(out), `expected an absolute path, got ${out}`);
  assert.ok(existsSync(out), `credential helper does not exist: ${out}`);
  assert.equal(relative(HELPERS_DIR, realpathSync(out)), 'editorial-shard-git-credential.mjs');
});

test('shard_push_token_for_repo resolves the owner PAT variable after a cd', () => {
  const patEnv = execFileSync('node', [join(HELPERS_DIR, 'corpus-repository.mjs'), 'pat-env'], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'example-owner/example-repo' },
  }).trim();
  const out = runFromElsewhere(
    'shard_push_token_for_repo "git@github.com:example-owner/frontaliere-articolifrontaliere-it.git"',
    {
      GITHUB_REPOSITORY: 'example-owner/example-repo',
      SHARD_PUSH_PAT: '',
      GITHUB_PAT: 'site-token',
      [patEnv]: 'owner-token',
    },
  );
  assert.equal(out, 'owner-token');
});
