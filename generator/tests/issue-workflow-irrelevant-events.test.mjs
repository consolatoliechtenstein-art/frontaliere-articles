/**
 * issue-workflow-irrelevant-events.test.mjs — gli eventi `issues: labeled` che
 * l'`if:` del job scarterebbe non devono entrare nella coda per-issue di
 * `issue-fix.yml` e `issue-decompose.yml`.
 *
 * `on: issues: [labeled]` non filtra per nome di label: ogni label su ogni issue
 * crea una run (il 04/12 sono state 148 per workflow a fronte di 5 issue nuove).
 * La run non si puo' evitare, ma `concurrency` e' valutata PRIMA dell'`if:` del
 * job: con la sola chiave `issue-fix-<numero>` una label qualunque, messa mentre
 * il fixer lavora, entrava nel gruppo dell'issue e sfrattava la pending utile.
 * Il gruppo per-issue deve quindi valere solo per l'evento accettato dal job
 * (label di dispatch + sender autorizzato); gli altri prendono un gruppo unico.
 *
 * La chiave viene VALUTATA, non solo cercata nel testo: un test su regex
 * lascerebbe passare un'espressione sintatticamente piena e semanticamente
 * costante, che e' esattamente la classe di regressione che questo file chiude.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');

/** Valore del `group:` del blocco `concurrency:` di primo livello. */
function topLevelGroup(yaml) {
  const m = /^concurrency:\s*\n((?:[ \t]+.*\n|[ \t]*\n)+)/m.exec(yaml);
  assert.ok(m, 'concurrency di primo livello mancante');
  const group = /^[ \t]+group:\s*(.+)$/m.exec(m[1]);
  assert.ok(group, 'group mancante');
  const cancel = /^[ \t]+cancel-in-progress:\s*(.+)$/m.exec(m[1]);
  return { group: group[1].trim(), cancel: cancel ? cancel[1].trim() : null };
}

/** Valuta `${{ ... }}` con il sottoinsieme di espressioni usato dal group. */
function evaluateGroup(group, github) {
  const m = /^\$\{\{\s*([\s\S]+?)\s*\}\}$/.exec(group);
  assert.ok(m, `il group deve essere una singola espressione: ${group}`);
  const format = (fmt, ...args) => fmt.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
  const startsWith = (a, b) => String(a).toLowerCase().startsWith(String(b).toLowerCase());
  const body = m[1].replace(/\bgithub\.event\./g, 'github.event.');
  // eslint-disable-next-line no-new-func
  return new Function('github', 'format', 'startsWith', `return (${body});`)(github, format, startsWith);
}

const ctx = ({ label, sender = 'consolatoliechtenstein-art', issue = 7, runId = 1000 }) => ({
  repository_owner: 'consolatoliechtenstein-art',
  run_id: runId,
  event: { label: { name: label }, sender: { login: sender }, issue: { number: issue } },
});

const CASES = [
  { file: 'issue-fix.yml', label: 'agent:fix', prefix: 'issue-fix' },
  { file: 'issue-decompose.yml', label: 'agent:decompose', prefix: 'issue-decompose' },
];

for (const { file, label, prefix } of CASES) {
  test(`${file}: la label di dispatch di un sender autorizzato resta sul gruppo per-issue`, () => {
    const { group } = topLevelGroup(read(file));
    for (const sender of ['consolatoliechtenstein-art', 'valerielinc-ops', 'claude-bot']) {
      assert.equal(evaluateGroup(group, ctx({ label, sender, issue: 7, runId: 1 })), `${prefix}-7`, sender);
    }
    assert.equal(
      evaluateGroup(group, ctx({ label, issue: 7, runId: 1 })),
      evaluateGroup(group, ctx({ label, issue: 7, runId: 2 })),
      'due dispatch sulla stessa issue devono restare serializzati',
    );
    assert.notEqual(
      evaluateGroup(group, ctx({ label, issue: 7 })),
      evaluateGroup(group, ctx({ label, issue: 8 })),
      'issue diverse non devono sfrattarsi',
    );
  });

  test(`${file}: label irrilevanti o sender non autorizzato non entrano nel gruppo dell'issue`, () => {
    const { group } = topLevelGroup(read(file));
    const relevant = evaluateGroup(group, ctx({ label, issue: 7 }));
    const seen = new Set();
    for (const irrelevant of ['fu-prio:high', 'bug', 'agent:fix-queued', 'agent:decompose-queued', 'needs-human']) {
      const key = evaluateGroup(group, ctx({ label: irrelevant, issue: 7, runId: 500 + seen.size }));
      assert.notEqual(key, relevant, `la label ${irrelevant} condividerebbe la coda del dispatch`);
      assert.match(key, new RegExp(`^${prefix}-skip-\\d+$`));
      seen.add(key);
    }
    assert.equal(seen.size, 5, 'ogni evento irrilevante ha un gruppo unico (nessuna coda, nessuno sfratto)');
    const stranger = evaluateGroup(group, ctx({ label, sender: 'some-stranger', issue: 7, runId: 900 }));
    assert.equal(stranger, `${prefix}-skip-900`);
  });

  test(`${file}: il gruppo usa le stesse condizioni dell'if del job e non cancella il lavoro in corso`, () => {
    const yaml = read(file);
    const { group, cancel } = topLevelGroup(yaml);
    assert.equal(cancel, 'false', 'cancel-in-progress deve restare false: il lavoro in corso ha costo e lease');
    assert.ok(group.includes(`github.event.label.name == '${label}'`));
    const jobIf = yaml.split('\njobs:')[1];
    assert.ok(jobIf.includes(`github.event.label.name == '${label}'`), 'label diversa fra group e if del job');
    for (const predicate of [
      'github.event.sender.login == github.repository_owner',
      "github.event.sender.login == 'valerielinc-ops'",
      "startsWith(github.event.sender.login, 'claude')",
    ]) {
      assert.ok(group.includes(predicate), `group senza il gate sender: ${predicate}`);
      assert.ok(jobIf.includes(predicate), `if del job senza il gate sender: ${predicate}`);
    }
    assert.match(group, /github\.event\.issue\.number/);
  });
}

test('followup-drainer: nessuna concurrency di run, filtro per label sul job', () => {
  const yaml = read('followup-drainer.yml');
  assert.ok(!/^concurrency:/m.test(yaml), 'il mutex del drainer sta sul job, non sulla run');
  assert.match(yaml, /github\.event\.label\.name == 'agent:fix-queued'/);
  assert.match(yaml, /github\.event\.label\.name == 'agent:decompose-queued'/);
  assert.match(yaml, /github\.event\.workflow_run\.conclusion != 'skipped'/);
});
