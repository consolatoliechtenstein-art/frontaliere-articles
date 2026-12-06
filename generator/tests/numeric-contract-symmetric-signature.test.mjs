/**
 * numeric-contract-symmetric-signature.test.mjs — quinta review della PR #95.
 *
 * Ogni review trovava un caso nuovo in cui un tipo cambia e il valore resta:
 * correggerli uno a uno non converge. La regola e' ora SIMMETRICA: per ogni
 * numero accoppiato fra fonte e traduzione la FIRMA (valore, unita' di tempo,
 * orario, decennio, percentuale, ordinale, valuta o coppia di valute) deve
 * coincidere in entrambe le direzioni; un tipo AGGIUNTO dalla traduzione vale
 * quanto un tipo perso, e una lettura che resta ambigua si rigetta.
 *
 * 1. SEPARATORE PER LINGUA. it/de/fr: `,` decimale, `.`/`'` migliaia; en: `.`
 *    decimale, `,` migliaia. `it 1,234` vale 1,234 e `en 1,234` vale 1234: un
 *    fattore 1000 non passa piu' (TRANSLATION_NUMBER_SEPARATOR nel log).
 * 2. TIPO AGGIUNTO. `17` → `17 hours`, `at 17`, `17 days` sono rigettati.
 * 3. COPPIA DI VALUTE. `USD 0,8328 CHF` → `GBP 0.8328 JPY` e `USD/CHF 0,83` →
 *    `EUR/CHF 0.83` sono rigettati; la coppia vale nello stesso ordine.
 *
 * COME GIRA. Stessa tecnica di numeric-contract-occurrence-proof.test.mjs.
 * Gli esempi sono inventati.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { translatedStringOrNull, isSourcePassthrough } from '../scripts/lib/article-free-mt.mjs';
import { detectTruncation } from '../scripts/lib/article-factuality-gates.mjs';
import {
  balanceMarkdownMarkers,
  hasSameLineSkeleton,
  lineStructuralSignature,
  opaqueSpanSignature,
} from '../scripts/lib/free-translate.mjs';
import { tableHeaderColumnPipeAmbiguity } from '../scripts/lib/html-tag-scanner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.resolve(HERE, '../scripts/create-article.mjs'), 'utf-8');
globalThis.__frontaliereTableHeaderColumnPipeAmbiguity = tableHeaderColumnPipeAmbiguity;

function extractFunctionSource(startMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `${startMarker} non trovata in create-article.mjs`);
  const end = src.indexOf('\n}\n', start);
  assert.notEqual(end, -1, `fine di ${startMarker} non trovata in create-article.mjs`);
  return src.slice(start, end + 2);
}

const COUNT_WORDS_SRC = extractFunctionSource("function countWords(text = '') {");
const SPLIT_TRANSLATION_CHUNKS_SRC = extractFunctionSource(
  'function splitIntoTranslationChunks(bodyText, chunkTarget, keepDefaultProtectedCap = false) {',
);
const realChunker = new Function(
  'lineStructuralSignature',
  `${COUNT_WORDS_SRC}\n${SPLIT_TRANSLATION_CHUNKS_SRC}\nreturn splitIntoTranslationChunks;`,
)(lineStructuralSignature);

const TABLE_HEADER_MARKER_HELPERS_SRC = (() => {
  const start = src.indexOf('const TABLE_HEADER_COLUMN_MARKER_NONCE_KEY =');
  assert.notEqual(start, -1, 'helper dei marker per le colonne non trovato');
  const end = src.indexOf('\n// Thin in-script wrapper: bind the lib field-translator', start);
  assert.notEqual(end, -1, 'fine degli helper dei marker per le colonne non trovata');
  return `const tableHeaderColumnPipeAmbiguity = globalThis.__frontaliereTableHeaderColumnPipeAmbiguity;\n${src.slice(start, end)}`;
})();
const TRANSLATE_IN_CHUNKS_SRC = (() => {
  const start = src.indexOf('  async function translateInChunks(\n    bodyText,\n    fieldKey,\n    makeChunkPrompt,\n    labelPrefix,\n    targetLang,\n    { pretranslatedResult = null, forceLegacy =');
  assert.notEqual(start, -1, 'translateInChunks non trovata in create-article.mjs');
  const end = src.indexOf('\n  }\n', start);
  assert.notEqual(end, -1, 'fine di translateInChunks non trovata in create-article.mjs');
  return `${TABLE_HEADER_MARKER_HELPERS_SRC}\n${src.slice(start, end + 4)}`;
})();
const makeTranslator = new Function(
  'splitIntoTranslationChunks', 'callWithRetry', 'countWords', 'translatedStringOrNull', 'isSourcePassthrough', 'balanceMarkdownMarkers', 'hasSameLineSkeleton', 'lineStructuralSignature', 'detectTruncation', 'opaqueSpanSignature',
  `${TRANSLATE_IN_CHUNKS_SRC}\nreturn translateInChunks;`,
);

/** Il validatore vero davanti a una traduzione fissa; null = rigettata. */
async function validated(source, translated, locale) {
  const original = console.error;
  console.error = () => {};
  try {
    const translateInChunks = makeTranslator(
      (bodyText) => realChunker(bodyText, 100000),
      async () => ({ body1: translated }),
      (text) => String(text).trim().split(/\s+/u).filter(Boolean).length,
      translatedStringOrNull,
      isSourcePassthrough,
      balanceMarkdownMarkers,
      hasSameLineSkeleton,
      lineStructuralSignature,
      detectTruncation,
      opaqueSpanSignature,
    );
    return await translateInChunks(source, 'body1', (chunk) => chunk, 'test-format-variants', locale);
  } finally {
    console.error = original;
  }
}

