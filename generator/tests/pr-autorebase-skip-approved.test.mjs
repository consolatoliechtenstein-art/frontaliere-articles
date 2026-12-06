import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  approvedAutoMergeSkipsMainMerge,
  branchRulesRequireUpToDate,
  importantOpenOnHead,
  openImportantFixerRouting,
  openImportantMarker,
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

// ── 🔴 Important aperto sulla HEAD: niente merge di main, la PR va al fixer ──

const IMPORTANT_BODY = `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\n## Findings (Important: 1, Nit: 0)\n\n- scripts/x.mjs:10: 🔴 Important — [regression] rompe il contratto\n`;

function redReview(overrides = {}) {
  return review({ id: 10, submitted_at: '2026-12-06T10:12:00Z', body: IMPORTANT_BODY, ...overrides });
}

function open(overrides = {}) {
  return importantOpenOnHead({ reviews: [redReview()], head: HEAD, reviewRevision: REVISION, ...overrides });
}

test('🔴 Important nell\'ultima review sulla HEAD: la PR e\' aperta, niente merge di main', () => {
  assert.equal(open(), true);
  // Anche con un `## LGTM` in coda: come nel gate, un Important reale resta bloccante.
  assert.equal(open({ reviews: [redReview({ body: `${IMPORTANT_BODY}\n## LGTM\n` })] }), true);
});

test('senza Important aperto il comportamento resta identico: LGTM, nit, prosa e review mancanti non scattano', () => {
  // `## LGTM` pulito sulla HEAD.
  assert.equal(open({ reviews: [review()] }), false);
  // Review bloccante ma senza Important (solo nit): non e' un caso di questo ramo.
  const nit = review({ body: `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\n## Findings (Important: 0, Nit: 1)\n\n- 🟡 Nit: nome poco chiaro\n` });
  assert.equal(open({ reviews: [nit] }), false);
  // 🔴 Important citato in prosa di negazione, senza il marker del finding.
  const prose = review({ body: `<!-- REVIEW_INPUT_REVISION: ${REVISION} -->\nZero 🔴 Important findings in questo giro.\n` });
  assert.equal(open({ reviews: [prose] }), false);
  // Nessuna review, API illeggibile, revisione body illeggibile.
  assert.equal(open({ reviews: [] }), false);
  assert.equal(open({ reviews: null }), false);
  assert.equal(open({ reviewRevision: '' }), false);
  // Review dell'Important sulla revisione di un altro body.
  assert.equal(open({ reviewRevision: `body:${'d4'.repeat(32)}` }), false);
  // Review ritirata o non inviata: non e' un verdetto.
  assert.equal(open({ reviews: [redReview({ state: 'DISMISSED' })] }), false);
  assert.equal(open({ reviews: [redReview({ state: 'PENDING' })] }), false);
  // Review di un utente non gestito.
  assert.equal(open({ reviews: [redReview({ user: { login: 'someone', type: 'User' } })] }), false);
});

test('Important gia\' corretto: fix pushato (HEAD nuova) o LGTM successivo sulla stessa HEAD restano sul percorso di prima', () => {
  // Il fixer ha pushato: la HEAD e' cambiata e l\'Important e\' su un commit vecchio.
  assert.equal(open({ reviews: [redReview({ commit_id: OLD_HEAD })] }), false);
  // Review nuova sulla HEAD nuova con LGTM, Important vecchio sul commit precedente.
  const fixedLgtm = review({ id: 11, submitted_at: '2026-12-06T10:40:00Z' });
  assert.equal(open({ reviews: [redReview({ commit_id: OLD_HEAD }), fixedLgtm] }), false);
  // Un LGTM piu' recente sulla stessa HEAD (Important chiuso proceduralmente) vince sull\'Important.
  const laterLgtm = review({ id: 12, submitted_at: '2026-12-06T11:00:00Z' });
  assert.equal(open({ reviews: [redReview(), laterLgtm] }), false);
  assert.equal(open({ reviews: [laterLgtm, redReview()] }), false, 'conta submitted_at, non l\'ordine');
  // Se invece il giro dopo il fix riporta un Important sulla HEAD nuova, si riapre.
  const againRed = redReview({ id: 13, submitted_at: '2026-12-06T10:50:00Z' });
  assert.equal(open({ reviews: [redReview({ commit_id: OLD_HEAD }), againRed] }), true);
});

