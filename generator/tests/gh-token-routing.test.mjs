import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  execGhRouted,
  isReadOnlyGhCall,
  isTokenRejection,
  tokenChainForCall,
} from '../../scripts/ci/lib/gh-token-routing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('classificazione per allow-list: letture sul token di lettura, il resto resta scrittura', () => {
  const reads = [
    ['issue', 'list', '--repo', 'o/r', '--json', 'number'],
    ['issue', 'view', '7', '--json', 'labels'],
    ['pr', 'list', '--repo', 'o/r'],
    ['pr', 'diff', '5', '--name-only'],
    ['run', 'list', '--workflow', 'tests.yml'],
    ['api', 'repos/o/r/issues/7/events?per_page=100', '--paginate', '--slurp'],
    ['api', '-X', 'GET', 'repos/o/r/commits', '-f', 'sha=main'],
    ['api', 'repos/o/r/pulls', '--jq', '.[].number'],
  ];
  for (const args of reads) assert.equal(isReadOnlyGhCall(args), true, args.join(' '));
  const writes = [
    ['issue', 'edit', '7', '--add-label', 'agent:fix'],
    ['issue', 'comment', '7', '--body', 'x'],
    ['issue', 'close', '7'],
    ['pr', 'comment', '5', '--body', 'x'],
    ['pr', 'merge', '5'],
    ['run', 'rerun', '99'],
    ['workflow', 'run', 'tests.yml'],
    ['api', 'repos/o/r/issues/7/labels', '-f', 'labels[]=x'],
    ['api', '-X', 'POST', 'repos/o/r/issues'],
    ['api', '--method=DELETE', 'repos/o/r/git/refs/heads/x'],
    ['api', 'graphql', '-f', 'query={viewer{login}}'],
    ['api', 'repos/o/r/issues', '--input', 'body.json'],
    ['label', 'create', 'x'],
    [],
  ];
  for (const args of writes) assert.equal(isReadOnlyGhCall(args), false, args.join(' ') || '(vuoto)');
});

test('catena dei token: lettura -> default -> riserva, senza duplicati ne vuoti', () => {
  const env = { GH_TOKEN: 'pat', GH_READ_TOKEN: 'app', GH_FALLBACK_TOKEN: '' };
  assert.deepEqual(tokenChainForCall(['issue', 'list'], env).map((c) => c.token), ['app', 'pat']);
  assert.deepEqual(tokenChainForCall(['issue', 'edit', '1'], env).map((c) => c.token), ['pat'],
    'una scrittura non usa MAI il token di lettura');
  const rescuer = { GH_TOKEN: 'app', GH_FALLBACK_TOKEN: 'pat' };
  assert.deepEqual(tokenChainForCall(['run', 'rerun', '1'], rescuer).map((c) => c.token), ['app', 'pat']);
  assert.deepEqual(tokenChainForCall(['issue', 'list'], { GH_TOKEN: 'same', GH_READ_TOKEN: 'same' }).map((c) => c.token), ['same']);
  assert.deepEqual(tokenChainForCall(['issue', 'list'], {}), []);
});

test('il rifiuto del token si distingue dal rate limit', () => {
  assert.equal(isTokenRejection({ stderr: 'gh: Resource not accessible by integration (HTTP 403)' }), true);
  assert.equal(isTokenRejection({ stderr: 'HTTP 401: Bad credentials (https://api.github.com/graphql)' }), true);
  assert.equal(isTokenRejection({ stderr: 'gh: API rate limit exceeded for installation ID 1 (HTTP 403)' }), false,
    'un rate limit non sposta il carico sul PAT');
  assert.equal(isTokenRejection({ stderr: 'HTTP 403: You have exceeded a secondary rate limit' }), false);
  assert.equal(isTokenRejection({ stderr: 'HTTP 404: Not Found' }), false);
  assert.equal(isTokenRejection({ message: 'Command failed: gh ... Resource not accessible by integration' }), true);
  assert.equal(isTokenRejection(null), false);
});