async function accepts(source, translated, locale, message) {
  assert.equal(await validated(source, translated, locale), translated, message);
}

async function rejects(source, translated, locale, message) {
  assert.equal(await validated(source, translated, locale), null, message);
}



test('1. separatore per lingua: un fattore 1000 non passa', async () => {
  const source = 'Il valore è 1,234 unità.';
  await rejects(source, 'The value is 1,234 units.', 'en', 'it 1,234 = 1.234, en 1,234 = 1234 (rilievo della review)');
  await accepts(source, 'The value is 1.234 units.', 'en', 'it 1,234 = en 1.234');
  await accepts(source, 'Der Wert ist 1,234 Einheiten.', 'de', 'it 1,234 = de 1,234');
  await rejects(source, 'Der Wert ist 1.234 Einheiten.', 'de', 'de 1.234 e\' 1234');
  await accepts('Il valore è 1.234 unità.', 'The value is 1,234 units.', 'en', 'it 1.234 = 1234 = en 1,234');
  await rejects('Il valore è 1.234 unità.', 'The value is 1.234 units.', 'en', 'en 1.234 e\' un decimale: la forma resta ambigua e si rigetta');
  await accepts('Il valore è 1.234 unità.', 'Der Wert ist 1.234 Einheiten.', 'de', 'it 1.234 = de 1.234');
  await accepts('Costa CHF 35,308 milioni.', 'It costs CHF 35.308 million.', 'en', 'it 35,308 = en 35.308');
  await rejects('Costa CHF 35,308 milioni.', 'It costs CHF 35,308 million.', 'en', 'it 35,308 = 35.308, en 35,308 = 35308');
  await accepts('Il valore è 0,123.', 'The value is 0.123.', 'en', '0,123 e\' un decimale in ogni lingua');
  await accepts('Il valore è 0,123.', 'The value is 0,123.', 'en', '0,123 anche scritto all\'italiana');
  await accepts('Misura 1\'234 metri.', 'It measures 1,234 meters.', 'en', 'l\'apostrofo svizzero separa le migliaia');
  await accepts('Misura 1\'234 metri.', 'Il mesure 1\'234 mètres.', 'fr', '1\'234 → 1\'234');
});

