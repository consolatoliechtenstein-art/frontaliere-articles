/**
 * F3.A.6 — richieste LLM dello stadio `selection`: un "no" del classifier
 * pre-spend non si rispende per 48 h sullo stesso URL.
 * Run with `node --test generator/tests/prespend-rejection-memo.test.mjs`.
 *
 * La prova usa il contatore M4 vero (llm-call-metrics): il classifier finto
 * registra una richiesta provider nello stadio `selection`, come fa quello di
 * create-article.mjs (non importabile in un test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getLlmProviderRequestsByStage,
  recordLlmProviderRequest,
  resetLlmProviderRequests,
  withLlmCallStage,
} from '../scripts/lib/llm-call-metrics.mjs';
import {
  PRESPEND_RELEVANCE_URL_MAX,
  TOPIC_GATE_URL_MAX,
  TOPIC_GATE_URL_TTL_MS,
  isTopicGateAbortedUrl,
  recordTopicGateAbortedUrl,
} from '../scripts/lib/article-topic-selector.mjs';
import {
  classifierIdentity,
  classifyWithRejectionMemo,
  contentFingerprint,
  isPoolProvenEmpty,
  isPrespendRejectedUrl,
  memoUrlKey,
  isDefinitiveRejection,
  recordPrespendRejectedUrls,
} from '../scripts/lib/prespend-rejection-memo.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-11-28T10:00:00Z');
const norm = (u) => u.replace(/\?.*$/, '');
const runAll = (items, fn) => Promise.all(items.map(fn));
const POOL = Array.from({ length: 10 }, (_, i) => ({ url: `https://esempio.ch/n/${i}?utm=x` }));

// Il classifier finto: gli URL pari sono "no" definitivi, il 3 e' un fail-open.
const classify = async (item) => withLlmCallStage('selection', async () => {
  recordLlmProviderRequest();
  const n = Number(item.url.match(/n\/(\d+)/)[1]);
  if (n === 3) return { relevant: true, reason: 'classifier-error', fromError: true };
  return n % 2 === 0 ? { relevant: false, reason: 'fuori tema', parsed: true } : { relevant: true, parsed: true };
});

async function run(tracker, extra = {}) {
  resetLlmProviderRequests();
  const out = await classifyWithRejectionMemo(POOL, {
    tracker, section: 'svizzera', normalizeUrl: norm, classify, runAll, now: NOW, ...extra,
  });
  return { ...out, selection: getLlmProviderRequestsByStage().selection };
}

test('secondo run sullo stesso pool: le richieste di selezione scendono dei soli "no" definitivi', async () => {
  const first = await run({});
  assert.equal(first.selection, 10, 'prima: ogni candidato costa una richiesta');
  assert.equal(first.memoHits, 0);
  assert.equal(first.newRejections.length, 5, 'i 5 pari sono verdetti definitivi');

  const tracker = recordPrespendRejectedUrls({}, first.newRejections, 'svizzera', NOW);
  const second = await run(tracker);
  assert.equal(second.selection, 5, 'dopo: i 5 "no" non si rispendono, i "si" e il fail-open si');
  assert.equal(second.memoHits, 5);
  assert.deepEqual(second.verdicts.map((v) => v.relevant), first.verdicts.map((v) => v.relevant),
    'stessi verdetti: il gate non cambia, cambia solo la spesa');
});

test('il memo scade a 48 h, e vale solo per la sezione che ha rifiutato', async () => {
  const tracker = recordPrespendRejectedUrls({}, POOL.map((p) => norm(p.url)), 'svizzera', NOW);
  assert.equal((await run(tracker)).selection, 0);
  assert.equal((await run(tracker, { now: NOW + TOPIC_GATE_URL_TTL_MS })).selection, 10);
  assert.equal((await run(tracker, { section: 'frontaliere' })).selection, 10);
});

test('canReuse=false (corpo CMS cantonale verificato) riclassifica', async () => {
  const tracker = recordPrespendRejectedUrls({}, POOL.map((p) => norm(p.url)), 'svizzera', NOW);
  assert.equal((await run(tracker, { canReuse: () => false })).selection, 10);
});

test('i fail-open e gli esiti del memo non vengono mai ricordati', () => {
  assert.equal(isDefinitiveRejection({ relevant: false, fromError: true }), false);
  assert.equal(isDefinitiveRejection({ relevant: true }), false);
  assert.equal(isDefinitiveRejection({ relevant: false, memo: true }), false);
  assert.equal(isDefinitiveRejection({ relevant: false, parsed: true }), true);
  // F3.A.6 r3: il "no" incerto (confidenza <= 0,5 non confermata) non e' definitivo.
  assert.equal(isDefinitiveRejection({ relevant: false, parsed: true, confidence: 0.2, uncertain: true }), false);
});

test('il memo non interferisce col memo del topic-gate (chiavi disgiunte) e il cablaggio e\' presente', () => {
  const t = recordPrespendRejectedUrls({}, ['https://esempio.ch/n/0'], 'svizzera', NOW);
  const keys = Object.keys(t.topicGateUrls);
  assert.deepEqual(keys, ['svizzera::prespend-relevance:https://esempio.ch/n/0']);
  const src = readFileSync(path.join(HERE, '../scripts/create-article.mjs'), 'utf8');
  assert.match(src, /_classifyWithRejectionMemo\(/);
  assert.match(src, /newRejections\.length > 0 && !DRY_RUN_SCAN/, 'il dry-run-scan non scrive stato');
});

test('un "no" incerto non viene memorizzato: il run dopo riclassifica', async () => {
  const uncertain = async (item) => withLlmCallStage('selection', async () => {
    recordLlmProviderRequest();
    return { relevant: false, parsed: true, confidence: 0.2, uncertain: true };
  });
  const first = await run({}, { classify: uncertain });
  assert.deepEqual(first.newRejections, []);
  const tracker = recordPrespendRejectedUrls({}, first.newRejections, 'svizzera', NOW);
  assert.equal((await run(tracker)).selection, 10);
});

test('la chiave include un hash di titolo+sommario: una notizia aggiornata sullo stesso URL si rivaluta', async () => {
  const items = POOL.map((p, i) => ({ ...p, title: `Titolo ${i}`, summary: 'Sommario' }));
  const fp = (item) => contentFingerprint(item.title, item.summary);
  const runItems = async (list, tracker) => {
    resetLlmProviderRequests();
    const out = await classifyWithRejectionMemo(list, {
      tracker, section: 'svizzera', normalizeUrl: norm, classify, runAll, fingerprint: fp, now: NOW,
    });
    return { ...out, selection: getLlmProviderRequestsByStage().selection };
  };
  const first = await runItems(items, {});
  assert.equal(first.newRejections.length, 5);
  assert.ok(first.newRejections.every((k) => /#[0-9a-f]{8}$/.test(k)), 'la chiave porta l\'hash');
  const tracker = recordPrespendRejectedUrls({}, first.newRejections, 'svizzera', NOW);
  assert.equal((await runItems(items, tracker)).selection, 5, 'stesso contenuto: hit');
  // Maiuscole e spazi non cambiano l'hash.
  assert.equal(contentFingerprint('Titolo  X', 'S'), contentFingerprint('titolo x', ' s '));
  const updated = items.map((it) => ({ ...it, title: `${it.title} - aggiornato` }));
  const after = await runItems(updated, tracker);
  assert.equal(after.selection, 10, 'titolo diverso: nessun hit');
  assert.equal(after.memoHits, 0);
  assert.equal(memoUrlKey('https://a.ch/x', ''), 'https://a.ch/x');
  assert.equal(memoUrlKey('https://a.ch/x', 'abcd1234', 'v1v1v1v1'), 'v1v1v1v1:https://a.ch/x#abcd1234');
  assert.equal(isPrespendRejectedUrl(tracker, 'https://esempio.ch/n/0', 'svizzera', NOW), false, 'senza hash la chiave non c\'e\'');
});

test('le voci del memo pre-spend hanno un tetto proprio: un abort recente del topic-gate sopravvive a 300+ "no"', () => {
  let tracker = recordTopicGateAbortedUrl({}, 'https://esempio.ch/abort', 'svizzera', NOW - 3_600_000);
  const keys = Array.from({ length: TOPIC_GATE_URL_MAX + 100 }, (_, i) => `https://esempio.ch/no/${i}`);
  tracker = recordPrespendRejectedUrls(tracker, keys, 'svizzera', NOW);
  assert.equal(isTopicGateAbortedUrl(tracker, 'https://esempio.ch/abort', 'svizzera', NOW), true, 'l\'abort di 1 h fa resta');
  assert.equal(isPrespendRejectedUrl(tracker, keys.at(-1), 'svizzera', NOW), true);
  assert.equal(isPrespendRejectedUrl(tracker, keys[0], 'svizzera', NOW), true, 'sotto il tetto proprio nessuna voce e\' persa');
  // Oltre il tetto proprio si pota il piu' vecchio del solo memo.
  const many = Array.from({ length: PRESPEND_RELEVANCE_URL_MAX + 5 }, (_, i) => `https://esempio.ch/m/${i}`);
  const full = recordPrespendRejectedUrls(tracker, many, 'svizzera', NOW);
  assert.equal(isTopicGateAbortedUrl(full, 'https://esempio.ch/abort', 'svizzera', NOW), true);
  assert.equal(Object.keys(full.topicGateUrls).filter((k) => k.includes('::prespend-relevance:')).length, PRESPEND_RELEVANCE_URL_MAX);
  assert.equal(isPrespendRejectedUrl(full, many[0], 'svizzera', NOW), false, 'la voce piu\' vecchia del memo e\' potata');
  assert.equal(isPrespendRejectedUrl(full, many.at(-1), 'svizzera', NOW), true);
  // E il tetto degli abort non e' toccato dal memo: oltre 300 abort il piu' vecchio cade.
  let aborts = {};
  for (let i = 0; i < TOPIC_GATE_URL_MAX + 3; i += 1) aborts = recordTopicGateAbortedUrl(aborts, `https://esempio.ch/a/${i}`, 'svizzera', NOW);
  assert.equal(isTopicGateAbortedUrl(aborts, 'https://esempio.ch/a/0', 'svizzera', NOW), false);
  assert.equal(isTopicGateAbortedUrl(aborts, 'https://esempio.ch/a/3', 'svizzera', NOW), true);
});

test('poolKnownEmpty: solo con la prova di pool vuoto, mai dopo un tentativo di generazione fallito', () => {
  // Pool vuoto prima della generazione, o tutto scartato dal gate senza backstop.
  assert.equal(isPoolProvenEmpty({ candidateAttempted: false, remainingHeadlines: [] }), true);
  assert.equal(isPoolProvenEmpty({ candidateAttempted: false, remainingHeadlines: null }), true);
  // Headline presente e tentativo fallito (duplicato o qualita'): il pool non e' vuoto.
  assert.equal(isPoolProvenEmpty({ candidateAttempted: true, remainingHeadlines: [{ url: 'u' }] }), false);
  // Anche se l'ultimo tentativo ha consumato l'unica headline, la generazione e' partita.
  assert.equal(isPoolProvenEmpty({ candidateAttempted: true, remainingHeadlines: [] }), false);
  // Nessun tentativo ma candidati rimasti (stop per budget): non e' una prova.
  assert.equal(isPoolProvenEmpty({ candidateAttempted: false, remainingHeadlines: [{ url: 'u' }] }), false);
  const src = readFileSync(path.join(HERE, '../scripts/create-article.mjs'), 'utf8');
  assert.match(src, /if \(_isPoolProvenEmpty\(\{ candidateAttempted: RUN_REPORT\.candidateAttempted, remainingHeadlines: headlines \}\)\) \{\s*RUN_REPORT\.poolKnownEmpty = true;/);
});

test('la chiave del memo include l\'identita\' del classifier: un cambio di modello o di prompt invalida i "no"', async () => {
  const idA = classifierIdentity({ model: 'm1', promptTemplate: 'istruzioni v1', extra: 'llm' });
  const idModel = classifierIdentity({ model: 'm2', promptTemplate: 'istruzioni v1', extra: 'llm' });
  const idPrompt = classifierIdentity({ model: 'm1', promptTemplate: 'istruzioni v2', extra: 'llm' });
  assert.notEqual(idA, idModel);
  assert.notEqual(idA, idPrompt);
  assert.equal(idA, classifierIdentity({ model: 'm1', promptTemplate: 'istruzioni v1', extra: 'llm' }), 'stabile a parita\' di classifier');
  const items = POOL.map((p, i) => ({ ...p, title: `T${i}`, summary: 'S' }));
  const runWith = async (identity, tracker) => {
    resetLlmProviderRequests();
    const out = await classifyWithRejectionMemo(items, {
      tracker, section: 'svizzera', normalizeUrl: norm, classify, runAll, now: NOW,
      fingerprint: (item) => contentFingerprint(item.title, item.summary),
      classifierVersion: identity,
    });
    return { ...out, selection: getLlmProviderRequestsByStage().selection };
  };
  const rejectedA = (await runWith(idA, {})).newRejections;
  assert.ok(rejectedA.every((k) => k.startsWith(`${idA}:https://esempio.ch/n/`) && /#[0-9a-f]{8}$/.test(k)), 'chiave <classifierVersion>:<url>#<hash>');
  const tracker = recordPrespendRejectedUrls({}, rejectedA, 'svizzera', NOW);
  assert.ok(Object.keys(tracker.topicGateUrls).every((k) => k.includes(`::prespend-relevance:${idA}:https://`)), 'chiave completa nel tracker');
  assert.equal((await runWith(idA, tracker)).selection, 5, 'stesso classifier: i "no" restano memo');
  assert.equal((await runWith(idModel, tracker)).selection, 10, 'modello cambiato: nessun hit');
  assert.equal((await runWith(idPrompt, tracker)).selection, 10, 'prompt cambiato: nessun hit');
  const src = readFileSync(path.join(HERE, '../scripts/create-article.mjs'), 'utf8');
  assert.match(src, /classifierVersion: classifierIdentity,/);
  assert.match(src, /promptTemplate: buildPrespendClassifierPrompt\(/);
  assert.match(src, /model: api \? DECISIONS_API_MODEL : \(process\.env\.PRESPEND_GATE_MODEL \|\| AI_MODELS\.CODEX_CLI_PRIMARY\),\n\s*promptTemplate/);
});

test('il "no" si registra con l\'identita\' del percorso che l\'ha prodotto: il rifiuto del fallback non vale con l\'API configurata', async () => {
  const idApi = classifierIdentity({ model: 'm', promptTemplate: 'p', extra: 'decisions-api' });
  const idLlm = classifierIdentity({ model: 'm', promptTemplate: 'p', extra: 'llm' });
  const items = [{ url: 'https://esempio.ch/n/0', title: 'T', summary: 'S' }];
  const fingerprint = (item) => contentFingerprint(item.title, item.summary);
  const versionForVerdict = (v) => (v?.provider === 'openai-decisions' ? idApi : idLlm);
  let calls = 0;
  const session = async ({ read, tracker, verdict }) => {
    calls = 0;
    const out = await classifyWithRejectionMemo(items, {
      tracker, section: 'svizzera', normalizeUrl: norm, runAll, now: NOW, fingerprint,
      classifierVersion: read, versionForVerdict,
      classify: async () => { calls += 1; return verdict; },
    });
    return { ...out, tracker: recordPrespendRejectedUrls(tracker, out.newRejections, 'svizzera', NOW) };
  };
  const no = (via) => ({ relevant: false, reason: 'fuori tema', parsed: true, ...(via === 'decisions-api' ? { provider: 'openai-decisions' } : {}) });
  // API configurata ma giu': rifiuta il fallback LLM, registrato come llm.
  const a = await session({ read: idApi, tracker: {}, verdict: no('llm') });
  assert.deepEqual(a.newRejections, [memoUrlKey(norm(items[0].url), fingerprint(items[0]), idLlm)]);
  // API di nuovo su: il rifiuto del fallback non e' un hit, la notizia e' riclassificata e accettata.
  const b = await session({ read: idApi, tracker: a.tracker, verdict: { relevant: true, parsed: true, provider: 'openai-decisions' } });
  assert.equal(b.memoHits, 0);
  assert.equal(calls, 1);
  // API che rifiuta: registrato con l'identita' dell'API e riusato.
  const c = await session({ read: idApi, tracker: {}, verdict: no('decisions-api') });
  assert.deepEqual(c.newRejections, [memoUrlKey(norm(items[0].url), fingerprint(items[0]), idApi)]);
  const d = await session({ read: idApi, tracker: c.tracker, verdict: { relevant: true, parsed: true } });
  assert.equal(d.memoHits, 1);
  assert.equal(calls, 0);
  // Senza API configurata: fallback registrato e riusato.
  const e = await session({ read: idLlm, tracker: {}, verdict: no('llm') });
  const f = await session({ read: idLlm, tracker: e.tracker, verdict: { relevant: true, parsed: true } });
  assert.equal(f.memoHits, 1);
  assert.equal(calls, 0);
  const src = readFileSync(path.join(HERE, '../scripts/create-article.mjs'), 'utf8');
  assert.match(src, /versionForVerdict: \(verdict\) => prespendClassifierIdentity\(verdict\?\.provider === 'openai-decisions' \? 'decisions-api' : 'llm'\),/);
});

test('trim per scadenza: oltre il tetto cade la voce piu\' vecchia, non la piu\' recente, anche con ordine di file diverso', () => {
  const url = (i) => `https://esempio.ch/o/${i}`;
  const key = (i) => `svizzera::prespend-relevance:${url(i)}`;
  // Ordine di inserimento NON cronologico: la voce piu' recente e' la prima del file.
  const topicGateUrls = Object.fromEntries([
    [key(0), { section: 'svizzera', ts: NOW }],
    ...Array.from({ length: PRESPEND_RELEVANCE_URL_MAX }, (_, i) => [
      key(i + 1), { section: 'svizzera', ts: NOW - 1000 - i },
    ]),
  ]);
  const base = { keywords: [], strikes: {}, topicGateUrls };
  assert.equal(Object.keys(base.topicGateUrls)[0], key(0));
  const next = recordPrespendRejectedUrls(base, ['https://esempio.ch/o/new'], 'svizzera', NOW);
  const left = Object.keys(next.topicGateUrls);
  assert.equal(left.length, PRESPEND_RELEVANCE_URL_MAX);
  assert.ok(left.includes(key(0)), 'la voce piu\' recente sopravvive');
  assert.ok(!left.includes(key(PRESPEND_RELEVANCE_URL_MAX)), 'la piu\' vecchia (prima a scadere) cade');
});

test('un URL con molte revisioni di titolo occupa una sola voce: la nuova sostituisce le vecchie', () => {
  const url = 'https://esempio.ch/rev';
  let tracker = {};
  for (let r = 0; r < 50; r += 1) {
    tracker = recordPrespendRejectedUrls(tracker, [memoUrlKey(url, contentFingerprint(`Titolo rev ${r}`, ''))], 'svizzera', NOW + r);
  }
  const keys = Object.keys(tracker.topicGateUrls);
  assert.equal(keys.length, 1);
  assert.ok(keys[0].endsWith(`#${contentFingerprint('Titolo rev 49', '')}`));
  // Un altro URL e un'altra sezione non sono toccati.
  tracker = recordPrespendRejectedUrls(tracker, [memoUrlKey('https://esempio.ch/altro', 'aaaaaaaa')], 'svizzera', NOW + 50);
  tracker = recordPrespendRejectedUrls(tracker, [memoUrlKey(url, 'bbbbbbbb')], 'frontaliere', NOW + 51);
  assert.equal(Object.keys(tracker.topicGateUrls).length, 3);
});

// Identita' vera di create-article.mjs (non importabile): la funzione e le sue
// costanti sono estratte dal sorgente e rivalutate con modello/istruzioni diversi.
function loadPrespendIdentity({ apiModel = 'api-m1', apiInstructions, env = {} } = {}) {
  const src = readFileSync(path.join(HERE, '../scripts/create-article.mjs'), 'utf8');
  const instructions = src.match(/^const PRESPEND_DECISIONS_API_INSTRUCTIONS = .*;$/m)[0]
    .replace(/= .*;$/, `= ${JSON.stringify(apiInstructions ?? 'istruzioni api v1')};`);
  const fn = src.match(/^function prespendClassifierIdentity\([\s\S]*?^}/m)[0];
  return new Function('deps', `
    const { process, AI_MODELS, DECISIONS_API_MODEL, _classifierIdentity } = deps;
    const buildPrespendClassifierPrompt = () => 'prompt';
    ${instructions}
    ${fn}
    return prespendClassifierIdentity;
  `)({ process: { env }, AI_MODELS: { CODEX_CLI_PRIMARY: 'codex' }, DECISIONS_API_MODEL: apiModel, _classifierIdentity: classifierIdentity });
}

test('un cambio di modello o di istruzioni della Decisions API rende non riutilizzabile un rifiuto memorizzato', async () => {
  const base = loadPrespendIdentity()('decisions-api');
  const tracker = recordPrespendRejectedUrls({}, POOL.map((p) => memoUrlKey(norm(p.url), '', base)), 'svizzera', NOW);
  const withId = (id) => run(tracker, { classifierVersion: id });
  assert.equal((await withId(base)).selection, 0, 'stessa identita\': tutti memo hit');
  assert.equal((await withId(loadPrespendIdentity({ apiModel: 'api-m2' })('decisions-api'))).selection, 10, 'modello API cambiato');
  assert.equal((await withId(loadPrespendIdentity({ apiInstructions: 'istruzioni api v2' })('decisions-api'))).selection, 10, 'istruzioni API cambiate');
  // PRESPEND_GATE_MODEL non muove l'identita' della via API, ma muove quella LLM.
  assert.equal(loadPrespendIdentity({ env: { PRESPEND_GATE_MODEL: 'altro' } })('decisions-api'), base);
  assert.notEqual(loadPrespendIdentity({ env: { PRESPEND_GATE_MODEL: 'altro' } })('llm'), loadPrespendIdentity()('llm'));
  // Il modello/le istruzioni della via API non muovono l'identita' della via LLM.
  assert.equal(loadPrespendIdentity({ apiModel: 'api-m2', apiInstructions: 'x' })('llm'), loadPrespendIdentity()('llm'));
});

test('canReuse=false esclude anche la scrittura: un item CMS non cancella il memo RSS dello stesso URL', async () => {
  const url = 'https://esempio.ch/n/0';
  const fp = (item) => contentFingerprint(item.title, item.summary);
  const rss = { url, title: 'Titolo RSS', summary: '' };
  const cms = { url, title: 'Titolo CMS diverso', summary: '', cms: true };
  const no = async () => ({ relevant: false, reason: 'fuori tema', parsed: true });
  const base = { section: 'svizzera', normalizeUrl: norm, classify: no, runAll, now: NOW, fingerprint: fp, classifierVersion: 'v1' };
  const first = await classifyWithRejectionMemo([rss], base);
  const tracker = recordPrespendRejectedUrls({}, first.newRejections, 'svizzera', NOW);
  const second = await classifyWithRejectionMemo([cms], { ...base, tracker, canReuse: (i) => !i.cms });
  assert.equal(second.memoHits, 0);
  assert.deepEqual(second.newRejections, [], 'nessuna scrittura per l\'item non riutilizzabile');
  const after = recordPrespendRejectedUrls(tracker, second.newRejections, 'svizzera', NOW);
  assert.equal((await classifyWithRejectionMemo([rss], { ...base, tracker: after })).memoHits, 1, 'il memo RSS e\' intatto');
});
