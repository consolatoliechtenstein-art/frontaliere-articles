import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TESTS_WORKFLOW = readFileSync(path.join(ROOT, '.github/workflows/tests.yml'), 'utf8');
const ACTIONLINT_CONFIG = readFileSync(path.join(ROOT, '.github/actionlint.yaml'), 'utf8');
const QUEUE_ALLOWLISTED_WORKFLOWS = [
  '.github/workflows/translate-queue-recovery-watchdog.yml',
  '.github/workflows/translate-queue-recovery.yml',
  '.github/workflows/translate-pending.yml',
  '.github/workflows/publish-api.yml',
  '.github/workflows/generate-article.yml',
  '.github/workflows/generate-article-core.yml',
  '.github/workflows/fast-publish-article.yml',
  '.github/workflows/fast-publish-section.yml',
  '.github/workflows/reconcile-section-pages.yml',
  '.github/workflows/reconcile-article-shards.yml',
  '.github/workflows/refresh-shared-renderer.yml',
];

test('required PR check validates every workflow and ShellChecks changed workflow scripts', () => {
  assert.match(TESTS_WORKFLOW, /uses: actions\/setup-go@v6/);
  assert.match(TESTS_WORKFLOW, /go-version: '1\.26\.1'/);
  assert.match(TESTS_WORKFLOW, /go install github\.com\/rhysd\/actionlint\/cmd\/actionlint@v1\.7\.12/);
  assert.match(
    TESTS_WORKFLOW,
    /name: Lint GitHub Actions workflow syntax and expressions[\s\S]+?set -euo pipefail[\s\S]+?git ls-files -z -- '\.github\/workflows\/\*\.yml' '\.github\/workflows\/\*\.yaml' \| timeout --kill-after=10 180 xargs -0 -r actionlint -shellcheck= -config-file \.github\/actionlint\.yaml/,
  );
  assert.match(
    TESTS_WORKFLOW,
    /name: ShellCheck changed GitHub Actions workflows[\s\S]+?compare_head=HEAD[\s\S]+?PREFLIGHT_PR_HEAD_REVISION[\s\S]+?if ! git diff --name-only -z "\$base\.\.\.\$compare_head"[\s\S]+?> "\$changed_workflows_file"; then[\s\S]+?::error::Impossibile calcolare la diff[\s\S]+?if \[ -f "\$workflow" \][\s\S]+?actionlint -config-file \.github\/actionlint\.yaml "\$\{changed_workflows\[@\]\}"/,
  );
  assert.match(
    TESTS_WORKFLOW,
    /if \[ "\$\{PREFLIGHT_EVENT_NAME:-\}" = 'pull_request' \]; then[\s\S]+?compare_head="\$\{PREFLIGHT_PR_HEAD_REVISION:-\}"/,
  );
  assert.match(
    TESTS_WORKFLOW,
    /elif \[ -n "\$\{PREFLIGHT_DISPATCH_HEAD_REVISION:-\}" \]; then[\s\S]+?compare_head="\$PREFLIGHT_DISPATCH_HEAD_REVISION"/,
  );
  assert.match(TESTS_WORKFLOW, /pull_request\) base="\$\{PREFLIGHT_PR_BASE_REVISION:-\}"/);
  assert.match(TESTS_WORKFLOW, /push\) base="\$\{PREFLIGHT_PUSH_BASE_REVISION:-\}"/);
  assert.match(TESTS_WORKFLOW, /workflow_dispatch\) base="\$\{PREFLIGHT_DISPATCH_BASE_REVISION:-\}"/);
  assert.match(TESTS_WORKFLOW, /PREFLIGHT_DISPATCH_BASE_REVISION: \$\{\{ inputs\.base_sha \}\}/);
  assert.match(TESTS_WORKFLOW, /PREFLIGHT_PR_HEAD_REVISION: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(TESTS_WORKFLOW, /PREFLIGHT_DISPATCH_HEAD_REVISION: \$\{\{ inputs\.head_sha \}\}/);
  assert.match(
    TESTS_WORKFLOW,
    /- name: Setup isolated article source runtime\s+if: \$\{\{ !cancelled\(\) \}\}\s+uses: \.\/\.github\/actions\/setup-article-source-runtime/,
  );
  assert.equal(
    (ACTIONLINT_CONFIG.match(/unexpected key "queue"/g) || []).length,
    QUEUE_ALLOWLISTED_WORKFLOWS.length,
  );
  for (const workflow of QUEUE_ALLOWLISTED_WORKFLOWS) {
    assert.match(ACTIONLINT_CONFIG, new RegExp(`${workflow.replaceAll('.', '\\.')}:`));
  }
});

