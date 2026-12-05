/**
 * GitHub Actions valuta `env.*` prima che i valori scritti in GITHUB_ENV
 * siano visibili alle interpolazioni YAML. I consumer del loop devono
 * leggere il PAT dalla shell. Lo scanner cammina TUTTI i workflow: un
 * elenco di otto file (PR #1547) lasciava reintrodurre
 * `PUSH_TOKEN: ${{ env.CORPUS_RUNTIME_PAT }}` altrove restando verde.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { readCorpusRoutingPat, runCorpusRoutingWithPat } from '../../scripts/ci/run-corpus-routing-with-pat.mjs';
import {
  ENV_CONTEXT_HANDOFF_RE,
  IF_ENV_TOKEN_RE,
  MIN_SCANNED_WORKFLOWS,
  PROBE_ENV_PUSH_TOKEN_RE,
  PROBE_SCRIPT,
  PROBE_SHELL_PUSH_TOKEN_RE,
  findViolations,
  scanRepo,
} from '../../scripts/ci/scan-runtime-token-handoff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = (file) => readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');

test('lo scanner riconosce if: env.GITHUB_PAT e PUSH_TOKEN interpolato', () => {
  const badIf = findViolations([
    '      - name: Guard',
    '        if: env.CORPUS_RUNTIME_PAT != \'\'',
    '        run: echo hi',
  ].join('\n'), 'fixture.yml');
  assert.equal(badIf.some((f) => f.kind === 'if-env-token'), true, 'if: env.PAT deve essere un finding');

  const badPush = findViolations(
    '          PUSH_TOKEN: ${{ env.CORPUS_RUNTIME_PAT }}\n',
    'fixture.yml',
  );
  assert.equal(badPush.some((f) => f.kind === 'env-context-handoff'), true);
  assert.equal(badPush.some((f) => f.kind === 'probe-env-push-token'), true);

  const badFallback = findViolations(
    '          GH_TOKEN: ${{ env.CORPUS_RUNTIME_PAT || secrets.GITHUB_TOKEN }}\n',
    'fixture.yml',
  );
  assert.equal(
    badFallback.some((f) => f.kind === 'env-context-handoff'),
    true,
    'il fallback silenzioso su GITHUB_TOKEN è la stessa classe: env vuoto → token runner',
  );
});

test('lo scanner non confonde GITHUB_PAT: con la chiave PAT: e ignora i commenti', () => {
  const actionInput = findViolations([
    '          github_token: ${{ env.CORPUS_RUNTIME_PAT }}',
    '          codex_github_token: ${{ env.CORPUS_RUNTIME_PAT }}',
    '          GITHUB_PAT: ${{ env.GITHUB_PAT }}',
  ].join('\n'), 'fixture.yml');
  assert.deepEqual(actionInput, [], 'gli input Codex e GITHUB_PAT: non sono chiavi operative del gate');

  const commented = findViolations(
    '      # Lo step di apply e\' gatato su `env.CORPUS_RUNTIME_PAT != \'\'`\n',
    'fixture.yml',
  );
  assert.deepEqual(commented, [], 'un commento che cita l\'anti-pattern non è un handoff');
});

test('una sonda senza PUSH_TOKEN dalla shell è un finding; con la forma runtime no', () => {
  const missing = findViolations(
    `        run: node scripts/ci/${PROBE_SCRIPT}\n`,
    'fixture.yml',
  );
  assert.equal(missing.some((f) => f.kind === 'probe-missing-shell-token'), true);

  const ok = findViolations(
    `          PUSH_TOKEN="$CORPUS_RUNTIME_PAT" node scripts/ci/${PROBE_SCRIPT}\n`,
    'fixture.yml',
  );
  assert.deepEqual(ok, []);

  const tokenInAnotherStep = findViolations([
    '      - name: Token in another step',
    '        run: PUSH_TOKEN="$CORPUS_RUNTIME_PAT" echo ready',
    '      - name: Probe',
    '        run: node scripts/ci/probe-workflow-scope.mjs',
  ].join('\n'), 'fixture.yml');
  assert.equal(
    tokenInAnotherStep.some((f) => f.kind === 'probe-missing-shell-token'),
    true,
    'un token in uno step diverso non deve soddisfare la sonda',
  );

  const sameBlock = findViolations([
    '      - name: Probe',
    '        run: |',
    '          PUSH_TOKEN="$CORPUS_RUNTIME_PAT" node scripts/ci/probe-workflow-scope.mjs',
  ].join('\n'), 'fixture.yml');
  assert.deepEqual(sameBlock, []);
});

test('nessun workflow del repo reintroduce handoff env.* dopo load-rc-env', () => {
  const { findings, scanned } = scanRepo(ROOT);
  assert.ok(
    scanned >= MIN_SCANNED_WORKFLOWS,
    `scansionati ${scanned} workflow, sotto il pavimento di ${MIN_SCANNED_WORKFLOWS}`,
  );
  assert.deepEqual(
    findings.map((f) => `${f.file}:${f.line} [${f.kind}] ${f.text}`),
    [],
    'handoff env.GITHUB_PAT*: passa il token dalla shell, non dal contesto env',
  );
});

test('gli alert token-down richiedono un loader eseguito e leggono la shell runtime', () => {
  for (const file of [
    'followup-drainer.yml',
    'issue-triage-sweep.yml',
    'pr-autorebase.yml',
    'pr-redcheck-fixer.yml',
    'pr-redflag-fixer.yml',
    'recycle-stale-prs.yml',
  ]) {
    const yaml = source(file);
    const steps = yaml.split(/\n(?=      - name: )/);
    const isSweep = file === 'issue-triage-sweep.yml';
    const federated = isSweep || file === 'followup-drainer.yml';
    const loaderName = federated ? 'Authenticate corpus Remote Config' : 'Load secrets from Remote Config';
    const loaderId = federated ? 'corpus_rc_auth' : 'load_rc_env';
    const loaders = steps.filter((step) => step.includes(`      - name: ${loaderName}`));
    const alerts = steps.filter((step) => /      - name: Alert token-down \(dedup, zero-Claude\)/.test(step));
    assert.ok(loaders.length >= alerts.length, `${file}: loader Remote Config mancanti`);
    assert.ok(alerts.length > 0, `${file}: alert token-down mancante`);
    for (const step of loaders) {
      assert.ok(step.includes(`\n        id: ${loaderId}\n`), `${file}: loader senza id osservabile`);
    }
    for (const step of alerts) {
      const dryRunGuard = isSweep ? '!inputs.dry_run && ' : '';
      assert.ok(step.includes(`\n        if: always() && ${dryRunGuard}steps.${loaderId}.outcome != 'skipped'\n`),
        `${file}: alert token-down deve saltare se il loader è skipped`);
      assert.match(step, /Token operativo runtime disponibile/,
        `${file}: alert token-down non protetto dalla verifica runtime`);
    }
  }
});

test('ogni consumer critico re-inietta il token runtime nel comando che muta GitHub', () => {
  const required = {
    'followup-drainer.yml': /GH_TOKEN="\$runtime_pat" node scripts\/ci\/followup-drainer\.mjs/,
    'issue-fix.yml': /SITE_TOKEN="\$\{GITHUB_PAT:-\}" node scripts\/ci\/handoff-to-site\.mjs/,
    'issue-triage-sweep.yml': /GITHUB_PAT="\$runtime_pat" node scripts\/ci\/triage-sweep\.mjs/,
    'pr-autorebase.yml': /GH_TOKEN="\$runtime_pat" node scripts\/ci\/pr-autorebase\.mjs/,
    'review-quota-rescuer.yml': /GH_TOKEN="\$rescuer_token" GH_FALLBACK_TOKEN="\$fallback_pat" node scripts\/ci\/review-quota-rescuer\.mjs/,
    'pr-redcheck-fixer.yml': /push_token="\$\{CORPUS_RUNTIME_PAT:-\}"/,
    // Il re-queue di recycle deve passare il sender gate di issue-fix: PAT
    // con identita' verificata, non l'App token (frontaliere-automation[bot]).
    'recycle-stale-prs.yml': /PAT="\$\{CORPUS_RUNTIME_PAT:-\}"[\s\S]*?GH_TOKEN="\$PAT" gh api user/,
    'transport-identical-twins.yml': /PUSH_TOKEN="\$CORPUS_RUNTIME_PAT" node scripts\/ci\/probe-workflow-scope\.mjs/,
    'transport-identical-twins-realign.yml': /export GH_TOKEN="\$runtime_pat"/,
  };
  for (const [file, pattern] of Object.entries(required)) {
    assert.match(source(file), pattern, `${file}: manca il passaggio runtime del token`);
  }
});

test('le letture cross-repo del trasporto usano il PAT runtime anche nei dry-run', () => {
  const step = (yaml, name) => {
    const start = yaml.indexOf(`      - name: ${name}`);
    assert.notEqual(start, -1, `${name}: step mancante`);
    const next = yaml.indexOf('\n      - name:', start + 1);
    return yaml.slice(start, next === -1 ? yaml.length : next);
  };

  const transportDryRun = step(source('transport-identical-twins.yml'), "Cosa c'e' da portare (dry-run)");
  assert.match(transportDryRun, /runtime_pat="\$\{CORPUS_RUNTIME_PAT:-\}"/);
  assert.match(transportDryRun, /export GH_TOKEN="\$runtime_pat"/);
  assert.match(transportDryRun, /node scripts\/ci\/transport-identical-twins\.mjs/);

  const adaptedRealign = step(
    source('transport-identical-twins-realign.yml'),
    'Riallinea le baseline adapted dichiarate',
  );
  const exportAt = adaptedRealign.indexOf('export GH_TOKEN="$runtime_pat"');
  const commandAt = adaptedRealign.indexOf('node scripts/ci/realign-adapted-baseline.mjs');
  assert.ok(exportAt >= 0, 'realign adapted: manca l\'handoff del PAT dalla shell');
  assert.ok(commandAt > exportAt, 'realign adapted: il PAT deve essere esportato prima della lettura API');
});

test('i consumer del lease usano il PAT runtime per il bucket REST separato', () => {
  const files = [
    'issue-fix.yml',
    'issue-decompose.yml',
    'pr-redflag-fixer.yml',
    'pr-redcheck-fixer.yml',
  ];
  for (const file of files) {
    const steps = source(file).split(/\n(?=      - name: )/).filter((step) => step.includes('QUOTA_LEASE_ACTION:'));
    assert.ok(steps.length >= 2, `${file}: consumer lease inattesi o mancanti`);
    for (const step of steps) {
      if (file === 'issue-fix.yml' || file === 'issue-decompose.yml') {
        assert.match(step, /shell: corpus-routing-shell \{0\}/);
        assert.match(step, /CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: \$\{\{ steps\.corpus_rc_(before|after)\.outputs\.access_token \}\}/);
        assert.match(step, /runtime_pat="\$\{CORPUS_RUNTIME_PAT:-\}"[\s\S]*export GH_TOKEN="\$runtime_pat"/);
      } else {
        assert.match(
          step,
          /if \[ -n "\$\{CORPUS_RUNTIME_PAT:-\}" \]; then[\s\S]*export GH_TOKEN="\$CORPUS_RUNTIME_PAT"/,
          `${file}: il lease non passa il PAT dalla shell runtime nello stesso step`,
        );
      }
    }
  }
});

test('issue-fix legge il ref main del set identical trusted con git ls-remote, senza quota REST', () => {
  const yaml = source('issue-fix.yml');
  const start = yaml.indexOf('      - name: Materialize trusted identical fixer set from main');
  assert.ok(start >= 0, 'step trusted identical mancante');
  const end = yaml.indexOf('\n      - name:', start + 1);
  const step = yaml.slice(start, end < 0 ? yaml.length : end);
  assert.match(step, /runtime_pat="\$\{CORPUS_RUNTIME_PAT:-\}"/);
  assert.match(step, /if \[ -z "\$runtime_pat" \]; then[\s\S]*available=false/);
  assert.match(step, /trusted_sha=\$\(timeout --kill-after=1s 60s git ls-remote origin refs\/heads\/main \| cut -f1\)/);
  assert.doesNotMatch(step, /gh api "repos\/\$REPO\/git\/ref\/heads\/main"/,
    'la lettura del ref main non deve consumare quota REST (il PAT si esaurisce ogni ora)');
  assert.match(step, /git fetch --no-tags origin "\$trusted_sha"/);
});

test('i fixer materializzano gli helper trusted da main via Git, senza quota REST', () => {
  const cases = [
    ['pr-redcheck-fixer.yml', 'Materialize trusted round-marker helper from main'],
    ['pr-redflag-fixer.yml', 'Materialize trusted review scope from main'],
    ['pr-redflag-fixer.yml', 'Materialize trusted round-marker helper from main'],
  ];
  for (const [file, name] of cases) {
    const yaml = source(file);
    const start = yaml.indexOf(`      - name: ${name}`);
    assert.ok(start >= 0, `${file}: step «${name}» mancante`);
    const end = yaml.indexOf('\n      - name:', start + 1);
    const step = yaml.slice(start, end < 0 ? yaml.length : end);
    assert.ok(step.includes('git fetch --no-tags origin refs/heads/main'), `${file}: ${name}`);
    assert.ok(step.includes('git rev-parse --verify FETCH_HEAD'), `${file}: ${name}`);
    assert.equal(step.includes('gh api "repos/$REPO/git/ref/heads/main"'), false, `${file}: ${name}`);
  }
});

test('issue-fix passa la capability workflows dalla shell runtime al prompt', () => {
  const yaml = source('issue-fix.yml');
  assert.match(yaml, /echo "has_workflows_token=false" >> "\$GITHUB_OUTPUT"/);
  assert.match(yaml, /echo "has_workflows_token=true" >> "\$GITHUB_OUTPUT"/);
  assert.match(yaml, /steps\.scope_guard\.outputs\.has_workflows_token/);
  assert.doesNotMatch(
    yaml,
    /\$\{\{\s*env\.CORPUS_RUNTIME_PAT\s*!=/,
    'il prompt non deve valutare la presenza del PAT prima del caricamento runtime',
  );
});

test('i consumer che puliscono runtime_pat conservano l’exit status del comando', () => {
  const drainer = source('followup-drainer.yml');
  assert.match(drainer, /GH_TOKEN="\$runtime_pat" node scripts\/ci\/followup-drainer\.mjs\n\s+rc=\$\?\n\s+unset runtime_pat\n\s+exit "\$rc"/);

  const autorebase = source('pr-autorebase.yml');
  assert.match(autorebase, /GH_TOKEN="\$runtime_pat" node scripts\/ci\/pr-autorebase\.mjs --dry-run\n\s+rc=\$\?/);
  assert.match(autorebase, /GH_TOKEN="\$runtime_pat" node scripts\/ci\/pr-autorebase\.mjs\n\s+rc=\$\?/);
  assert.match(autorebase, /unset runtime_pat\n\s+exit "\$rc"/,
    'pr-autorebase: unset non deve mascherare un errore del consumer');

  const rescuer = source('review-quota-rescuer.yml');
  assert.match(rescuer, /GH_TOKEN="\$rescuer_token" GH_FALLBACK_TOKEN="\$fallback_pat" node scripts\/ci\/review-quota-rescuer\.mjs\n\s+rc=\$\?\n\s+unset runtime_pat rescuer_token fallback_pat\n\s+exit "\$rc"/,
    'review-quota-rescuer: unset non deve mascherare il fallimento della probe o del rerun');
});

test('la sonda del repo e le regex esportate restano allineate', () => {
  const probe = readFileSync(new URL('../../scripts/ci/probe-workflow-scope.mjs', import.meta.url), 'utf8');
  assert.match(probe, /const token = process\.env\.PUSH_TOKEN/,
    'la sonda deve continuare a rifiutare di indovinare l\'identità da GH_TOKEN');
  assert.match(PROBE_SHELL_PUSH_TOKEN_RE.source, /CORPUS_RUNTIME_PAT/);
  assert.match('PUSH_TOKEN="$CORPUS_RUNTIME_PAT"', PROBE_SHELL_PUSH_TOKEN_RE);
  assert.match('GH_TOKEN: ${{ env.CORPUS_RUNTIME_PAT }}', ENV_CONTEXT_HANDOFF_RE);
  assert.match(IF_ENV_TOKEN_RE.source, /GITHUB_PAT/);
  assert.match(ENV_CONTEXT_HANDOFF_RE.source, /GH_TOKEN/);
  assert.match(PROBE_ENV_PUSH_TOKEN_RE.source, /PUSH_TOKEN/);
});

test('routing federato confina il PAT al figlio e conserva lo stato del comando', async () => {
  const env = {
    GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
    GITHUB_REF: 'refs/heads/main',
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
    GH_TOKEN: 'installation-fixture',
  };
  const spawnWith = (expectedToken) => (executable, args, options) => {
    assert.equal(executable, 'bash');
    assert.deepEqual(args, ['--noprofile', '--norc', '-e', '/tmp/runner-fixture.sh']);
    assert.equal(options.env.CORPUS_RUNTIME_PAT, expectedToken);
    assert.equal(options.env.GH_TOKEN, 'installation-fixture');
    assert.equal(options.env.CORPUS_ROUTING_NODE, process.execPath);
    assert.equal(options.env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN, undefined);
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('exit', 7));
    return child;
  };
  assert.equal(await runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env, readPat: async (input) => {
      assert.equal(input.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN, 'google-fixture');
      return 'repo-fixture';
    }, spawnImpl: spawnWith('repo-fixture'),
  }), 7);
  assert.equal(await runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env, readPat: async () => { throw new Error('fixture unavailable'); }, spawnImpl: spawnWith(''),
  }), 7);
  assert.equal(await runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env: { ...env, CORPUS_RUNTIME_PAT: 'historical-fixture', CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: '' },
    readPat: async () => assert.fail('missing federation reached Remote Config'),
    spawnImpl: spawnWith(''),
  }), 7);
  await assert.rejects(runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env: { ...env, GITHUB_REF: 'refs/heads/other' },
    readPat: async () => assert.fail('untrusted ref read a PAT'),
    spawnImpl: () => assert.fail('untrusted ref invoked the shell'),
  }), /authorized restored corpus workflow/);
});

test('il PAT del bridge richiede un workflow autorizzato nel corpus ripristinato', async () => {
  const env = {
    GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
    GITHUB_REF: 'refs/heads/main',
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
  };
  assert.equal(await readCorpusRoutingPat({ env, readPat: async () => 'repo-fixture' }), 'repo-fixture');
  const registration = 'refs/heads/codex-consolato-canton-editorial-registration';
  const native = {
    ...env,
    GITHUB_REF: registration,
    GITHUB_EVENT_NAME: 'issues',
    GITHUB_WORKFLOW_REF: `${env.GITHUB_REPOSITORY}/.github/workflows/issue-fix.yml@${registration}`,
  };
  assert.equal(await readCorpusRoutingPat({
    env: native, readPat: async () => 'native-fixture',
  }), 'native-fixture');
  await assert.rejects(readCorpusRoutingPat({
    env: { ...native, GITHUB_EVENT_NAME: 'workflow_dispatch' },
    readPat: async () => assert.fail('untrusted event reached Remote Config'),
  }), /authorized restored corpus workflow/);

  for (const [overrides, error] of [
    [{ GITHUB_REPOSITORY: 'other/frontaliere-articles' }, /authorized restored corpus workflow/],
    [{ GITHUB_REF: 'refs/heads/other' }, /authorized restored corpus workflow/],
    [{ CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: '' }, /credential unavailable/],
  ]) {
    await assert.rejects(readCorpusRoutingPat({
      env: { ...env, ...overrides },
      readPat: async () => assert.fail('unexpected Remote Config read'),
    }), error);
  }
});

test('il bridge importa gli helper senza innescare il percorso CLI', () => {
  const action = readFileSync(new URL('../../.github/actions/claude-codex-fallback/action.yml', import.meta.url), 'utf8');
  assert.match(action, /pathToFileURL\(process\.env\.CORPUS_AUTH_HELPER\)/);
  assert.match(action, /CORPUS_AUTH_HELPER="\$auth_root\/scripts\/ci\/run-corpus-routing-with-pat\.mjs"/);
  const helper = path.join(ROOT, 'scripts/ci/run-corpus-routing-with-pat.mjs');
  const program = `
    import { pathToFileURL } from 'node:url';
    const { readCorpusRoutingPat } = await import(pathToFileURL(process.env.CORPUS_AUTH_HELPER));
    const env = {
      GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
      GITHUB_REF: 'refs/heads/main',
      CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
    };
    process.stdout.write(await readCorpusRoutingPat({ env, readPat: async () => 'repo-fixture' }));
  `;
  const run = (args) => spawnSync(process.execPath, ['--input-type=module', '-e', program, ...args], {
    env: { ...process.env, CORPUS_AUTH_HELPER: helper },
    encoding: 'utf8',
  });

  assert.equal(run([helper]).status, 1, 'a matching argv[1] starts the CLI by mistake');
  const result = run([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'repo-fixture');
  assert.equal(result.stderr, '');
});

test('il push di recupero rifiuta repository, ref o issue non autorizzati senza stampare il PAT', () => {
  const script = path.join(ROOT, 'scripts/ci/push-restored-fixer-head.sh');
  const fixture = {
    GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
    GITHUB_REF: 'refs/heads/main',
    ISSUE: '12',
    CORPUS_RUNTIME_PAT: 'private-test-credential',
    CORPUS_ROUTING_NODE: process.execPath,
  };
  for (const invalid of [
    { GITHUB_REPOSITORY: 'other/frontaliere-articles' },
    { GITHUB_REF: 'refs/heads/fix/issue-12' },
    { ISSUE: '12:refs/heads/main' },
    { CORPUS_RUNTIME_PAT: '' },
  ]) {
    const result = spawnSync('bash', [script], {
      cwd: ROOT,
      env: { ...process.env, ...fixture, ...invalid },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /No authorized credential/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-test-credential/);
  }
});

test('fix e decompose preparano gli helper da uno SHA fidato prima del bridge', () => {
  for (const file of ['issue-fix.yml', 'issue-decompose.yml']) {
    const yaml = source(file);
    const snapshotAt = yaml.indexOf('id: corpus_auth_snapshot');
    const authAt = yaml.indexOf('id: corpus_rc_before');
    const agentAt = yaml.indexOf('uses: ./.github/actions/claude-codex-fallback');
    const refreshAt = yaml.indexOf('id: corpus_rc_after');
    assert.ok(snapshotAt > 0 && snapshotAt < authAt && authAt < agentAt && agentAt < refreshAt);
    const snapshot = yaml.slice(snapshotAt, authAt);
    assert.match(snapshot, /git rev-parse HEAD\)" = "\$ROUTING_COMMIT"/);
    assert.match(snapshot, /mktemp -d "\$RUNNER_TEMP\/corpus-agent-auth\./);
    assert.match(snapshot, /git archive "\$ROUTING_COMMIT"/);
    assert.match(snapshot, /corpus-routing-shell/);
    const auth = yaml.slice(authAt, agentAt);
    assert.match(auth, /github\.repository == 'consolatoliechtenstein-art\/frontaliere-articles' && \(github\.ref == 'refs\/heads\/main'/);
    assert.match(auth, /create_credentials_file: false/);
    assert.match(auth, /export_environment_variables: false/);
    assert.match(yaml, /codex_corpus_rc_access_token: \$\{\{ steps\.corpus_rc_before\.outputs\.access_token \}\}/);
    // The loader does not hand the owner PAT to these two workflows (no opt-in), so the
    // only `env.` reference left is the codex_github_token input, which stays empty by design.
    assert.doesNotMatch(yaml.replace(/^\s*codex_github_token:.*$/gm, ''), /env\.CORPUS_RUNTIME_PAT/);
    assert.doesNotMatch(yaml, /CORPUS_RC_LOAD_OWNER_PAT: '1'/);
  }
});

test('gli eventi della nuova identità raggiungono fixer e decomposer solo dal sender atteso', () => {
  for (const file of ['issue-fix.yml', 'issue-decompose.yml']) {
    assert.match(source(file), /github\.event\.sender\.login == github\.repository_owner/);
  }
  const drainer = source('followup-drainer.yml');
  assert.match(drainer, /^  id-token: write$/m);
  assert.match(drainer, /shell: node scripts\/ci\/run-corpus-routing-with-pat\.mjs \{0\}/);
  assert.doesNotMatch(drainer, /GITHUB_PAT_NANAKO|FIREBASE_SERVICE_ACCOUNT_JSON/);
});

test('--agent-step aggiunge solo pipefail: nessun ramo per il repository dell account precedente', async () => {
  const env = {
    GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles',
    GITHUB_REF: 'refs/heads/main',
    CORPUS_REMOTE_CONFIG_ACCESS_TOKEN: 'google-fixture',
  };
  const spawnImpl = (executable, args, options) => {
    assert.equal(executable, 'bash');
    assert.deepEqual(args, ['--noprofile', '--norc', '-e', '-o', 'pipefail', '/tmp/runner-fixture.sh']);
    assert.equal(options.env.CORPUS_RUNTIME_PAT, 'repo-fixture');
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('exit', 0));
    return child;
  };
  assert.equal(await runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env, readPat: async () => 'repo-fixture', spawnImpl, agentStep: true,
  }), 0);
  await assert.rejects(runCorpusRoutingWithPat('/tmp/runner-fixture.sh', {
    env: { ...env, GITHUB_REPOSITORY: 'former-owner/frontaliere-articles' },
    readPat: async () => assert.fail('a foreign repository read a PAT'),
    spawnImpl: () => assert.fail('a foreign repository invoked the shell'),
    agentStep: true,
  }), /authorized restored corpus workflow/);
});