test('execGhRouted: un solo token = ambiente invariato, nessun ripiego', () => {
  const calls = [];
  const env = { GH_TOKEN: 'pat', OTHER: '1' };
  const out = execGhRouted(['issue', 'list'], { encoding: 'utf8' }, {
    env,
    exec: (bin, args, options) => { calls.push({ bin, args, options }); return 'ok'; },
  });
  assert.equal(out, 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.env, env, 'stesso oggetto env: nessuna riscrittura');
  assert.equal(calls[0].options.encoding, 'utf8');
});

test('execGhRouted: lettura sull App, ripiego sul PAT solo su rifiuto del token', () => {
  const used = [];
  const warnings = [];
  const exec = (bin, args, options) => {
    used.push(options.env.GH_TOKEN);
    assert.equal(options.env.GH_READ_TOKEN, undefined, 'le variabili di instradamento non arrivano a gh');
    assert.equal(options.env.GH_FALLBACK_TOKEN, undefined);
    if (options.env.GH_TOKEN === 'app') {
      throw Object.assign(new Error('Command failed'), { stderr: 'gh: Resource not accessible by integration (HTTP 403)' });
    }
    return 'from-pat';
  };
  const env = { GH_TOKEN: 'pat', GH_READ_TOKEN: 'app' };
  assert.equal(execGhRouted(['issue', 'view', '3'], {}, { env, exec, warn: (l) => warnings.push(l) }), 'from-pat');
  assert.deepEqual(used, ['app', 'pat']);
  assert.match(warnings[0], /::warning::.*token read rifiutato.*riprovo col token primary/);
});

test('execGhRouted: un rate limit dell App NON ripiega sul PAT, un errore qualunque neppure', () => {
  for (const stderr of ['gh: API rate limit exceeded for installation ID 9 (HTTP 403)', 'HTTP 404: Not Found', 'HTTP 502']) {
    const used = [];
    const exec = (bin, args, options) => {
      used.push(options.env.GH_TOKEN);
      throw Object.assign(new Error('Command failed'), { stderr });
    };
    assert.throws(
      () => execGhRouted(['issue', 'list'], {}, { env: { GH_TOKEN: 'pat', GH_READ_TOKEN: 'app' }, exec, warn() {} }),
      /Command failed/,
    );
    assert.deepEqual(used, ['app'], `${stderr}: nessun secondo tentativo sul PAT`);
  }
});

test('execGhRouted: una scrittura del drainer non tocca mai il token App', () => {
  const used = [];
  const exec = (bin, args, options) => { used.push(options.env.GH_TOKEN); return ''; };
  execGhRouted(['issue', 'edit', '4', '--add-label', 'agent:fix'], {}, { env: { GH_TOKEN: 'pat', GH_READ_TOKEN: 'app' }, exec });
  assert.deepEqual(used, ['pat']);
});

