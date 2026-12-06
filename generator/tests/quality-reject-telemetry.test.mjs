import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  providerKeyOf,
  SOURCE_AVAILABILITY_GATES,
  qualityRejectCountsAsStrike,
  qualityRejectGateOf,
  qualityRejectOtherKind,
  recordEditorialVote,
  recordHeadlineQualityReject,
  recordQualityReject,
} from '../scripts/lib/quality-reject-telemetry.mjs';
import { AI_MODELS } from '../scripts/lib/ai-models.mjs';

const CREATE_ARTICLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../scripts/create-article.mjs');
const source = fs.readFileSync(CREATE_ARTICLE, 'utf8');

test('il gate si ricava dai marcatori dell\'errore, mai dal testo', () => {
  assert.equal(qualityRejectGateOf(Object.assign(new Error('x'), { sourceUnusable: true })), 'source-unusable');
  assert.equal(qualityRejectGateOf(Object.assign(new Error('x'), { topicGateAbort: true })), 'topic-gate');
  assert.equal(qualityRejectGateOf(new Error('[key-facts-heading] a it: 5 fatti')), 'key-facts-heading');
  assert.equal(qualityRejectGateOf(new Error('[key-facts-specificity] body1 sotto la soglia di 3 fatti')), 'key-facts-specificity');
  assert.equal(qualityRejectGateOf(new Error('TRANSLATION_BODY_REJECT numeric')), 'translation');
  assert.equal(qualityRejectGateOf(new Error('qualcosa di diverso')), 'other');
  assert.equal(qualityRejectGateOf(null), 'unknown');
});

test('i contatori accumulano solo nomi e numeri', () => {
  const report = {};
  recordQualityReject(report, 'editorial_originality:source_restatement');
  recordQualityReject(report, 'editorial_originality:source_restatement');
  recordQualityReject(report, 'Testo libero con spazi e dati personali, mario.rossi@example.com');
  recordEditorialVote(report, 'groq/qwen3.8-27b', 'source_restatement');
  recordEditorialVote(report, 'groq/qwen3.8-27b', 'discarded:missing_assessment');
  recordEditorialVote(report, 'codex-cli', 'pass');
  assert.deepEqual(report.qualityRejectsByGate, { 'editorial_originality:source_restatement': 2, other: 1 });
  assert.deepEqual(report.editorialVotes, {
    'groq/qwen3.8-27b': { source_restatement: 1, 'discarded:missing_assessment': 1 },
    'codex-cli': { pass: 1 },
  });
  for (const value of Object.values(report.editorialVotes).flatMap((map) => Object.values(map))) {
    assert.equal(typeof value, 'number');
  }
});

