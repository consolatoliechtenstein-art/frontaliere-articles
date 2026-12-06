/**
 * numeric-contract-currency-time-decade.test.mjs — tre buchi segnalati dalla
 * review della PR #95 sul contratto numerico (#1875).
 *
 * 1. VALUTA. `CHF` ed `EUR` entravano solo come ancore, e un'ancora conta
 *    soltanto se sopravvive in entrambi i testi: `CHF 5` → `EUR 5` passava.
 *    Ora la valuta scritta accanto a ogni importo (`CHF 5`, `5 euros`,
 *    `5 milioni di franchi`) si confronta in modo esplicito. `CHF` = `Fr.` =
 *    `francs` = `franchi` = `Franken`; una valuta diversa su entrambi i lati e'
 *    un conflitto, un importo senza valuta da un lato no (la traduzione puo'
 *    nominare l'unita' per chiarezza, come prima).
 * 2. ORARI. `13 p.m.` restava `13` e `25:99` diventava `25.99`, equivalenti a
 *    `13:00` e a `25,99`. Un orario vale solo con ore 0-23 e minuti 0-59 (1-12
 *    con a.m./p.m.); fuori dominio il testo resta il proprio valore.
 * 3. DECENNI. `nel 1970` → `in the 1970s` passava perche' la cifra c'era nel
 *    sorgente. `1970s`/`1970er` valgono `1970` solo se anche il sorgente
 *    esprime un decennio (`anni 1970`, `1970er`); altrimenti il suffisso resta
 *    un'unita' e l'intervallo allargato e' un valore diverso.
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


test('la valuta di ogni importo si confronta: CHF contro EUR e\' rigettato, le grafie dello stesso franco no', async () => {
  const source = 'Il biglietto costa CHF 5 al giorno.';
  await rejects(source, 'The ticket costs EUR 5 per day.', 'en', 'CHF 5 → EUR 5 (caso della review)');
  await rejects(source, 'Le billet coûte 5 euros par jour.', 'fr', 'CHF 5 → 5 euros');
  await rejects('Il biglietto costa 5 franchi al giorno.', 'Das Ticket kostet 5 Euro pro Tag.', 'de', '5 franchi → 5 Euro');
  await rejects('Spesa di 5 milioni di franchi.', 'Ausgaben von 5 Millionen Euro.', 'de', 'importo in milioni');
  await accepts(source, 'Le billet coûte Fr. 5 par jour.', 'fr', 'CHF = Fr.');
  await accepts(source, 'Le billet coûte 5 francs par jour.', 'fr', 'CHF = francs');
  await accepts(source, 'Das Ticket kostet 5 Franken pro Tag.', 'de', 'CHF = Franken');
  await accepts('Il biglietto costa 5 franchi al giorno.', 'The ticket costs CHF 5 per day.', 'en', 'franchi = CHF');
  await accepts('Spesa di 5 milioni di franchi.', 'Spending of 5 million francs.', 'en', 'importo in milioni');
  await accepts('Costa EUR 5 al giorno.', 'It costs €5 per day.', 'en', 'EUR = €');
  await accepts(source, 'The ticket costs 5 per day.', 'en', 'una valuta non scritta da un lato non e\' un conflitto');
  await accepts(
    'Il cambio è: euro 0,9458 e dollaro 0,8328 franchi.',
    'The rate is: euro 0,9458 and dollar 0,8328 francs.',
    'en',
    'caso reale: un tasso nomina due valute intorno a una cifra e non e\' un importo in una di esse',
  );
});

test('un orario vale solo nel suo dominio: 13 p.m. e 25:99 non sono orari', async () => {
  await rejects('Inizio alle 13.', 'Starts at 13 p.m.', 'en', '13 p.m. (caso della review)');
  await rejects('Inizio alle 13:00.', 'Starts at 13:00 p.m.', 'en', '13:00 p.m.');
  await rejects('Inizio alle 0.', 'Starts at 0 p.m.', 'en', '0 p.m.');
  await rejects('Il prezzo è di 25,99 franchi.', 'Le prix est de 25:99 francs.', 'fr', '25:99 non e\' 25,99 (caso della review)');
  await rejects('Il prezzo è di 1775 franchi.', 'Le prix est de 17h75 francs.', 'fr', '17h75 non e\' un orario');
  await rejects('La quota è 13,60 punti.', 'The share is 13:60 points.', 'en', '13:60 non e\' 13,60');
  await accepts('Inizio alle 13.', 'Starts at 1 p.m.', 'en', '1 p.m. = 13');
  await accepts('Inizio alle 13:30.', 'Starts at 1:30 p.m.', 'en', '1:30 p.m. = 13:30');
  await accepts('Il prezzo è di 25,99 franchi.', 'Le prix est de 25,99 francs.', 'fr', '25,99 resta 25,99');
  await accepts(
    'Sono 28 atti depositati mercoledì e il mercato dura fino alle 20.00.',
    'Es sind 28 am Mittwoch eingereichte Akten und der Markt dauert bis 20.00 am gesamten Tag.',
    'de',
    '«am» tedesco dopo una cifra non e\' un meridiano (caso reale: `28 am Sitzungstag`)',
  );
});

test('il decennio equivale alla cifra solo se anche il sorgente esprime un decennio', async () => {
  await rejects(
    'Nel 1970 fu fondata la società.',
    'The company was founded in the 1970s.',
    'en',
    'nel 1970 → in the 1970s allarga il periodo (caso della review)',
  );
  await rejects(
    'Nel 1970 fu fondata la società.',
    'Die Gesellschaft wurde in den 1970er gegründet.',
    'de',
    'nel 1970 → 1970er',
  );
  await rejects(
    'La società fu fondata negli anni 1970.',
    'The company was founded in the 1971s.',
    'en',
    'un decennio diverso',
  );
  await accepts(
    'La società fu fondata negli anni 1970.',
    'The company was founded in the 1970s.',
    'en',
    'anni 1970 → 1970s',
  );
  await accepts(
    'La società fu fondata negli anni 1970.',
    'Die Gesellschaft wurde in den 1970er-Jahren gegründet.',
    'de',
    'anni 1970 → 1970er',
  );
  await accepts(
    'La società fu fondata negli anni 1970.',
    'La société a été fondée dans les années 1970.',
    'fr',
    'anni 1970 → années 1970',
  );
  await accepts(
    'Entro gli anni 2030 il piano sarà concluso.',
    'Bis in die 2030er-Jahre wird der Plan abgeschlossen.',
    'de',
    'anni 2030 → 2030er',
  );
});
