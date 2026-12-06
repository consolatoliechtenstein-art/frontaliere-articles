import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  providerKeyOf,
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
  assert.match(source, /qualityRejectOtherKinds: \{\},/);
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
  assert.equal(headlineSites.length, 3, 'un sito per ciascun ramo del ciclo headline e uno per il catch non-news');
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

test('un provider fuori dal filtro dei nomi non collassa in un\'unica chiave: hash corto, mai il testo', () => {
  assert.equal(providerKeyOf('codex-cli:gpt-5.5'), 'codex-cli:gpt-5.5');
  assert.equal(providerKeyOf(''), 'unknown-provider');
  assert.equal(providerKeyOf(undefined), 'unknown-provider');
  const long = `provider/${'x'.repeat(90)}`;
  const accented = 'modello-più-nuovo';
  const keys = [providerKeyOf(long), providerKeyOf(accented), providerKeyOf(`${long}y`)];
  for (const key of keys) assert.match(key, /^unknown-provider-[0-9a-f]{8}$/);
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