test('il run report dichiara i due campi e create-article li alimenta', () => {
  assert.match(source, /qualityRejectsByGate: \{\},\n\s+editorialVotes: \{\},/);
  assert.match(source, /qualityRejectOtherKinds: \{\},\n\s+qualityRejectOverflowKinds: \[\],/);
  assert.match(source, /recordEditorialVote\(\s*RUN_REPORT,\s*servedBy \|\| model,/);
  assert.match(source, /recordQualityReject\(RUN_REPORT, `editorial_originality:\$\{assessment\.classification\}`\)/);
  assert.match(source, /recordHeadlineQualityReject\(RUN_REPORT, e\)/);
});

test('ogni identificatore reale di modello supera il filtro dei nomi (max 80 caratteri) e resta una chiave distinta', () => {
  const models = Object.values(AI_MODELS).filter((value) => typeof value === 'string');
  assert.ok(models.length > 0);
  const report = {};
  for (const model of models) recordEditorialVote(report, model, 'pass');
  assert.ok(!('unknown-provider' in report.editorialVotes), 'un identificatore reale e\' stato scartato dal filtro');
  for (const model of models) assert.equal(report.editorialVotes[model]?.pass >= 1, true, model);
  assert.equal(Object.keys(report.editorialVotes).length, new Set(models).size);
});

test('i due tipi di conteggio hanno prefissi distinti e uniti diversi (voto per revisore vs headline)', () => {
  // `editorial_originality:<classe>` = una per revisore che non ha passato (create-article, ciclo
  // originalityFailures); `headline:<gate>` = una per headline chiusa da un rigetto di qualita'.
  assert.match(source, /for \(const \{ assessment \} of originalityFailures\) \{\s+recordQualityReject\(RUN_REPORT, `editorial_originality:\$\{assessment\.classification\}`\)/);
  const headlineSites = source.match(/recordHeadlineQualityReject\(RUN_REPORT, e\)/g) || [];
  assert.equal(headlineSites.length, 4, 'un sito per ciascun ramo del ciclo headline, uno per il catch non-news e uno per il catch di primo livello (percorso manuale)');
  // Il catch di canton-nonnews registra il gate subito dopo aver riconosciuto il rigetto di qualita'.
  assert.match(source, /if \(!isDuplicate && !isQualityReject\) throw e; \/\/ Infrastructure error → propagate\n\s+if \(isQualityReject\) recordHeadlineQualityReject\(RUN_REPORT, e\);\n\s+const now = Date\.now\(\);/);
  const report = {};
  recordQualityReject(report, 'editorial_originality:source_restatement');
  recordQualityReject(report, `headline:${qualityRejectGateOf(new Error('originalita'))}`);
  const keys = Object.keys(report.qualityRejectsByGate);
  assert.deepEqual(keys.map((key) => key.split(':')[0]).sort(), ['editorial_originality', 'headline']);
  // I voti per modello stanno in un'altra mappa: sommare le due mappe contarebbe due volte lo stesso rigetto.
  assert.equal(report.editorialVotes, undefined);
});

test('una classe nuova assorbita da `other` e\' visibile per sigla, senza testo', () => {
  const report = {};
  recordHeadlineQualityReject(report, new Error('nuovo-gate: dettaglio con mario.rossi@example.com e cifre 123'));
  recordHeadlineQualityReject(report, new Error('nuovo-gate: altro dettaglio'));
  recordHeadlineQualityReject(report, new Error('Testo libero senza prefisso'));
  recordHeadlineQualityReject(report, new Error('[key-facts-heading] a it: 5 fatti'));
  assert.deepEqual(report.qualityRejectsByGate, { 'headline:other': 3, 'headline:key-facts-heading': 1 });
  assert.deepEqual(report.qualityRejectOtherKinds, { 'nuovo-gate': 2, 'no-prefix': 1 });
  assert.equal(qualityRejectOtherKind(new Error('Campo body1 troppo corto: x')), 'no-prefix');
  assert.equal(JSON.stringify(report).includes('mario'), false);
  // Il numero di sigle e' limitato: oltre, `__overflow__` (riservata, non collide con una sigla reale).
  const many = {};
  for (let index = 0; index < 30; index += 1) recordHeadlineQualityReject(many, new Error(`gate-${String.fromCharCode(97 + (index % 26))}${index}: x`));
  assert.ok(Object.keys(many.qualityRejectOtherKinds).length <= 21);
  assert.ok(many.qualityRejectOtherKinds.__overflow__ >= 1);
  assert.equal('overflow' in many.qualityRejectOtherKinds, false);
  // Un rigetto che si chiama davvero `overflow:` e' una sigla ordinaria, distinta dall'eccedenza.
  assert.equal(qualityRejectOtherKind(new Error('overflow: dettaglio')), 'overflow');
  // Nessun messaggio puo' produrre la chiave riservata come sigla.
  assert.equal(qualityRejectOtherKind(new Error('__overflow__: dettaglio')), 'no-prefix');
});

test('una risposta non parsabile e un provider senza risposta hanno esiti distinti nei voti', () => {
  assert.match(source, /recordEditorialVote\(RUN_REPORT, servedBy \|\| model, `discarded:malformed:\$\{/);
  assert.match(source, /if \(error\) recordEditorialVote\(RUN_REPORT, modelsToQuery\[i\], 'no-response'\);/);
  const malformedAt = source.indexOf('discarded:malformed:');
  const returnNullAt = source.indexOf('return null;', malformedAt);
  assert.ok(malformedAt > 0 && returnNullAt > malformedAt, 'il voto malformato va registrato prima del return null');
  const report = {};
  recordEditorialVote(report, 'codex-cli', 'discarded:malformed:no-json');
  recordEditorialVote(report, 'codex-cli', 'no-response');
  assert.deepEqual(report.editorialVotes, { 'codex-cli': { 'discarded:malformed:no-json': 1, 'no-response': 1 } });
});

test('un provider fuori dal filtro dei nomi non collassa in un\'unica chiave: hash a 64 bit, mai il testo', () => {
  assert.equal(providerKeyOf('codex-cli:gpt-5.5'), 'codex-cli:gpt-5.5');
  assert.equal(providerKeyOf(''), 'unknown-provider');
  assert.equal(providerKeyOf(undefined), 'unknown-provider');
  const long = `provider/${'x'.repeat(90)}`;
  const accented = 'modello-più-nuovo';
  const keys = [providerKeyOf(long), providerKeyOf(accented), providerKeyOf(`${long}y`)];
  for (const key of keys) assert.match(key, /^unknown-provider-[0-9a-f]{16}$/);
  assert.equal(new Set(keys).size, 3, 'due provider diversi non si accorpano');
  assert.equal(providerKeyOf(accented), providerKeyOf(accented), 'la chiave e\' stabile');
  const report = {};
  recordEditorialVote(report, accented, 'pass');
  recordEditorialVote(report, long, 'pass');
  assert.equal(Object.keys(report.editorialVotes).length, 2);
  assert.equal(JSON.stringify(report).includes('più'), false);
});

test('il voto scartato come duplicato e\' attribuito al provider che ha risposto, non a quello richiesto', () => {
  assert.match(source, /recordEditorialVote\(RUN_REPORT, earlier\.servedBy, 'discarded:already-voted'\);/);
  assert.doesNotMatch(source, /recordEditorialVote\(RUN_REPORT, modelsToQuery\[i\], 'discarded:already-voted'\)/);
});

test('le classificazioni vere (con `_`) restano nomi: gate editoriali e voti non finiscono in other/unknown', () => {
  // Le classificazioni vere: l'insieme ammesso letto da editorial-originality.mjs (la fonte che le emette)
  // e i due esiti di scarto che `validateEditorialAssessment` produce davvero.
  const originality = fs.readFileSync(path.join(path.dirname(CREATE_ARTICLE), 'lib/editorial-originality.mjs'), 'utf8');
  const allowed = [...originality.match(/const CLASSIFICATIONS = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(allowed.length >= 4 && allowed.includes('source_restatement'));
  const classifications = [...allowed, 'missing_assessment', 'invalid_assessment'];
  for (const classification of ['missing_assessment', 'invalid_assessment']) {
    assert.match(originality, new RegExp(`classification: '${classification}'`));
  }
  const report = {};
  for (const classification of classifications) {
    recordQualityReject(report, `editorial_originality:${classification}`);
    recordEditorialVote(report, 'codex-cli', classification);
    recordEditorialVote(report, 'codex-cli', `discarded:${classification}`);
  }
  assert.equal(Object.keys(report.qualityRejectsByGate).length, classifications.length);
  assert.equal(report.qualityRejectsByGate.other, undefined);
  assert.equal(report.qualityRejectsByGate['editorial_originality:source_restatement'], 1);
  const outcomes = report.editorialVotes['codex-cli'];
  assert.equal(outcomes.unknown, undefined);
  for (const classification of classifications) {
    assert.equal(outcomes[classification], 1, classification);
    assert.equal(outcomes[`discarded:${classification}`], 1, classification);
  }
  // Esiti fissi del ciclo dei voti.
  for (const outcome of ['pass', 'no-response', 'discarded:already-voted', 'discarded:malformed:no-json', 'discarded:malformed:invalid-json']) {
    recordEditorialVote(report, 'groq/qwen3.8-27b', outcome);
  }
  assert.equal(Object.keys(report.editorialVotes['groq/qwen3.8-27b']).length, 5);
  assert.equal(report.editorialVotes['groq/qwen3.8-27b'].unknown, undefined);
});

test('chiavi come `constructor` e `__proto__` sono nomi ordinari: nessun conteggio ereditato, nessun prototipo toccato', () => {
  const report = {};
  recordQualityReject(report, 'constructor');
  recordQualityReject(report, 'constructor');
  recordQualityReject(report, '__proto__');
  recordQualityReject(report, 'toString');
  recordEditorialVote(report, 'constructor', 'constructor');
  recordEditorialVote(report, '__proto__', '__proto__');
  recordEditorialVote(report, 'codex-cli', 'hasOwnProperty');
  assert.equal(Object.getOwnPropertyDescriptor(report.qualityRejectsByGate, 'constructor').value, 2);
  assert.equal(Object.getOwnPropertyDescriptor(report.qualityRejectsByGate, '__proto__').value, 1);
  assert.equal(Object.getOwnPropertyDescriptor(report.qualityRejectsByGate, 'toString').value, 1);
  assert.equal(Object.getPrototypeOf(report.qualityRejectsByGate), Object.prototype);
  assert.equal(Object.getOwnPropertyDescriptor(report.editorialVotes.constructor, 'constructor').value, 1);
  const protoVotes = Object.getOwnPropertyDescriptor(report.editorialVotes, '__proto__').value;
  assert.equal(Object.getOwnPropertyDescriptor(protoVotes, '__proto__').value, 1);
  assert.equal(Object.getOwnPropertyDescriptor(report.editorialVotes['codex-cli'], 'hasOwnProperty').value, 1);
  // Il prototipo globale e' intatto.
  assert.equal({}.constructor, Object);
  assert.equal(({}).polluted, undefined);
  // Per sigla di `other`: `constructor:` e `__proto__:` come prefissi.
  const other = {};
  recordHeadlineQualityReject(other, new Error('constructor: dettaglio'));
  recordHeadlineQualityReject(other, new Error('constructor: altro'));
  recordHeadlineQualityReject(other, new Error('toString: x'));
  assert.equal(Object.getOwnPropertyDescriptor(other.qualityRejectOtherKinds, 'constructor').value, 2);
  // `toString:` ha una maiuscola: non e' una sigla valida, quindi `no-prefix`.
  assert.deepEqual(Object.keys(other.qualityRejectOtherKinds).sort(), ['constructor', 'no-prefix']);
  // `__proto__:` non passa `OTHER_KIND_RX` (inizia con `_`): no-prefix, senza effetti.
  assert.equal(qualityRejectOtherKind(new Error('__proto__: x')), 'no-prefix');
  // Il JSON del report conserva le chiavi.
  assert.match(JSON.stringify(report.qualityRejectsByGate), /"constructor":2/);
});

test('un errore gia\' contato da un ciclo non si conta di nuovo nel catch di primo livello', () => {
  const report = {};
  const error = new Error('[key-facts-specificity] sezione senza etichetta');
  recordHeadlineQualityReject(report, error);
  recordHeadlineQualityReject(report, error);
  assert.equal(report.qualityRejectsByGate['headline:key-facts-specificity'], 1);
  // Un report diverso conta lo stesso errore una volta.
  const other = {};
  recordHeadlineQualityReject(other, error);
  assert.equal(other.qualityRejectsByGate['headline:key-facts-specificity'], 1);
});

test('il percorso manuale diretto registra il rifiuto di qualita\' nel catch di primo livello', () => {
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../scripts/create-article.mjs'), 'utf8');
  // Il percorso manuale chiama generateAndValidateArticle senza try/catch locale...
  const manual = source.indexOf('// ── Manual URL mode ──');
  assert.ok(manual > 0);
  assert.match(source.slice(manual, manual + 700), /await generateAndValidateArticle\(url, null\);\s*\}/);
  assert.ok(!/catch/.test(source.slice(manual, manual + 700)));
  // ...e il catch di primo livello registra solo gli errori di qualita'.
  const top = source.indexOf('}).catch(async (e) => {\n  const safeErrorMessage');
  assert.ok(top > manual);
  const branch = source.indexOf('if (isQualityRejectError(e)) {', top);
  assert.ok(branch > top);
  assert.match(source.slice(branch, branch + 700), /recordHeadlineQualityReject\(RUN_REPORT, e\);[\s\S]*finalizeRunReport\('deferred'/);
  assert.equal((source.slice(top).match(/recordHeadlineQualityReject\(/g) || []).length, 1);
});

test('oltre le 20 sigle `__overflow__` conserva i nomi dei prefissi aggregati, fino a 10', () => {
  const report = { qualityRejectOverflowKinds: [] };
  for (let index = 0; index < 20; index += 1) recordHeadlineQualityReject(report, new Error(`kind-${String.fromCharCode(97 + index)}: x`));
  assert.equal(report.qualityRejectOtherKinds.__overflow__, undefined);
  for (let index = 0; index < 15; index += 1) recordHeadlineQualityReject(report, new Error(`extra-${String.fromCharCode(97 + index)}: x`));
  // Lo stesso nome due volte conta due eventi ma compare una volta nell'elenco.
  recordHeadlineQualityReject(report, new Error('extra-a: di nuovo'));
  assert.equal(report.qualityRejectOtherKinds.__overflow__, 16);
  assert.equal(report.qualityRejectOverflowKinds.length, 10);
  assert.deepEqual(report.qualityRejectOverflowKinds.slice(0, 3), ['extra-a', 'extra-b', 'extra-c']);
  assert.equal(new Set(report.qualityRejectOverflowKinds).size, 10);
  // Un report senza il campo dichiarato lo crea, senza testo.
  const bare = {};
  for (let index = 0; index < 22; index += 1) recordHeadlineQualityReject(bare, new Error(`k${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(98 + (index % 20))}-zz: x`));
  assert.ok(Array.isArray(bare.qualityRejectOverflowKinds));
});

test('strike: i rifiuti per fonte indisponibile o illeggibile non contano, quelli di contenuto si', () => {
  const sourceUnusable = (message) => Object.assign(new Error(message), { qualityReject: true, sourceUnusable: true });
  for (const cause of [
    'source-unusable: pagina della fonte non scaricata',
    'source-unusable: struttura HTML non attendibile, nessun testo estratto',
    'source-unusable: identita\' della pagina non verificata (redirect o URL diverso)',
    'source-unusable: estrazione della fonte sotto 400 caratteri utili (12)',
  ]) {
    assert.equal(qualityRejectCountsAsStrike(sourceUnusable(cause)), false, cause);
    // Anche se il flag si perde, il prefisso identifica la classe.
    assert.equal(qualityRejectCountsAsStrike(Object.assign(new Error(cause), { qualityReject: true })), false, cause);
    assert.equal(qualityRejectGateOf(new Error(cause)), 'source-unusable');
  }
  assert.ok(SOURCE_AVAILABILITY_GATES.has('source-unusable'));
  for (const message of ['[key-facts-heading] a it: 5 fatti', '[key-facts-specificity] body1 sotto la soglia', 'Campo body1 troppo corto per it', 'fact-check: numero non verificato', 'originalita insufficiente', 'nuovo-gate: x']) {
    assert.equal(qualityRejectCountsAsStrike(Object.assign(new Error(message), { qualityReject: true })), true, message);
  }
  assert.equal(qualityRejectCountsAsStrike(Object.assign(new Error('x'), { imageQualityFailure: true, qualityReject: true })), false);
  assert.equal(qualityRejectCountsAsStrike(null), false);
});

test('tre `source-unusable` consecutivi non assegnano strike, tre rifiuti di contenuto si (stessa funzione dei due siti)', async () => {
  const { strikeEvergreenKeyword, EVERGREEN_STRIKE_LIMIT } = await import('../scripts/lib/article-topic-selector.mjs');
  const context = { section: 'canton-ti', pool: 'nonnews', poolEpoch: 'e1' };
  const run = (errors) => {
    let tracker = { strikes: [] };
    for (const error of errors) {
      if (qualityRejectCountsAsStrike(error)) tracker = strikeEvergreenKeyword(tracker, 'keyword inventata', { context, now: Date.now() });
    }
    return tracker.strikes?.find((entry) => entry.keyword === 'keyword inventata')?.count || 0;
  };
  const unusable = () => Object.assign(new Error('source-unusable: pagina della fonte non scaricata'), { qualityReject: true, sourceUnusable: true });
  const thin = () => Object.assign(new Error('Campo body1 troppo corto per it'), { qualityReject: true });
  assert.equal(run([unusable(), unusable(), unusable()]), 0);
  assert.equal(run([thin(), thin(), thin()]), 3);
  assert.ok(EVERGREEN_STRIKE_LIMIT >= 1);
});

test('i due siti che assegnano strike passano dal predicato comune, nessun controllo locale', () => {
  const sites = source.match(/_strikeEvergreenKeyword\(/g) || [];
  assert.equal(sites.length, 2);
  const predicateSites = source.match(/qualityRejectCountsAsStrike\(e\)/g) || [];
  assert.equal(predicateSites.length, sites.length, 'ogni sito di strike e\' guardato dal predicato');
  assert.doesNotMatch(source, /e\.imageQualityFailure !== true/);
  assert.match(source, /import \{ qualityRejectCountsAsStrike,/);
});
