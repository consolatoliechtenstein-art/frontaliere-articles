import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  approvedAutoMergeSkipsMainMerge,
  branchRulesRequireUpToDate,
  parsePaginatedPullRequests,
  rebaseActionForLgtmPr,
} from '../../scripts/ci/pr-autorebase.mjs';

const SOURCE = readFileSync(new URL('../../scripts/ci/pr-autorebase.mjs', import.meta.url), 'utf8');
const HEAD = 'a1'.repeat(20);
const OLD_HEAD = 'b2'.repeat(20);
const REVISION = `body:${'c3'.repeat(32)}`;

function review(overrides = {}) {
  return {
    id: 1,
    user: { login: 'frontaliere-automation[bot]', type: 'Bot' },
    state: 'COMMENTED',
    commit_id: HEAD,
    submitted_at: '2026-12-05T10:00:00Z',
    body: `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\n## Findings (Important: 0, Nit: 0)\n\n## LGTM\n`,
    ...overrides,
  };
}

function decide(overrides = {}) {
  return approvedAutoMergeSkipsMainMerge({
    autoMergeEnabled: true,
    reviews: [review()],
    head: HEAD,
    reviewRevision: REVISION,
    reviewerVerdict: 'lgtm',
    mergeable: 'MERGEABLE',
    branchRequiresUpToDate: false,
    stuckRed: false,
    ...overrides,
  });
}

const RULES_NOT_STRICT = [
  { type: 'deletion' },
  {
    type: 'required_status_checks',
    parameters: {
      strict_required_status_checks_policy: false,
      required_status_checks: [{ context: 'tests (node --test)' }],
    },
  },
];

test('PR approvata sulla HEAD, auto-merge attivo, senza conflitti, ruleset non strict: niente merge di main', () => {
  const decision = decide();
  assert.equal(decision.skip, true);
  assert.match(decision.reason, /auto-merge attivo/);
});

test('PR approvata ma in conflitto (o mergeability non provata): si procede come prima', () => {
  for (const mergeable of ['CONFLICTING', 'UNKNOWN', '', undefined]) {
    assert.equal(decide({ mergeable }).skip, false, `mergeable=${String(mergeable)}`);
  }
});

test('senza auto-merge attivo il filtro non salta', () => {
  for (const autoMergeEnabled of [false, undefined, 'true']) {
    assert.equal(decide({ autoMergeEnabled }).skip, false);
  }
});

test('senza LGTM approvante sulla HEAD corrente il comportamento resta quello di prima', () => {
  assert.equal(decide({ reviewerVerdict: 'blocking' }).skip, false);
  assert.equal(decide({ reviewerVerdict: 'none' }).skip, false);
  assert.equal(decide({ reviewerVerdict: 'unknown' }).skip, false);
  assert.equal(decide({ reviews: [] }).skip, false);
  assert.equal(decide({ reviews: null }).skip, false);
  // LGTM solo su una HEAD precedente: non vale come approvazione della HEAD.
  assert.equal(decide({ reviews: [review({ commit_id: OLD_HEAD })] }).skip, false);
  // La review sulla HEAD e' di un'altra revisione del body.
  assert.equal(decide({ reviews: [review()], reviewRevision: `body:${'d4'.repeat(32)}` }).skip, false);
});

test('un 🔴 Important sulla HEAD, anche con `## LGTM`, non e\' approvante', () => {
  const red = review({
    body: `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\n## Findings (Important: 1, Nit: 0)\n\n- scripts/x.mjs:10: 🔴 Important — rompe il contratto\n\n## LGTM\n`,
  });
  assert.equal(decide({ reviews: [red] }).skip, false);
});

test('conta l\'ULTIMA review del bot sulla HEAD: un 🔴 successivo a un LGTM annulla il salto', () => {
  const lgtm = review({ id: 1, submitted_at: '2026-12-05T10:00:00Z' });
  const red = review({
    id: 2,
    submitted_at: '2026-12-05T11:00:00Z',
    body: `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\n## Findings (Important: 1, Nit: 0)\n\n- scripts/x.mjs:10: 🔴 Important — rompe il contratto\n`,
  });
  assert.equal(decide({ reviews: [lgtm, red] }).skip, false);
  assert.equal(decide({ reviews: [red, lgtm] }).skip, false, "l'ordine nell'array non conta, conta submitted_at");
  // Un LGTM posteriore al 🔴 (🔴 chiuso dal fixer) torna approvante.
  const laterLgtm = review({ id: 3, submitted_at: '2026-12-05T12:00:00Z' });
  assert.equal(decide({ reviews: [lgtm, red, laterLgtm] }).skip, true);
});

