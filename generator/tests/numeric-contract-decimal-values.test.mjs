/**
 * numeric-contract-decimal-values.test.mjs — il contratto numerico (#1875)
 * confronta il VALORE di una cifra, non le sue cifre senza separatori.
 *
 * IL DIFETTO. Il confronto toglieva ogni separatore (`33,3` diventava `333`):
 * `CHF 33,3 milioni` → `CHF 3,33 millions` o `CHF 333` passavano, e anche
 * `2,1%` → `21%` e `2.573` → `2,573` (in francese: 2,573). Nel replay dei
 * campi accettati era l'unico scambio non di data (`33,3` / `3,33`, run del
 * credito per la Volksschule Breitfeld).
 *
 * LA LETTURA. Ogni testo si legge con i separatori della propria lingua: it,
 * de e fr hanno la virgola decimale e raggruppano le migliaia con `.`, `'`, `’`
 * o uno spazio (anche stretto); en ha il punto decimale e raggruppa con `,`.
 * Un segno il cui gruppo non e' di tre cifre e' decimale in entrambe le
 * lingue (`22.50` in un testo italiano, `33,3` lasciato in un testo inglese).
 * Gli zeri finali dopo il decimale non valgono (`12,50` = `12.5`). Se la
 * lettura e' ambigua (un solo `.` o `,` con esattamente tre cifre dopo e al
 * piu' tre prima: `1.000`, `1,000`, `35,308`) ogni testo si legge con la
 * propria lingua e, se le due letture divergono, la forma si rigetta con
 * TRANSLATION_NUMBER_SEPARATOR (quinta review: il confronto per sole cifre
 * lasciava passare un fattore 1000). Gli orari (`15.45`, `15:45`,
 * `15h45`, `3:45 pm`) si leggono come ore.minuti e continuano a coincidere.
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


test('un valore diverso non passa piu\' per le sole cifre: 33,3 non e\' 3,33 ne\' 333', async () => {
  const source = 'Il credito edilizio è di CHF 33,3 milioni per la scuola.';
  await rejects(source, 'Le crédit de construction est de CHF 3,33 millions pour l’école.', 'fr', '3,33 (fr)');
  await rejects(source, 'Der Baukredit beträgt CHF 3,33 Millionen für die Schule.', 'de', '3,33 (de)');
  await rejects(source, 'The construction credit is CHF 3.33 million for the school.', 'en', '3.33 (en)');
  await rejects(source, 'Le crédit de construction est de CHF 333 millions pour l’école.', 'fr', '333');
  await rejects('Il tasso è del 2,1% annuo.', 'The rate is 21% a year.', 'en', '2,1% contro 21%');
  await rejects('Il saldo è di 1.234,5 franchi.', 'The balance is 12,345 francs.', 'en', '1.234,5 contro 12,345');
  await rejects('Il saldo è di 1.234,5 franchi.', 'The balance is 1,234.6 francs.', 'en', 'un decimale diverso');
});

test('lo stesso valore in un\'altra lingua continua a passare', async () => {
  const source = 'Il credito edilizio è di CHF 33,3 milioni per la scuola.';
  await accepts(source, 'The construction credit is CHF 33.3 million for the school.', 'en', '33.3 (en)');
  await accepts(source, 'Der Baukredit beträgt CHF 33,3 Millionen für die Schule.', 'de', '33,3 (de)');
  await accepts(source, 'Le crédit de construction est de CHF 33,3 millions pour l’école.', 'fr', '33,3 (fr)');
  await accepts(source, 'The construction credit is CHF 33,3 million for the school.', 'en', 'virgola decimale lasciata in en');
  await accepts('Il biglietto costa CHF 12,50 al giorno.', 'The ticket costs CHF 12.5 per day.', 'en', '12,50 = 12.5');
  await accepts('Il biglietto costa CHF 12,50 al giorno.', 'The ticket costs CHF 12.50 per day.', 'en', '12,50 = 12.50');
  await rejects('Il biglietto costa CHF 12,50 al giorno.', 'The ticket costs CHF 125 per day.', 'en', '12,50 non e\' 125');
  await accepts('Il tasso è del 2,1% annuo.', 'The rate is 2.1 percent a year.', 'en', '2,1% = 2.1 percent');
  await accepts('Il saldo è di 1.234,5 franchi.', 'The balance is 1,234.5 francs.', 'en', 'migliaia e decimale');
  await accepts(
    'Il salario minimo è di CHF 22.50 all’ora.',
    'Le salaire minimum est de CHF 22,50 par heure.',
    'fr',
    'punto decimale svizzero nel sorgente',
  );
  await rejects(
    'Il salario minimo è di CHF 22.50 all’ora.',
    'Le salaire minimum est de CHF 2250 par heure.',
    'fr',
    '22.50 non e\' 2250',
  );
});

test('formato svizzero: apostrofo per le migliaia e punto o virgola per i decimali, in ogni lingua', async () => {
  const source = 'L’abbonamento annuale costa CHF 1\'050.00.';
  await accepts(source, 'The annual pass costs CHF 1\'050.00.', 'en', 'caso reale: 1\'050.00 invariato');
  await accepts(source, 'Das Jahresabonnement kostet CHF 1\'050,00.', 'de', '1\'050,00');
  await rejects(source, 'The annual pass costs CHF 105000.', 'en', '1\'050.00 non e\' 105000');
  await accepts('Il massimo è di CHF 20\'000,00.', 'The maximum is CHF 20\'000,00.', 'en', 'caso reale: 20\'000,00 in en');
  await accepts('Il massimo è di CHF 20\'000,00.', 'The maximum is CHF 20,000.', 'en', '20\'000,00 = 20,000');
  await accepts('La quota è di CHF 1,000,00.', 'Der Satz beträgt CHF 1.000,00.', 'de', 'caso reale: 1,000,00 nel sorgente');
  await accepts('Il valore è 1.234,567 unità.', 'The value is 1,234.567 units.', 'en', 'tre decimali');
  await rejects('Il valore è 1.234,567 unità.', 'The value is 1,234,567 units.', 'en', '1,234,567 sono migliaia');
});

test('migliaia: ogni raggruppamento vale lo stesso numero; la lettura ambigua si rigetta', async () => {
  const source = 'Gli iscritti sono 2.573 persone.';
  await accepts(source, 'There are 2,573 registered people.', 'en', '2,573 (en)');
  await accepts(source, 'Es sind 2\'573 Personen eingetragen.', 'de', '2\'573 (de)');
  await accepts(source, 'Il y a 2 573 personnes inscrites.', 'fr', '2 573 (fr)');
  await accepts(source, 'Es sind 2.573 Personen eingetragen.', 'de', '2.573 (de)');
  // Un solo separatore con tre cifre dopo: ogni testo si legge con la propria
  // lingua (it `2.573` = 2573, en `2.573` = 2,573) e quando le due letture
  // divergono la forma e' ambigua e si rigetta (TRANSLATION_NUMBER_SEPARATOR),
  // non si indovina piu' per sole cifre.
  await rejects(source, 'There are 2.573 registered people.', 'en', '`2.573` in inglese e\' un decimale');
  await rejects(source, 'Il y a 2,573 personnes inscrites.', 'fr', '`2,573` in francese e\' un decimale');
  await rejects(
    'Il preventivo indica CHF 35,308 milioni di entrate.',
    'The budget indicates CHF 35,308 million in revenue.',
    'en',
    'caso reale: it 35,308 = 35.308 milioni, en 35,308 = 35308 milioni (fattore 1000)',
  );
  await accepts(
    'Il preventivo indica CHF 35,308 milioni di entrate.',
    'The budget indicates CHF 35.308 million in revenue.',
    'en',
    'la stessa cifra scritta all\'inglese',
  );
  await rejects(source, 'There are 2,753 registered people.', 'en', 'cifre scambiate');
});

test('gli orari restano ore.minuti: 15.45 = 15h45 = 3:45 pm, un minuto diverso no', async () => {
  await accepts('Inizio alle 15.45 di sera.', 'Début à 15h45 du soir.', 'fr', '15h45');
  await accepts('Inizio alle 15.45 di sera.', 'Starts at 3:45 pm in the evening.', 'en', '3:45 pm');
  await accepts('Fine alle 17.00 di sera.', 'Fin à 17 h 00 du soir.', 'fr', '17 h 00');
  await rejects('Inizio alle 15.45 di sera.', 'Début à 15h46 du soir.', 'fr', 'un minuto diverso');
});