test('instradamento al fixer: al piu\' un dispatch per HEAD, fail-closed su letture illeggibili', () => {
  const route = (overrides = {}) => openImportantFixerRouting({ head: HEAD, fixerRuns: [], labels: [], ...overrides });
  assert.equal(route().dispatch, true);
  // Run su un\'altra HEAD (giro precedente del fixer): la HEAD attuale va comunque instradata.
  assert.equal(route({ fixerRuns: [{ head_sha: OLD_HEAD, status: 'completed' }] }).dispatch, true);
  // Qualunque run sulla HEAD, in volo o conclusa, vieta il secondo dispatch (niente loop, niente doppio fixer).
  for (const status of ['queued', 'in_progress', 'completed', 'waiting']) {
    assert.equal(route({ fixerRuns: [{ head_sha: HEAD.toUpperCase(), status }] }).dispatch, false, status);
  }
  assert.equal(route({ fixerRuns: [{ headSha: HEAD, status: 'completed' }] }).dispatch, false);
  // Marker gia' scritto sul thread, needs-human (cap/escalation), lettura run fallita.
  assert.equal(route({ alreadyRouted: true }).dispatch, false);
  assert.equal(route({ labels: ['stale-review', 'needs-human'] }).dispatch, false);
  assert.equal(route({ labels: [{ name: 'needs-human' }] }).dispatch, false);
  assert.equal(route({ fixerRuns: null }).dispatch, false);
  assert.equal(route({ head: '' }).dispatch, false);
  assert.equal(openImportantMarker(HEAD), `<!-- AUTOREBASE_OPEN_IMPORTANT head=${HEAD.slice(0, 12)} -->`);
});

test('wiring: il ramo 🔴 aperto precede ogni merge di main (anche la risoluzione del conflitto) anche per lo stuck-red', () => {
  const guard = SOURCE.indexOf('importantOpenOnHead({ reviews: prReviews, head, reviewRevision })');
  const conflict = SOURCE.indexOf("if (mc === 'CONFLICTING') {");
  const approved = SOURCE.indexOf('const approvedSkip = approvedAutoMergeSkipsMainMerge(');
  const merges = [...SOURCE.matchAll(/'merge', '--no-edit', 'origin\/main'/g)].map((m) => m.index);
  assert.equal(merges.length, 2, 'i due merge di main: conflitto additivo e percorso MERGEABLE');
  assert.ok(guard > 0 && conflict > guard, 'prima della gestione del conflitto');
  assert.ok(approved > guard, 'prima del filtro delle PR approvate');
  for (const at of merges) assert.ok(at > guard, 'prima di ogni merge di main');
  // Nessuna esenzione: nemmeno lo stuck-red, il cui percorso termina in un merge di main.
  assert.match(SOURCE.slice(guard - 10, guard), /if \($/);
  assert.doesNotMatch(SOURCE.slice(guard - 80, guard + 80), /stuckRedReason/);
  const branch = SOURCE.slice(guard, SOURCE.indexOf('// CONFLITTO con main: va gestito PRIMA dello skip wave-11'));
  // HEAD e body riletti subito prima del dispatch.
  assert.match(branch, /if \(!reviewInputContextStillCurrent\(num, head, reviewRevision\)\) \{[\s\S]*?return;\s+\}\s+routeOpenImportantToFixer\(num, branch, head, labels\);\s+return;/);
  // Nessuna scrittura sul branch dentro il ramo: ne' merge, ne' push.
  assert.doesNotMatch(branch, /pushBranch|'merge'|git\(/);
  // Un solo dispatch del fixer, con il numero della PR come input `pr` del workflow.
  assert.equal(SOURCE.split("'pr-redflag-fixer.yml', '--ref', branch, '-f', `pr=${num}`").length - 1, 1);
  assert.match(SOURCE, /actions\/workflows\/pr-redflag-fixer\.yml\/runs\?branch=/);
});