test('execGhRouted con un gh vero in PATH: token passato, rifiuto -> riserva, rate limit -> errore', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gh-routing-'));
  try {
    const gh = path.join(dir, 'gh');
    fs.writeFileSync(gh, [
      '#!/bin/sh',
      'echo "$GH_TOKEN" >> "$GH_ROUTING_LOG"',
      'case "$GH_TOKEN" in',
      '  app-denied) echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1 ;;',
      '  app-limited) echo "gh: API rate limit exceeded for installation ID 1 (HTTP 403)" >&2; exit 1 ;;',
      'esac',
      'echo "served-by-$GH_TOKEN"',
      '',
    ].join('\n'), { mode: 0o755 });
    const log = path.join(dir, 'log');
    const lib = path.join(ROOT, 'scripts/ci/lib/gh-token-routing.mjs');
    const script = `
      import { execGhRouted } from ${JSON.stringify(lib)};
      const run = (args) => {
        try { return execGhRouted(args, { encoding: 'utf8' }, { warn() {} }).trim(); }
        catch (error) { return 'ERR:' + String(error.stderr).trim(); }
      };
      console.log(JSON.stringify([run(['issue', 'list']), run(['pr', 'comment', '1'])]));
    `;
    const baseEnv = { PATH: `${dir}:${process.env.PATH}`, GH_ROUTING_LOG: log };
    const go = (env) => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8', env: { ...baseEnv, ...env },
    }).stdout);

    fs.writeFileSync(log, '');
    assert.deepEqual(go({ GH_TOKEN: 'pat', GH_READ_TOKEN: 'app-ok' }), ['served-by-app-ok', 'served-by-pat']);
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['app-ok', 'pat']);

    fs.writeFileSync(log, '');
    assert.deepEqual(go({ GH_TOKEN: 'pat', GH_READ_TOKEN: 'app-denied' }), ['served-by-pat', 'served-by-pat']);
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['app-denied', 'pat', 'pat']);

    fs.writeFileSync(log, '');
    const limited = go({ GH_TOKEN: 'pat', GH_READ_TOKEN: 'app-limited' });
    assert.match(limited[0], /^ERR:.*rate limit exceeded/);
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['app-limited', 'pat']);

    fs.writeFileSync(log, '');
    assert.deepEqual(go({ GH_TOKEN: 'app-denied', GH_FALLBACK_TOKEN: 'pat' }), ['served-by-pat', 'served-by-pat']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── Cablaggio dei workflow ────────────────────────────────────────────────────

const stepsOf = (yaml) => yaml.split(/\n(?=      - (?:name|uses): )/);
const stepNamed = (yaml, name) => {
  const step = stepsOf(yaml).find((s) => s.includes(`- name: ${name}`));
  assert.ok(step, `step mancante: ${name}`);
  return step;
};

for (const [file, mintName, consumerName] of [
  ['followup-drainer.yml', 'Mint GitHub App token (reads, PAT fallback)', 'Drain follow-up queue (deterministic, no Claude)'],
  ['review-quota-rescuer.yml', 'Mint GitHub App token (primary identity, PAT fallback)', 'Retry deferred/transient reviews (deterministic, zero-Claude)'],
]) {
  test(`${file}: la chiave dell'App entra solo nello step di conio, solo su main, in un job che non esegue codice di PR`, () => {
    const yaml = read(`.github/workflows/${file}`);
    const code = yaml.replace(/^\s*#.*$/gm, '');
    assert.equal((code.match(/APP_PRIVATE_KEY/g) || []).length, 2, 'APP_PRIVATE_KEY compare solo nella chiave env e nel suo valore dello step di conio');
    const mint = stepNamed(yaml, mintName);
    assert.match(mint, /if: github\.ref == 'refs\/heads\/main'/);
    assert.match(mint, /continue-on-error: true/);
    assert.match(mint, /APP_PRIVATE_KEY: \$\{\{ secrets\.APP_PRIVATE_KEY \}\}/);
    assert.match(mint, /run: node scripts\/ci\/mint-app-token\.mjs/);
    assert.ok(yaml.indexOf(mint) < yaml.indexOf(stepNamed(yaml, consumerName)), 'il conio precede il consumatore');

    // Il job non gira su eventi di PR e non fa checkout di una head di PR.
    assert.doesNotMatch(code, /^\s{2}pull_request(_target|_review)?:/m);
    for (const checkout of code.split('\n').filter((l) => /^\s+ref:/.test(l))) {
      assert.doesNotMatch(checkout, /pull_request|head_sha|head\.ref|head_branch/, checkout);
    }
    // Il token passa dalla shell, mai da `env.APP_TOKEN` interpolato in YAML.
    assert.doesNotMatch(code, /\$\{\{\s*env\.APP_TOKEN/);
  });
}

test('rescuer: App primaria solo se actions e contents+pull_requests sono scrivibili, PAT riserva, mai GITHUB_TOKEN', () => {
  const yaml = read('.github/workflows/review-quota-rescuer.yml');
  const step = stepNamed(yaml, 'Retry deferred/transient reviews (deterministic, zero-Claude)');
  assert.match(step, /\[ -n "\$\{APP_TOKEN:-\}" \] && \[ "\$\{APP_TOKEN_ACTIONS:-\}" = 'true' \] && \[ "\$\{APP_TOKEN_DATA_REFRESH:-\}" = 'true' \]/);
  assert.match(step, /rescuer_token="\$APP_TOKEN"\n\s+fallback_pat="\$runtime_pat"/);
  assert.match(step, /rescuer_token="\$runtime_pat"\n\s+fallback_pat=""/, 'senza App tutto il run resta sul PAT come prima');
  assert.match(step, /if \[ -z "\$rescuer_token" \]; then\n\s+echo "::error::.*senza fallback su GITHUB_TOKEN/);
  assert.match(step, /GH_TOKEN="\$rescuer_token" GH_FALLBACK_TOKEN="\$fallback_pat" node scripts\/ci\/review-quota-rescuer\.mjs/);
  // Il giro con il solo GITHUB_TOKEN non eredita ne PAT ne App.
  assert.match(yaml, /run: env -u CORPUS_RUNTIME_PAT -u APP_TOKEN node scripts\/ci\/review-quota-rescuer\.mjs/);
  // Il conio ha il suo file di dipendenza nello sparse checkout.
  assert.match(yaml, /sparse-checkout: \|[\s\S]*scripts\/lib\/githubApiHeaders\.mjs/);
});

test('drainer: letture sull App dopo una sonda, scritture sul PAT, APP_TOKEN_WORKFLOWS mai al drainer', () => {
  const yaml = read('.github/workflows/followup-drainer.yml');
  const step = stepNamed(yaml, 'Drain follow-up queue (deterministic, no Claude)');
  assert.match(step, /unset APP_TOKEN_WORKFLOWS\n/);
  assert.ok(step.indexOf('unset APP_TOKEN_WORKFLOWS') < step.indexOf('node scripts/ci/followup-drainer.mjs'));
  assert.match(step, /GH_TOKEN="\$APP_TOKEN" gh issue list[\s\S]*GH_TOKEN="\$APP_TOKEN" gh pr list/, 'sonda di lettura prima di fidarsi dell\'App');
  assert.match(step, /export GH_READ_TOKEN="\$APP_TOKEN"/);
  assert.match(step, /GH_TOKEN="\$runtime_pat" node scripts\/ci\/followup-drainer\.mjs/, 'le scritture restano sul PAT');
  assert.doesNotMatch(step, /GH_TOKEN="\$APP_TOKEN" node scripts\/ci\/followup-drainer\.mjs/);
  assert.match(step, /unset APP_TOKEN APP_TOKEN_ACTIONS APP_TOKEN_DATA_REFRESH\n\s+GH_TOKEN=/, 'il drainer non vede il token App fuori da GH_READ_TOKEN');
  // Il PAT di promozione resta obbligatorio: il labeled dell'App non passa il gate sender di issue-fix.
  assert.match(step, /if \[ -z "\$runtime_pat" \]; then\n\s+echo "::warning::Nessun PAT usabile/);
  for (const gated of ['issue-fix.yml', 'issue-decompose.yml']) {
    assert.doesNotMatch(read(`.github/workflows/${gated}`), /frontaliere-automation/,
      `${gated}: il gate sender resta quello dell'owner; se cambia, il drainer puo' promuovere con l'App`);
  }
});

test('i due consumatori instradano ogni chiamata gh dal modulo condiviso', () => {
  for (const file of ['scripts/ci/followup-drainer.mjs', 'scripts/ci/review-quota-rescuer.mjs']) {
    const src = read(file);
    assert.match(src, /import \{ execGhRouted \} from '\.\/lib\/gh-token-routing\.mjs';/, file);
    assert.doesNotMatch(src, /execFileSync\('gh'/, `${file}: una chiamata gh diretta aggira l'instradamento`);
    assert.equal((src.match(/execGhRouted\(/g) || []).length, 1, `${file}: un solo punto di chiamata`);
  }
});

test('il modulo di instradamento e la sua verifica sono censiti nel manifest', () => {
  const manifest = JSON.parse(read('scripts/ci/loop-sync-manifest.json'));
  const entry = manifest.files.find((f) => f.path === 'scripts/ci/lib/gh-token-routing.mjs');
  assert.equal(entry?.mode, 'corpus-only');
});
