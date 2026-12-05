/**
 * select-github-token.test.mjs — il selettore del token (App o PAT), il suo
 * contratto con mint-app-token.mjs, l'instradamento delle letture e il cablaggio
 * dei workflow che ne dipendono.
 *
 * Il punto che questi test difendono: il token dell'App e' una scelta
 * VERIFICATA sui permessi concessi dall'installazione, non assunta dalla sola
 * presenza del token; e qualunque motivo per cui l'App non basta (secret assenti,
 * mint fallito, permesso mancante) ripiega sul PAT SENZA far fallire il job.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  main, missingPermissions, parseNeeds, parsePermissions, selectToken,
} from '../../scripts/ci/select-github-token.mjs';
import { formatGrantedPermissions } from '../../scripts/ci/mint-app-token.mjs';
import { ghEnvForCall, isReadOnlyGhCall } from '../../scripts/ci/lib/gh-read-token.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SELECT = path.join(ROOT, 'scripts/ci/select-github-token.mjs');

test('formatGrantedPermissions: lista ordinata name:level, scarta le voci illeggibili', () => {
  assert.equal(
    formatGrantedPermissions({ issues: 'write', actions: 'write', metadata: 'read', weird: { x: 1 }, 'Bad-Name': 'write' }),
    'actions:write,issues:write,metadata:read',
  );
  assert.equal(formatGrantedPermissions(null), '');
  assert.equal(formatGrantedPermissions(undefined), '');
  assert.equal(formatGrantedPermissions({ issues: 'owner' }), '');
});

test('parsePermissions / missingPermissions: write copre read, il resto no', () => {
  const granted = parsePermissions('actions:write,issues:read,contents:admin,garbage,:write');
  assert.deepEqual(granted, { actions: 'write', issues: 'read', contents: 'admin' });
  assert.deepEqual(missingPermissions(granted, ['actions:write', 'issues:read', 'contents:read']), []);
  assert.deepEqual(missingPermissions(granted, ['issues:write', 'pull_requests:read']), ['issues:write', 'pull_requests:read']);
  assert.deepEqual(missingPermissions({}, ['issues:read']), ['issues:read'], 'nessun grant = nessun permesso');
});

test('parseNeeds: una voce malformata e\' un errore di chi scrive il workflow', () => {
  assert.deepEqual(parseNeeds('issues:write, actions:read'), ['issues:write', 'actions:read']);
  assert.deepEqual(parseNeeds(''), []);
  assert.throws(() => parseNeeds('issues'), /voce non valida/);
  assert.throws(() => parseNeeds('issues:admin'), /voce non valida/);
});

test('selectToken: App se copre i permessi richiesti', () => {
  const c = selectToken({
    env: { APP_TOKEN: 'app', APP_TOKEN_PERMISSIONS: 'issues:write,actions:read', CORPUS_RUNTIME_PAT: 'pat' },
    needs: ['issues:write', 'actions:read'],
  });
  assert.equal(c.source, 'app');
  assert.equal(c.token, 'app');
});

test('selectToken: App presente ma permesso mancante -> PAT, con il motivo', () => {
  const c = selectToken({
    env: { APP_TOKEN: 'app', APP_TOKEN_PERMISSIONS: 'issues:read', CORPUS_RUNTIME_PAT: 'pat' },
    needs: ['issues:write'],
  });
  assert.equal(c.source, 'pat');
  assert.equal(c.token, 'pat');
  assert.match(c.reason, /non concede issues:write/);
});

test('selectToken: token App non coniato -> PAT; nemmeno il PAT -> none, mai un token inventato', () => {
  const noApp = selectToken({ env: { CORPUS_RUNTIME_PAT: 'pat' }, needs: ['issues:write'] });
  assert.equal(noApp.source, 'pat');
  assert.match(noApp.reason, /non coniato/);
  const none = selectToken({ env: {}, needs: ['issues:write'] });
  assert.equal(none.source, 'none');
  assert.equal(none.token, '');
  // Un token App senza lista permessi non e' una prova: serve il grant esplicito.
  const unverified = selectToken({ env: { APP_TOKEN: 'app', CORPUS_RUNTIME_PAT: 'pat' }, needs: ['issues:write'] });
  assert.equal(unverified.source, 'pat');
  // Senza permessi richiesti basta il token.
  assert.equal(selectToken({ env: { APP_TOKEN: 'app' }, needs: [] }).source, 'app');
});

function runCli(args, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'select-token-'));
  const envFile = path.join(dir, 'github_env');
  fs.writeFileSync(envFile, '');
  try {
    const res = spawnSync(process.execPath, [SELECT, ...args], {
      env: { PATH: process.env.PATH, GITHUB_ENV: envFile, ...env },
      encoding: 'utf8',
    });
    return { ...res, githubEnv: fs.readFileSync(envFile, 'utf8') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI: ripiego sul PAT scritto nel log come warning, exit 0, variabili in GITHUB_ENV', () => {
  const res = runCli(['--out', 'GH_WRITE_TOKEN', '--need', 'issues:write'], { CORPUS_RUNTIME_PAT: 'pat-secret' });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /::warning::\[token\] GH_WRITE_TOKEN: ripiego sul PAT operativo/);
  assert.match(res.stdout, /token App non coniato/);
  assert.match(res.githubEnv, /^GH_WRITE_TOKEN=pat-secret$/m);
  assert.match(res.githubEnv, /^GH_WRITE_TOKEN_SOURCE=pat$/m);
});

test('CLI: App sufficiente -> sorgente app, token mascherato nel log', () => {
  const res = runCli(['--out', 'GH_READ_TOKEN', '--need', 'issues:read'], {
    APP_TOKEN: 'app-secret', APP_TOKEN_PERMISSIONS: 'issues:write', CORPUS_RUNTIME_PAT: 'pat-secret',
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /\[token\] GH_READ_TOKEN: installation token della GitHub App/);
  assert.match(res.stdout, /::add-mask::app-secret/);
  assert.doesNotMatch(res.stdout.replace('::add-mask::app-secret', ''), /app-secret/);
  assert.match(res.githubEnv, /^GH_READ_TOKEN=app-secret$/m);
  assert.match(res.githubEnv, /^GH_READ_TOKEN_SOURCE=app$/m);
});

test('CLI: nessun token disponibile non fa fallire il job', () => {
  const res = runCli(['--out', 'GH_WRITE_TOKEN', '--need', 'issues:write'], {});
  assert.equal(res.status, 0);
  assert.match(res.stdout, /nessun token utilizzabile/);
  assert.match(res.githubEnv, /^GH_WRITE_TOKEN=$/m);
  assert.match(res.githubEnv, /^GH_WRITE_TOKEN_SOURCE=none$/m);
});

test('CLI: uso sbagliato (errore di chi scrive il workflow) esce non-zero', () => {
  assert.equal(runCli(['--need', 'issues'], {}).status, 2);
  assert.equal(runCli(['--out', 'lower'], {}).status, 2);
  assert.equal(runCli(['--bogus'], {}).status, 2);
});

test('main() e\' puro rispetto all\'ambiente passato', () => {
  const lines = [];
  const choice = main(['--out', 'X_TOKEN'], { CORPUS_RUNTIME_PAT: 'p' }, (l) => lines.push(l));
  assert.equal(choice.source, 'pat');
  assert.ok(lines.some((l) => l.startsWith('::warning::')));
});

test('isReadOnlyGhCall: allow-list, nel dubbio e\' una scrittura', () => {
  const reads = [
    ['pr', 'view', '12', '--json', 'state'],
    ['pr', 'list', '--state', 'open'],
    ['issue', 'view', '3'],
    ['issue', 'list', '--search', 'x'],
    ['run', 'list', '--workflow=a.yml'],
    ['run', 'view', '9', '--log'],
    ['api', 'repos/o/r/pulls/1'],
    ['api', '--paginate', 'repos/o/r/issues?state=open', '--jq', '.[]'],
    ['api', '-X', 'GET', 'search/issues', '-f', 'q=x'],
    ['api', '-H', 'Accept: application/vnd.github.raw+json', 'repos/o/r/contents/a?ref=main'],
    ['search', 'issues', 'foo'],
  ];
  for (const args of reads) assert.equal(isReadOnlyGhCall(args), true, args.join(' '));
  const writes = [
    ['issue', 'edit', '3', '--add-label', 'agent:fix'],
    ['issue', 'create', '--title', 't'],
    ['issue', 'comment', '3', '--body', 'b'],
    ['pr', 'edit', '3', '--add-label', 'x'],
    ['pr', 'close', '3'],
    ['workflow', 'run', 'tests.yml'],
    ['run', 'rerun', '9'],
    ['label', 'create', 'x'],
    ['api', '-X', 'POST', 'repos/o/r/issues'],
    ['api', 'repos/o/r/issues/3/labels', '-f', 'labels[]=x'],
    ['api', '--input', 'body.json', 'repos/o/r/issues'],
    ['api', 'graphql', '-f', 'query=q'],
    ['api', '-X', 'DELETE', 'repos/o/r/git/refs/heads/x'],
    ['api', '--method=PATCH', 'repos/o/r/issues/3'],
    [],
  ];
  for (const args of writes) assert.equal(isReadOnlyGhCall(args), false, args.join(' '));
});

test('ghEnvForCall: solo le letture cambiano token, e solo se GH_READ_TOKEN e\' impostato', () => {
  const env = { GH_TOKEN: 'write', GH_READ_TOKEN: 'read', PATH: '/bin' };
  assert.equal(ghEnvForCall(['issue', 'view', '1'], env).GH_TOKEN, 'read');
  assert.equal(ghEnvForCall(['issue', 'edit', '1'], env).GH_TOKEN, 'write');
  assert.equal(env.GH_TOKEN, 'write', 'non muta l\'ambiente di input');
  assert.equal(ghEnvForCall(['issue', 'view', '1'], { GH_TOKEN: 'write' }).GH_TOKEN, 'write');
  assert.equal(ghEnvForCall(['issue', 'view', '1'], { GH_TOKEN: 'write', GH_READ_TOKEN: '' }).GH_TOKEN, 'write');
});

// ── cablaggio dei workflow ───────────────────────────────────────────────────

const stepIndex = (yaml, name) => yaml.indexOf(`- name: ${name}`);

const WORKFLOWS = [
  { file: 'generation-health-watchdog.yml', out: 'GH_WRITE_TOKEN', needs: 'issues:write', consumer: 'scripts/ci/scan-generation-health.mjs' },
  { file: 'workflow-failure-issues.yml', out: 'GH_WRITE_TOKEN', needs: 'issues:write,actions:read,checks:read', consumer: 'scripts/ci/scan-failed-runs.mjs' },
  { file: 'conflict-handoff-reconcile.yml', out: 'GH_READ_TOKEN', needs: 'issues:read,pull_requests:read,contents:read', consumer: 'scripts/ci/reconcile-conflict-handoffs.mjs' },
  { file: 'pr-autorebase.yml', out: 'GH_WRITE_TOKEN', needs: 'contents:write,pull_requests:write,issues:write,actions:write,workflows:write,checks:read', consumer: 'scripts/ci/pr-autorebase.mjs' },
  { file: 'stale-pr-rescuer.yml', out: 'GH_WRITE_TOKEN', needs: 'pull_requests:write,issues:write,actions:write,checks:read,contents:read', consumer: 'Scan open PRs and flag stalled ones' },
];

for (const { file, out, needs, consumer } of WORKFLOWS) {
  test(`${file}: conia il token App e lo seleziona prima del consumatore, con ripiego sul PAT`, () => {
    const yaml = read(`.github/workflows/${file}`);
    const mint = yaml.indexOf('node scripts/ci/mint-app-token.mjs');
    const select = yaml.indexOf(`node scripts/ci/select-github-token.mjs --out ${out} --need ${needs}`);
    const consumerAt = yaml.lastIndexOf(consumer);
    assert.ok(mint > 0, 'step di mint assente');
    assert.ok(select > mint, 'la selezione deve venire dopo il mint');
    assert.ok(consumerAt > select, 'il consumatore deve venire dopo la selezione');
    // Il mint e il selettore non fanno fallire il job: il ripiego sul PAT e' il contratto.
    for (const marker of ['node scripts/ci/mint-app-token.mjs', 'node scripts/ci/select-github-token.mjs']) {
      const at = yaml.indexOf(marker);
      const stepStart = yaml.lastIndexOf('\n      - name:', at);
      assert.match(yaml.slice(stepStart, at), /continue-on-error: true/, `${marker}: manca continue-on-error`);
    }
    assert.match(yaml, /APP_ID: \$\{\{ secrets\.APP_ID \}\}/);
    assert.match(yaml, /APP_PRIVATE_KEY: \$\{\{ secrets\.APP_PRIVATE_KEY \}\}/);
    // Il token passa dalla shell, mai da `env.*` (scan-runtime-token-handoff).
    assert.doesNotMatch(yaml, /\$\{\{\s*env\.(?:APP_TOKEN|GH_WRITE_TOKEN|GH_READ_TOKEN)/);
    // Il PAT resta il ripiego dichiarato.
    assert.match(yaml, /CORPUS_RUNTIME_PAT/);
  });
}

test('generation-health-watchdog: letture sul GITHUB_TOKEN, scritture App/PAT, 4 ore, 20 log', () => {
  const yaml = read('.github/workflows/generation-health-watchdog.yml');
  assert.match(yaml, /- cron: '44 \*\/4 \* \* \*'/);
  assert.doesNotMatch(yaml, /\*\/2 \* \* \*/);
  assert.match(yaml, /max_log_runs:\n\s+description: [^\n]*\n\s+required: false\n\s+default: '20'/);
  assert.match(yaml, /--max-log-runs "\$\{\{ github\.event\.inputs\.max_log_runs \|\| '20' \}\}"/);
  assert.doesNotMatch(yaml, /max_log_runs \|\| '60'/);
  assert.match(yaml, /GH_READ_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}/);
  assert.match(yaml, /write_token="\$\{GH_WRITE_TOKEN:-\$\{CORPUS_RUNTIME_PAT:-\}\}"\n\s+export GH_TOKEN="\$\{write_token:-\$GH_TOKEN\}"/);
  const script = read('scripts/ci/scan-generation-health.mjs');
  assert.match(script, /import \{ ghEnvForCall \} from '\.\/lib\/gh-read-token\.mjs'/);
  assert.equal((script.match(/env: ghEnvForCall\(/g) || []).length, 3, 'tre punti di lettura instradati: gh(), run list, run view');
});

