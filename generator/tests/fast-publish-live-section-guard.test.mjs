// F1, fan-out dei recuperi: un recupero (reconcile, readiness-recovery) non
// deve essere dispatchato su una sezione che ha gia' una run viva di
// fast-publish-section, perche' sostituirebbe il pending queue:single (il job
// stage del push cancellato dopo 8 s) e, a ogni avanzamento di main, rilancerebbe
// lo stesso backfill. I test girano l'helper vero e gli snippet veri dei workflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isDryTitle, liveSectionsFromRuns, sectionFromTitle, sectionsFromJobs } from '../../scripts/ci/live-fast-publish-sections.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const helper = path.join(repoRoot, 'scripts/ci/live-fast-publish-sections.mjs');
const reconcileYml = readFileSync(path.join(repoRoot, '.github/workflows/reconcile-section-pages.yml'), 'utf8');
const publishYml = readFileSync(path.join(repoRoot, '.github/workflows/fast-publish-section.yml'), 'utf8');

const NOW = Date.parse('2026-11-28T17:00:00Z');
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const title = (section, nonce = 'x') => `cover-publish-section / ${section} / nonce=${nonce} / dry=false / c=none`;
const run = (id, status, displayTitle, minutesAgo = 30) => ({ id, status, display_title: displayTitle, created_at: iso(minutesAgo) });
const AUTO = 'cover-publish-section / auto / nonce=none / dry= / c=none';

test('attribuisce le run dispatchate dal titolo e le run di push dai job matrix', async () => {
  const jobs = {
    10: [{ name: 'resolve' }, { name: 'stage (canton-gr)', status: 'completed' }, { name: 'coordinate_api_release' }],
    11: [{ name: 'resolve' }],
  };
  const result = await liveSectionsFromRuns([
    run(1, 'in_progress', title('canton-vd', 'reconcile-9-canton-vd')),
    run(2, 'queued', title('canton-ne', 'readiness-recovery-g1-8-canton-ne')),
    run(10, 'in_progress', AUTO),
    run(11, 'queued', AUTO),
  ], { now: NOW, jobsForRun: async (r) => jobs[r.id] });
  assert.deepEqual(result.sections, ['canton-gr', 'canton-ne', 'canton-vd']);
  assert.deepEqual(result.runs['canton-gr'], [10]);
  assert.deepEqual(result.unscoped, [11], 'una push ancora in resolve non attribuisce nessuna sezione');
});

test('ignora run concluse, la run esclusa e le run piu vecchie della finestra', async () => {
  const result = await liveSectionsFromRuns([
    run(1, 'completed', title('canton-ag')),
    run(2, 'in_progress', title('canton-be')),
    run(3, 'in_progress', title('canton-fr'), 7 * 60),
    run(4, 'pending', title('canton-ge')),
  ], { now: NOW, excludeRunId: '2' });
  assert.deepEqual(result.sections, ['canton-ge']);
});

test('una lettura dei job fallita non attribuisce la run a nessuna sezione', async () => {
  const result = await liveSectionsFromRuns([run(5, 'queued', AUTO)], {
    now: NOW,
    jobsForRun: async () => { throw new Error('HTTP 502'); },
  });
  assert.deepEqual(result, { sections: [], runs: {}, unscoped: [5] });
});

test('parser di titolo e job rifiutano nomi che non sono sezioni cantonali', () => {
  assert.equal(sectionFromTitle(title('canton-ti')), 'canton-ti');
  assert.equal(sectionFromTitle(AUTO), null);
  assert.equal(sectionFromTitle(title('svizzera')), null);
  assert.deepEqual(sectionsFromJobs([{ name: 'finalize (canton-zh)' }, { name: 'stage (canton-zh)' }, { name: 'stage (frontaliere)' }]), ['canton-zh']);
});

function withFakeGh(callback) {
  const dir = mkdtempSync(path.join(tmpdir(), 'live-guard-'));
  try {
    const runs = [
      run(101, 'in_progress', AUTO), run(102, 'queued', title('canton-sg')),
      run(103, 'completed', title('canton-lu')), run(104, 'in_progress', title('canton-ow'), 2),
    ];
    writeFileSync(path.join(dir, 'runs.json'), JSON.stringify([{ workflow_runs: runs.slice(0, 2) }, { workflow_runs: runs.slice(2) }]));
    writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify([{ jobs: [{ name: 'stage (canton-gr)' }, { name: 'finalize (canton-gr)' }] }]));
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
case "$*" in
  *"/jobs"*) cat "${dir}/jobs.json" ;;
  *"/workflows/fast-publish-section.yml/runs"*) cat "${dir}/runs.json" ;;
  *) echo "gh inatteso: $*" >&2; exit 9 ;;