test('una review di un utente non bot non e\' un\'approvazione', () => {
  const human = review({ user: { login: 'someone', type: 'User' } });
  assert.equal(decide({ reviews: [human] }).skip, false);
});

test('ruleset strict o illeggibile: non si salta', () => {
  assert.equal(decide({ branchRequiresUpToDate: true }).skip, false);
  assert.equal(decide({ branchRequiresUpToDate: null }).skip, false);
  assert.equal(decide({ branchRequiresUpToDate: undefined }).skip, false);
});

test('stuck-red resta invariato: il filtro non lo intercetta mai', () => {
  const decision = decide({ stuckRed: true });
  assert.equal(decision.skip, false);
  assert.match(decision.reason, /stuck-red/);
});

test('lettura del ruleset: solo un flag esplicitamente false su required_status_checks vale non-strict', () => {
  assert.equal(branchRulesRequireUpToDate(RULES_NOT_STRICT), false);
  assert.equal(branchRulesRequireUpToDate([
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } },
  ]), true);
  // Una regola strict fra piu' ruleset basta a richiedere il ramo aggiornato.
  assert.equal(branchRulesRequireUpToDate([
    ...RULES_NOT_STRICT,
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } },
  ]), true);
  // Non determinabile: nessuna regola, flag non booleano, payload non array.
  assert.equal(branchRulesRequireUpToDate([{ type: 'deletion' }]), null);
  assert.equal(branchRulesRequireUpToDate([]), null);
  assert.equal(branchRulesRequireUpToDate([{ type: 'required_status_checks', parameters: {} }]), null);
  assert.equal(branchRulesRequireUpToDate([
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: 'false' } },
  ]), null);
  assert.equal(branchRulesRequireUpToDate(null), null);
  assert.equal(branchRulesRequireUpToDate({ message: 'Not Found' }), null);
});

test('la discovery espone auto-merge attivo solo per un oggetto `auto_merge`', () => {
  const base = (number, autoMerge) => ({
    number,
    draft: false,
    head: { ref: `fix/${number}`, sha: HEAD },
    labels: [],
    ...(autoMerge === undefined ? {} : { auto_merge: autoMerge }),
  });
  const parsed = parsePaginatedPullRequests([[
    base(1, { enabled_by: { login: 'x' }, merge_method: 'squash' }),
    base(2, null),
    base(3, undefined),
    base(4, true),
    base(5, []),
  ]]);
  assert.deepEqual(parsed.map((pr) => pr.autoMergeEnabled), [true, false, false, false, false]);
});

test('con la PR approvata il gate collisione non forza il rebase; con vitest rosso si rebasa ancora', () => {
  // Il call-site passa `collisionBlocked: false` quando il filtro salta.
  assert.equal(rebaseActionForLgtmPr({
    lgtm: true, collisionBlocked: false, vitestConclusion: 'success', hasVitestCheck: true,
  }), 'skip');
  // Orfana (nessun check sulla HEAD): dispatch dei test, non merge di main.
  assert.equal(rebaseActionForLgtmPr({
    lgtm: true, collisionBlocked: false, vitestConclusion: '', hasVitestCheck: false,
  }), 'heal');
  // Test rossi sulla HEAD: il percorso di rebase (e lo stuck-red) restano.
  assert.equal(rebaseActionForLgtmPr({
    lgtm: true, collisionBlocked: false, vitestConclusion: 'failure', hasVitestCheck: true,
  }), 'rebase');
  // Senza il filtro, la collisione reale forzava il rebase.
  assert.equal(rebaseActionForLgtmPr({
    lgtm: true, collisionBlocked: true, vitestConclusion: 'success', hasVitestCheck: true,
  }), 'rebase');
});

test('wiring: il filtro precede il gate collisione, esclude lo stuck-red e legge le regole una volta', () => {
  const callSite = SOURCE.slice(SOURCE.indexOf('const approvedSkip = approvedAutoMergeSkipsMainMerge('));
  assert.ok(callSite.length > 0, 'call-site del filtro assente');
  assert.match(callSite, /stuckRed: Boolean\(stuckRedReason\)/);
  assert.match(callSite, /collisionBlocked: collisionRisk && !approvedSkip\.skip && collisionGateBlocks\(/);
  assert.match(callSite, /mergeable: mc,/);
  assert.equal(SOURCE.split('`repos/${REPO}/rules/branches/main`').length - 1, 1, 'una sola lettura delle regole');
  assert.match(SOURCE, /_mainRequiresUpToDate !== undefined/);
});