test('conflict-handoff-reconcile: la promozione a agent:fix resta sul PAT dell\'owner', () => {
  const yaml = read('.github/workflows/conflict-handoff-reconcile.yml');
  assert.match(yaml, /GH_TOKEN="\$runtime_pat" node scripts\/ci\/reconcile-conflict-handoffs\.mjs/);
  assert.doesNotMatch(yaml, /--out GH_WRITE_TOKEN/, 'nessun token App per le scritture: il gate sender di issue-fix.yml non lo accetta');
  const script = read('scripts/ci/reconcile-conflict-handoffs.mjs');
  assert.match(script, /env: ghEnvForCall\(args\)/);
  const gate = read('.github/workflows/issue-fix.yml');
  assert.doesNotMatch(gate, /frontaliere-automation/, 'se il gate di issue-fix accettasse l\'App, questa riga andrebbe rivista');
});

test('consumatori lasciati sul PAT per scelta: nessun accesso REST da spostare o catena di review', () => {
  // publish-journalist-articles: l'unico uso del PAT e' `git push` sull'URL del
  // remote; lo script di guardia e il publisher non fanno nessuna chiamata
  // GitHub API, quindi non c'e' quota REST da liberare e il push su main
  // dipende dalle regole del ramo.
  const journalist = read('.github/workflows/publish-journalist-articles.yml');
  assert.doesNotMatch(journalist, /gh (?:api|pr|issue|run|workflow)\b/);
  assert.doesNotMatch(journalist, /mint-app-token/);
  assert.doesNotMatch(read('scripts/ci/guard-main-tree-shrink.mjs'), /api\.github\.com|GH_TOKEN|execFileSync\('gh'/);
  // review-quota-rescuer fa parte della catena di review: non si sposta qui.
  assert.doesNotMatch(read('.github/workflows/review-quota-rescuer.yml'), /mint-app-token/);
});

test('workflow-failure-issues: tutti e tre gli scanner usano App, poi PAT, poi GITHUB_TOKEN', () => {
  const yaml = read('.github/workflows/workflow-failure-issues.yml');
  const chain = 'export GH_TOKEN="${GH_WRITE_TOKEN:-${runtime_pat:-$GH_TOKEN}}"';
  assert.equal(yaml.split(chain).length - 1, 3);
  assert.doesNotMatch(yaml, /export GH_TOKEN="\$\{runtime_pat:-\$GH_TOKEN\}"/, 'una passata e\' rimasta sul solo PAT');
});

test('stale-pr-rescuer: il blocco run dello scan non cresce (ShellCheck e actionlint vanno in timeout)', () => {
  // Misurato il 2026-12-05: con UNA riga in piu' nel `run:` di «Scan open PRs and
  // flag stalled ones» (anche un commento ASCII) actionlint passa da 1 s a oltre
  // 180 s e il gate «GitHub Actions workflows» fallisce. Il blocco ha 1142 righe
  // nella base: la selezione del token vi sostituisce righe, non ne aggiunge.
  const yaml = read('.github/workflows/stale-pr-rescuer.yml');
  const start = yaml.indexOf('      - name: Scan open PRs and flag stalled ones\n');
  const end = yaml.indexOf('\n      - name:', start + 10);
  const step = yaml.slice(start, end);
  const body = step.slice(step.indexOf('        run: |\n'));
  assert.equal(body.split('\n').length, 1143, 'il blocco run dello scan ha cambiato lunghezza: misura actionlint prima di pushare');
  assert.match(body, /export GH_TOKEN="\$\{GH_WRITE_TOKEN:-\$CORPUS_RUNTIME_PAT\}"/);
});