test('2. un tipo aggiunto dalla traduzione vale quanto uno perso', async () => {
  await rejects('Sono 17 persone.', 'They are 17 hours.', 'en', '17 → 17 hours (rilievo della review)');
  await rejects('Sono 17 persone.', 'Sie sind 17 Stunden.', 'de', '17 → 17 Stunden');
  await rejects('Sono 17 persone.', 'Ils sont 17 heures.', 'fr', '17 → 17 heures');
  await rejects('Ci vediamo con 17 persone.', 'We meet at 17 and 19 people.', 'en', '17 → at 17 and');
  await rejects('Sono 17 persone.', 'They meet at 17 sharp.', 'en', '17 → at 17 sharp');
  await rejects('Sono 17 persone.', 'They arrive from 9 to 17.', 'en', 'la quantita\' non diventa un intervallo orario in piu\'');
  await rejects('Sono 17 persone.', 'They are 17 days.', 'en', '17 → 17 days');
  await rejects('Dura 17 ore.', 'It lasts 17 days.', 'en', 'ore → days: l\'unita\' cambia');
  await rejects('Dura 17 giorni.', 'It lasts 17 hours.', 'en', 'giorni → hours');
  await rejects('Dura 17 giorni.', 'It lasts 17 minutes.', 'en', 'giorni → minutes');
  await rejects('Dura 3.', 'It lasts 3 weeks.', 'en', '3 → 3 weeks');
  await rejects('Dura 3.', 'Es dauert 3 Monate.', 'de', '3 → 3 Monate');
  await rejects('Dura 17 giorni.', 'It lasts 17.', 'en', 'l\'unita\' dei giorni persa');
  // controcasi fedeli
  await accepts('Dura 17 ore.', 'It lasts 17 hours.', 'en', '17 ore → 17 hours');
  await accepts('Dura 17 ore.', 'Es dauert 17 Stunden.', 'de', '17 ore → 17 Stunden');
  await accepts('Dura 17 giorni.', 'It lasts 17 days.', 'en', '17 giorni → 17 days');
  await accepts('Dura 17 giorni.', 'Es dauert 17 Tage.', 'de', '17 giorni → 17 Tage');
  await accepts('Dura 3 settimane.', 'It lasts 3 weeks.', 'en', '3 settimane → 3 weeks');
  await accepts('Ci sono stati 13 giorni di sciopero.', 'There were 13 strike days.', 'en', 'l\'unita\' resta nel contesto');
  await accepts('Ci sono stati 13 giorni di sciopero.', 'Es gab 13 Streiktage.', 'de', 'composto tedesco');
  await accepts('La riunione è alle 17.', 'The meeting is at 5 pm.', 'en', 'alle 17 → at 5 pm');
  await accepts('La riunione è alle 17.', 'The meeting is at 17.', 'en', 'alle 17 → at 17');
  await accepts('La riunione è alle 17.', 'Die Besprechung ist um 17 Uhr.', 'de', 'alle 17 → um 17 Uhr');
  await accepts('Pausa 12-13 e silenzio dalle 20.', 'Pause 12-13 Uhr und Ruhe ab 20 Uhr.', 'de', 'Uhr dopo un intervallo senza cue nella fonte');
  await accepts('Costa tra 1 e 3 centesimi per kilowattora.', 'It costs between 1 and 3 cents per kilowatt-hour.', 'en', 'kilowatt-hour non e\' una durata');
  await accepts('Il voto è 60 a 0.', 'Le vote est de 60 à 0.', 'fr', 'un punteggio non e\' un orario');
  await accepts('Il calo è di 21.', 'Der Rückgang beträgt um 21.', 'de', 'um senza continuazione non e\' un orario');
  await accepts('Valentin Humbel, 23 anni, è candidato.', 'Valentin Humbel, 23, is a candidate.', 'en', 'gli anni (eta\') non sono nella firma');
  await accepts('Giovani sotto i 25 anni.', 'Les jeunes de moins de 25 ans.', 'fr', 'eta\' con e senza unita\'');
});

test('3. la coppia di valute di un tasso e\' ordinata e deve coincidere', async () => {
  await rejects('Il cambio USD 0,8328 CHF oggi.', 'The rate GBP 0.8328 JPY today.', 'en', 'USD..CHF → GBP..JPY (rilievo della review)');
  await rejects('Il cambio USD 0,8328 CHF oggi.', 'The rate USD 0.8328 JPY today.', 'en', 'cambia una delle due');
  await rejects('Il cambio USD 0,8328 CHF oggi.', 'The rate CHF 0.8328 USD today.', 'en', 'coppia invertita senza valore invertito');
  await rejects('Il cambio USD/CHF 0,83 oggi.', 'The EUR/CHF 0.83 rate today.', 'en', 'USD/CHF → EUR/CHF');
  await rejects('Il cambio USD/CHF 0,83 oggi.', 'The rate GBP 0.83 today.', 'en', 'la coppia contro una valuta che non ne fa parte');
  await accepts('Il cambio USD 0,8328 CHF oggi.', 'The rate USD 0.8328 CHF today.', 'en', 'stessa coppia');
  await accepts('Il cambio USD/CHF 0,83 oggi.', 'The USD/CHF 0.83 rate today.', 'en', 'USD/CHF 0,83 → USD/CHF 0.83');
  await accepts('Il dollaro vale 0,8328 franchi.', 'The dollar is worth 0.8328 francs.', 'en', 'tasso a parole');
  await accepts('Il cambio USD/CHF 0,83 oggi.', 'The rate 0.83 CHF today.', 'en', 'coppia contro una valuta della coppia');
});

test('controcasi del brief: formati equivalenti restano accettati', async () => {
  await accepts('Il tasso è 1,5%.', 'The rate is 1.5%.', 'en', '1,5% → 1.5%');
  await accepts('Il tasso è 1,5%.', 'Der Satz beträgt 1,5%.', 'de', '1,5% → 1,5%');
  await accepts('Costa 1\'234 franchi.', 'It costs CHF 1,234.', 'en', '1\'234 franchi → CHF 1,234');
  await accepts('Costa 1.234 franchi.', 'Cela coûte 1.234 francs.', 'fr', '1.234 → 1.234 (migliaia in fr)');
  await accepts('Dura 17 ore.', 'It lasts 17 hours.', 'en', '17 ore → 17 hours');
});