test('il lint dei workflow ha un timeout esplicito e un messaggio chiaro', () => {
  const start = TESTS_WORKFLOW.indexOf('- name: Lint GitHub Actions workflow syntax and expressions');
  assert.notEqual(start, -1);
  const end = TESTS_WORKFLOW.indexOf('\n      - name:', start + 1);
  const step = TESTS_WORKFLOW.slice(start, end === -1 ? undefined : end);
  assert.match(step, /timeout-minutes: 5/);
  // `timeout` FUORI da xargs: dentro, xargs riscrive ogni exit in 123 e il
  // ramo del 124 non scattava mai.
  assert.match(step, /timeout --kill-after=10 180 xargs -0 -r actionlint/);
  assert.match(step, /::warning::actionlint ha superato il timeout/);
});

/**
 * 2026-12-05: un actionlint scaduto (124/137) faceva fallire lo step, che
 * saltava `Resolve PR` e quindi il gate di review. Il solo timeout e' ora un
 * warning; un errore vero di actionlint resta rosso. Eseguito, non greppato:
 * `timeout` e `actionlint` finti in PATH.
 */
test('lint dei workflow: il timeout e\' un warning, un errore di actionlint resta rosso', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const lines = TESTS_WORKFLOW.split('\n');
  const runOf = (name) => {
    const start = lines.indexOf(`      - name: ${name}`);
    assert.notEqual(start, -1, name);
    const runAt = lines.findIndex((line, i) => i > start && line === '        run: |');
    const body = [];
    for (let i = runAt + 1; i < lines.length; i++) {
      if (lines[i].trim() && !lines[i].startsWith('          ')) break;
      body.push(lines[i].slice(10));
    }
    return body.join('\n');
  };
  for (const name of ['Lint GitHub Actions workflow syntax and expressions', 'ShellCheck changed GitHub Actions workflows']) {
    for (const [timeoutBody, lintCode, expectedZero, annotation] of [
      ['exit 124', 0, true, /::warning::/],
      ['exit 137', 0, true, /::warning::/],
      ['shift; shift; exec "$@"', 1, false, null],
      ['shift; shift; exec "$@"', 0, true, null],
    ]) {
      const dir = mkdtempSync(path.join(tmpdir(), 'actionlint-timeout-'));
      try {
        mkdirSync(path.join(dir, 'bin'));
        // Repository finto con un solo commit e un workflow: lo step non ha
        // `HEAD^`, quindi elenca i workflow tracciati e arriva sempre al
        // linter. Senza, in CI lo step eredita i `PREFLIGHT_*` del job, non
        // trova workflow cambiati ed esce 0 prima del linter (main rosso il
        // 2026-12-05 dopo #128).
        const repo = path.join(dir, 'repo');
        mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
        writeFileSync(path.join(repo, '.github/workflows/x.yml'), 'on: push\n');
        writeFileSync(path.join(repo, '.github/actionlint.yaml'), '');
        const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
        for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '--no-gpg-sign', '-m', 'x']]) {
          const g = spawnSync('git', args, { cwd: repo, env: gitEnv, encoding: 'utf8' });
          assert.equal(g.status, 0, g.stderr);
        }
        const ran = path.join(dir, 'actionlint-ran');
        writeFileSync(path.join(dir, 'bin/actionlint'), `#!/bin/sh\n: > '${ran}'\nexit ${lintCode}\n`);
        writeFileSync(path.join(dir, 'bin/timeout'), `#!/bin/sh\n${timeoutBody}\n`);
        chmodSync(path.join(dir, 'bin/actionlint'), 0o755);
        chmodSync(path.join(dir, 'bin/timeout'), 0o755);
        writeFileSync(path.join(dir, 'step.sh'), runOf(name));
        const env = Object.fromEntries(Object.entries(gitEnv).filter(([key]) => !key.startsWith('PREFLIGHT_')));
        const r = spawnSync('bash', [path.join(dir, 'step.sh')], {
          cwd: repo,
          encoding: 'utf8',
          env: { ...env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`, PREFLIGHT_EVENT_NAME: 'push', RUNNER_TEMP: dir },
        });
        const detail = `${name} / ${timeoutBody} / actionlint ${lintCode}: exit ${r.status}\n${r.stdout}${r.stderr}`;
        assert.equal(r.status === 0, expectedZero, detail);
        if (annotation) assert.match(r.stdout, annotation, detail);
        // Il ramo del timeout finto non esegue il linter; gli altri si'.
        assert.equal(existsSync(ran), timeoutBody.startsWith('shift'), detail);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test('ShellCheck on changed workflows runs without the global opt-out', () => {
  const start = TESTS_WORKFLOW.indexOf('- name: ShellCheck changed GitHub Actions workflows');
  assert.notEqual(start, -1);
  const end = TESTS_WORKFLOW.indexOf('\n      - name:', start + 1);
  const step = TESTS_WORKFLOW.slice(start, end === -1 ? undefined : end);
  assert.match(step, /actionlint -config-file \.github\/actionlint\.yaml/);
  assert.match(step, /timeout --kill-after=10 180 actionlint/);
  assert.match(step, /timeout-minutes: 5/);
  assert.doesNotMatch(step, /-shellcheck=/);
});
