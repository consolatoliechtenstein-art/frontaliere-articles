/**
 * numeric-contract-occurrence-proof.test.mjs — quarta review della PR #95.
 *
 * 1. SEPARATORE. `1234,567` (it) cadeva nel ripiego per sole cifre, perche' ha
 *    un solo separatore con tre cifre dopo, e `1,234,567` (en) diventava lo
 *    stesso `1234567`. Un separatore delle migliaia non puo' seguire quattro
 *    cifre: con una parte intera di piu' di tre cifre il segno e' decimale.
 * 2. `17 h 00`. Il tokenizzatore e la forma canonica accettavano gli spazi
 *    attorno a `h`, la prova della fonte no.
 * 3. PROVA PER OCCORRENZA. Le prove di tipo (orario, giorno, ordinale,
 *    decennio) erano insiemi di VALORI: `alle 7` autorizzava anche `CHF 7
 *    a.m.`. Ora la traduzione eredita il tipo solo dall'occorrenza della
 *    fonte con cui e' accoppiata per posizione, la stessa associazione che il
 *    contratto usa per confrontare i numeri.
 *
 * COME GIRA. Stessa tecnica di numeric-contract-format-variants.test.mjs.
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


test('un separatore delle migliaia non segue quattro cifre: 1234,567 non e\' 1,234,567', async () => {
  const source = 'Il valore è 1234,567 unità.';
  await rejects(source, 'The value is 1,234,567 units.', 'en', '1,234,567 sono migliaia (caso della review)');
  await rejects(source, 'Der Wert ist 1.234.567 Einheiten.', 'de', '1.234.567 sono migliaia');
  await accepts(source, 'The value is 1234.567 units.', 'en', '1234.567');
  await accepts(source, 'La valeur est 1234,567 unités.', 'fr', '1234,567');
  await accepts('Il valore è 1.234,567 unità.', 'The value is 1,234.567 units.', 'en', '1.234,567 = 1,234.567');
  await accepts('Il valore è 1,234 unità.', 'The value is 1.234 units.', 'en', 'tre cifre dopo e al piu\' tre prima restano ambigue');
});

test('17 h 00 e\' un orario anche come prova della fonte', async () => {
  await accepts('Début à 17 h 00 environ.', 'Starts at 5 p.m.', 'en', '17 h 00 (fonte) → 5 p.m.');
  await accepts('Début à 17 h 00 environ.', 'Starts at 17h00.', 'en', '17 h 00 → 17h00');
  await accepts('Inizio alle 17.00.', 'Starts at 17:00.', 'en', '17.00 → 17:00');
  await rejects('Il prezzo è 17,00 franchi.', 'Le prix est de 17 h 00 francs.', 'fr', 'senza orario nella fonte');
  await accepts('Misure: detenzione 48h per i fermati.', 'Mesures : détention de 48h pour les personnes arrêtées.', 'fr', 'caso reale: la fonte scrive 48h');
  await accepts('Aperto lunedì-venerdì, 9-17.', 'Ouvert lundi-vendredi, 9h-17h.', 'fr', 'caso reale: orari dopo un giorno della settimana');
});

test('la prova di tipo e\' dell\'occorrenza accoppiata, non della cifra altrove nella fonte', async () => {
  const source = 'Alle 7 parte il treno e costa CHF 7.';
  await accepts(source, 'At 7 a.m. the train leaves and it costs CHF 7.', 'en', 'alle 7 → 7 a.m., CHF 7 → CHF 7');
  await rejects(source, 'At 7 the train leaves and it costs CHF 7 a.m.', 'en', 'CHF 7 → CHF 7 a.m. (caso della review)');
  await rejects('Costa CHF 7 e parte alle 7.', 'It costs 7 a.m. and leaves at 7.', 'en', 'l\'importo non diventa un orario');
  await rejects('Alle 7 vi sono 7 casi.', 'At 7 there are 7 a.m. cases.', 'en', 'la quantita\' non diventa un orario');
  await accepts('Il 27 ci sono 27 eventi.', 'On the 27th there are 27 events.', 'en', 'il 27 → 27th, 27 eventi → 27 eventi');
  await rejects('Il 27 ci sono 27 eventi.', 'On the 27 there are 27th events.', 'en', 'la quantita\' non diventa un ordinale');
  await accepts('La 7ª edizione ha 7 premi.', 'Die 7. Ausgabe hat 7 Preise.', 'de', '7ª → 7., 7 premi → 7 Preise');
  await rejects('La 7ª edizione ha 7 premi.', 'The 7 edition has 7th prizes.', 'en', 'ordinale e quantita\' scambiati');
  await accepts(
    'Negli anni 1970 e nel 1970 si fondò.',
    'In the 1970s and in 1970 it was founded.',
    'en',
    'anni 1970 → 1970s, nel 1970 → 1970',
  );
  await rejects(
    'Negli anni 1970 e nel 1970 si fondò.',
    'In 1970 and in the 1970s it was founded.',
    'en',
    'il decennio sull\'anno semplice e viceversa',
  );
});