esac
`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    return callback(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('la CLI legge run e job via gh (pagine slurp) ed esclude la run indicata', () => {
  withFakeGh((dir) => {
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    const out = JSON.parse(execFileSync('node', [helper, '--repo', 'o/r', '--exclude-run', '102', '--max-age-hours', '1000'], { encoding: 'utf8', env }));
    assert.deepEqual(out.sections, ['canton-gr', 'canton-ow']);
    // la finestra di 1000 h non taglia nulla; 103 e' completata, 102 esclusa
    assert.deepEqual(out.runs['canton-gr'], [101]);
    const bad = spawnSync('node', [helper, '--repo', 'non-valido'], { encoding: 'utf8', env });
    assert.notEqual(bad.status, 0);
  });
});

// Estrae dal workflow il blocco di shell che filtra le sezioni del backfill e
// lo esegue con un `node` finto che risponde come l'helper.
function reconcileFilter(dispatchSections, liveJson) {
  const start = reconcileYml.indexOf('            if live_sections="$(node scripts/ci/live-fast-publish-sections.mjs');
  const end = reconcileYml.indexOf(`            if [ "$dispatch_sections" = '[]' ]; then`, start);
  assert.ok(start > 0 && end > start, 'blocco di filtro non trovato nel reconcile');
  const snippet = reconcileYml.slice(start, end);
  const dir = mkdtempSync(path.join(tmpdir(), 'live-guard-yml-'));
  try {
    writeFileSync(path.join(dir, 'node'), liveJson === null ? '#!/usr/bin/env bash\nexit 1\n' : `#!/usr/bin/env bash\ncat <<'J'\n${liveJson}\nJ\n`);
    chmodSync(path.join(dir, 'node'), 0o755);
    const script = `set -euo pipefail\ndispatch_sections='${dispatchSections}'\nGITHUB_REPOSITORY=o/r\n${snippet}\nprintf '\\n@@RESULT@@%s' "$dispatch_sections"\n`;
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
    assert.equal(result.status, 0, result.stderr);
    const [log, value] = result.stdout.split('\n@@RESULT@@');
    return { sections: JSON.parse(value).map((s) => s.section), stdout: log, stderr: result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const eight = JSON.stringify(['canton-vd', 'canton-sz', 'canton-sh', 'canton-sg', 'canton-lu', 'canton-gr', 'canton-gl', 'canton-appenzello'].map((section) => ({ section })));

test('reconcile: le 8 sezioni con 404 noti non si ridispatchano sopra una run viva di un altro commit', () => {
  const live = JSON.stringify({ sections: ['canton-gr', 'canton-lu', 'canton-vd'], runs: {}, unscoped: [] });
  const out = reconcileFilter(eight, live);
  assert.deepEqual(out.sections, ['canton-sz', 'canton-sh', 'canton-sg', 'canton-gl', 'canton-appenzello']);
  assert.match(out.stderr + out.stdout, /backfill rimandato/);
});

test('reconcile: con tutte le sezioni coperte non resta nulla da dispatchare (404 ripresi alla conclusione della run viva)', () => {
  const live = JSON.stringify({ sections: JSON.parse(eight).map((s) => s.section), runs: {}, unscoped: [] });
  assert.deepEqual(reconcileFilter(eight, live).sections, []);
});

test('reconcile: nessuna run viva = tutti i 404 noti restano da ripubblicare (nessun articolo perso)', () => {
  const live = JSON.stringify({ sections: [], runs: {}, unscoped: [] });
  assert.equal(reconcileFilter(eight, live).sections.length, 8);
});

test('reconcile: helper illeggibile = comportamento di prima, il backfill procede', () => {
  const out = reconcileFilter(eight, null);
  assert.equal(out.sections.length, 8);
  assert.match(out.stderr + out.stdout, /non leggibili/);
});

test('reconcile: il controllo per sezione vale solo senza flip pendente, che richiede la coorte completa', () => {
  const guard = reconcileYml.indexOf('live-fast-publish-sections.mjs');
  const flipBranch = reconcileYml.indexOf('# An edge flip needs a complete cohort');
  const nonFlipBranch = reconcileYml.indexOf(`if [ "$PENDING_EDGE_FLIP" != 'true' ]; then\n            active_sections=`);
  assert.ok(nonFlipBranch > 0 && guard > nonFlipBranch && guard < flipBranch);
});

test('readiness-recovery: la guardia delle run vive precede la recovery e la condiziona', () => {
  const guardStep = publishYml.indexOf('id: readiness_live_guard');
  const recoveryStep = publishYml.indexOf('name: Queue recovery after API readiness timeout');
  assert.ok(guardStep > 0 && recoveryStep > guardStep);
  const recovery = publishYml.slice(recoveryStep, publishYml.indexOf('run: bash scripts/ci/fast-publish-section-readiness-recovery.sh', recoveryStep));
  assert.match(recovery, /steps\.readiness_live_guard\.outputs\.skip != 'true'/);
  const guard = publishYml.slice(guardStep, recoveryStep);
  assert.match(guard, /--exclude-run "\$GITHUB_RUN_ID"/);
  assert.match(guard, /continue-on-error: true/);
});

test('l helper non e un trigger di publish: modificarlo non deve bootstrappare la matrice R2', () => {
  assert.ok(!publishYml.includes("'scripts/ci/live-fast-publish-sections.mjs'"));
});

test('nessun workflow ne script attivo invoca piu i recuperi legacy che rilanciavano 24 sezioni', () => {
  const legacy = ['fast-publish-section-recovery.sh', 'dispatch-bounded-section-replay.sh'];
  const files = [
    ...readdirSync(path.join(repoRoot, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => path.join('.github/workflows', f)),
    ...readdirSync(path.join(repoRoot, 'scripts/ci')).filter((f) => /\.(sh|mjs)$/.test(f)).map((f) => path.join('scripts/ci', f)),
  ].filter((f) => statSync(path.join(repoRoot, f)).isFile());
  const offenders = [];
  for (const file of files) {
    if (file === 'scripts/ci/fast-publish-section.mjs' || file === 'scripts/ci/fast-publish-section-preflight.sh') continue; // inventari di path, non invocazioni
    const text = readFileSync(path.join(repoRoot, file), 'utf8');
    for (const name of legacy) {
      if (new RegExp(`(bash|source|\\.)\\s+\\S*${name.replace('.', '\\.')}`).test(text)) offenders.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(offenders, []);
});

// --guard-section: gira l'helper vero con un `gh` finto che risponde come l'API.
function guardSection(section, ghScript) {
  const dir = mkdtempSync(path.join(tmpdir(), 'live-guard-cli-'));
  try {
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash\n${ghScript}\n`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const out = path.join(dir, 'output');
    writeFileSync(out, '');
    const result = spawnSync('node', [helper, '--repo', 'o/r', '--exclude-run', '1', '--guard-section', section], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out },
    });
    return { status: result.status, stderr: result.stderr, output: readFileSync(out, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('guard-section: una run viva sulla sezione (la corrente esclusa) salta la recovery; le altre sezioni no', () => {
  const runs = JSON.stringify([{ workflow_runs: [
    { id: 1, status: 'in_progress', display_title: title('canton-gr'), created_at: new Date().toISOString() },
    { id: 2, status: 'queued', display_title: title('canton-vd'), created_at: new Date().toISOString() },
  ] }]);
  const gh = `cat <<'J'\n${runs}\nJ`;
  const vd = guardSection('canton-vd', gh);
  assert.equal(vd.status, 0);
  assert.equal(vd.output, 'skip=true\n');
  assert.match(vd.stderr, /non accodata per canton-vd/);
  const gr = guardSection('canton-gr', gh);
  assert.equal(gr.output, 'skip=false\n', 'la run corrente (id 1) e\' esclusa');
});

test('guard-section: lettura fallita = skip=false ed esce 0 (la recovery si accoda come prima)', () => {
  const failed = guardSection('canton-vd', 'exit 1');
  assert.equal(failed.status, 0);
  assert.equal(failed.output, 'skip=false\n');
  assert.match(failed.stderr, /non leggibili/);
});

test('il workflow delega la guardia all helper e il blocco inline non esiste piu', () => {
  assert.match(publishYml, /run: node scripts\/ci\/live-fast-publish-sections\.mjs --repo "\$REPOSITORY" --exclude-run "\$GITHUB_RUN_ID" --guard-section "\$SECTION"/);
});

// ── dry-run, modo guard che non fallisce mai, stdout senza GITHUB_OUTPUT ──
const dryTitle = (section) => `cover-publish-section / ${section} / nonce=x / dry=true / c=none`;

test('un dry-run non copre la sezione ne diventa non attribuito, anche se i job nominano la sezione', async () => {
  assert.equal(isDryTitle(dryTitle('canton-vd')), true);
  assert.equal(isDryTitle(title('canton-vd')), false);
  assert.equal(isDryTitle(AUTO), false);
  let jobCalls = 0;
  const out = await liveSectionsFromRuns([
    run(1, 'in_progress', dryTitle('canton-vd')),
    run(2, 'queued', title('canton-gr')),
    run(3, 'queued', 'cover-publish-section / auto / nonce=none / dry=true / c=none'),
  ], { now: NOW, jobsForRun: async () => { jobCalls += 1; return [{ name: 'stage (canton-vd)' }]; } });
  assert.deepEqual(out.sections, ['canton-gr']);
  assert.deepEqual(out.unscoped, []);
  assert.equal(jobCalls, 0, 'nessuna ricaduta sull attribuzione dai job');
});

test('il titolo del run-name del workflow ha il formato che l helper legge', () => {
  assert.match(publishYml, /^run-name: cover-publish-section \/ \$\{\{ inputs\.section \|\| 'auto' \}\} \/ nonce=\$\{\{ inputs\.dispatch_nonce \|\| 'none' \}\} \/ dry=\$\{\{ inputs\.dry_run \}\} \/ c=/m);
});

function guardRun(argv, { ghScript = 'exit 1', output = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'live-guard-cli2-'));
  try {
    writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash\n${ghScript}\n`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const out = path.join(dir, 'output');
    writeFileSync(out, '');
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    delete env.GITHUB_OUTPUT;
    if (output) env.GITHUB_OUTPUT = out;
    const result = spawnSync('node', [helper, ...argv], { encoding: 'utf8', env });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, file: readFileSync(out, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('guard-section: dry-run vivo sulla sezione non salta la recovery', () => {
  const runs = JSON.stringify([{ workflow_runs: [
    { id: 2, status: 'queued', display_title: dryTitle('canton-vd'), created_at: new Date().toISOString() },
  ] }]);
  const r = guardRun(['--repo', 'o/r', '--guard-section', 'canton-vd'], { ghScript: `cat <<'J'\n${runs}\nJ` });
  assert.equal(r.status, 0);
  assert.equal(r.file, 'skip=false\n');
});

for (const [name, argv] of [
  ['sezione non cantonale', ['--repo', 'o/r', '--guard-section', 'svizzera']],
  ['--repo mancante', ['--guard-section', 'canton-vd']],
  ['--repo non valido', ['--repo', 'non-valido', '--guard-section', 'canton-vd']],
  ['argomento sconosciuto', ['--repo', 'o/r', '--guard-section', 'canton-vd', '--boh', 'x']],
  ['gh che fallisce', ['--repo', 'o/r', '--guard-section', 'canton-vd']],
]) {
  test(`guard-section: ${name} = skip=false, warning, uscita 0`, () => {
    const r = guardRun(argv);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.file, 'skip=false\n');
    assert.match(r.stderr, /::warning::/);
  });
}

test('guard-section: un output di gh inatteso (non JSON) non fa fallire il job', () => {
  const r = guardRun(['--repo', 'o/r', '--guard-section', 'canton-vd'], { ghScript: 'echo "non json"' });
  assert.equal(r.status, 0);
  assert.equal(r.file, 'skip=false\n');
});

test('guard-section: senza GITHUB_OUTPUT stampa skip=... su stdout', () => {
  const r = guardRun(['--repo', 'o/r', '--guard-section', 'canton-vd'], { output: false });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'skip=false\n');
});

test('reconcile: le run non attribuibili compaiono nel notice senza bloccare il backfill', () => {
  const live = JSON.stringify({ sections: [], runs: {}, unscoped: [77] });
  const out = reconcileFilter(eight, live);
  assert.equal(out.sections.length, 8);
  assert.match(out.stderr + out.stdout, /non attribuibili a una sezione[^\n]*\[77\]/);
});
