import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repoRoot, 'scripts/ci/fast-publish-section-push-range.sh');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

/** Esegue lo script vero in una directory vuota e ne legge $GITHUB_OUTPUT. */
function run(env) {
  const dir = mkdtempSync(path.join(tmpdir(), 'fps-push-range-'));
  try {
    const out = path.join(dir, 'out');
    writeFileSync(out, '');
    const result = spawnSync('bash', [script], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: out, ...env },
    });
    return { status: result.status, stdout: result.stdout + result.stderr, output: readFileSync(out, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('push: before/after dell evento e source push-event', () => {
  const r = run({ EVENT_NAME: 'push', PUSH_BEFORE: A, PUSH_AFTER: B });
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.output, `before=${A}\nafter=${B}\nsource=push-event\n`);
});

test('dispatch senza range: before/after vuoti e source vuota', () => {
  const r = run({ EVENT_NAME: 'workflow_dispatch' });
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.output, 'before=\nafter=\nsource=\n');
});

test('dispatch con range esplicito: coppia completa di SHA, altrimenti errore', () => {
  const ok = run({ EVENT_NAME: 'workflow_dispatch', DISPATCH_PUSH_BEFORE: A, DISPATCH_PUSH_AFTER: B });
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.output, `before=${A}\nafter=${B}\nsource=dispatch-input\n`);
  const half = run({ EVENT_NAME: 'workflow_dispatch', DISPATCH_PUSH_BEFORE: A });
  assert.equal(half.status, 1);
  assert.match(half.stdout, /push_before\/push_after richiedono una provenienza completa/u);
  assert.equal(half.output, '', 'nessun output parziale');
  assert.equal(run({ EVENT_NAME: 'workflow_dispatch', DISPATCH_PUSH_BEFORE: 'abc', DISPATCH_PUSH_AFTER: B }).status, 1);
});

test('dispatch con source_commit: SHA completa e source_main_commit identica', () => {
  const short = run({ EVENT_NAME: 'workflow_dispatch', SOURCE_COMMIT_INPUT: 'abc' });
  assert.equal(short.status, 1);
  assert.match(short.stdout, /source_commit richiede una SHA completa/u);
  const noMain = run({ EVENT_NAME: 'workflow_dispatch', SOURCE_COMMIT_INPUT: A });
  assert.equal(noMain.status, 1);
  assert.match(noMain.stdout, /source_main_commit e' obbligatorio/u);
  const differ = run({ EVENT_NAME: 'workflow_dispatch', SOURCE_COMMIT_INPUT: A, SOURCE_MAIN_COMMIT_INPUT: B });
  assert.equal(differ.status, 1);
  assert.match(differ.stdout, /deve coincidere con source_main_commit/u);
});

test('workflow_run: HEAD non valida o evento non supportato falliscono, schedule passa senza range', () => {
  const bad = run({ EVENT_NAME: 'workflow_run', WORKFLOW_RUN_HEAD_SHA: 'xyz', WORKFLOW_RUN_EVENT: 'push' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /workflow_run head SHA non valido/u);
  const unsupported = run({ EVENT_NAME: 'workflow_run', WORKFLOW_RUN_HEAD_SHA: A, WORKFLOW_RUN_EVENT: 'release' });
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stdout, /workflow_run event non supportato: release/u);
  const schedule = run({ EVENT_NAME: 'workflow_run', WORKFLOW_RUN_HEAD_SHA: A, WORKFLOW_RUN_EVENT: 'schedule' });
  assert.equal(schedule.status, 0, schedule.stdout);
  assert.equal(schedule.output, 'before=\nafter=\nsource=\n');
});
