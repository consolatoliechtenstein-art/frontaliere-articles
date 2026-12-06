/**
 * numeric-contract-closed-lists.test.mjs — sesta review della PR #95.
 *
 * Ogni volta che il contratto numerico riconosceva un tipo con un pattern
 * APERTO, la review trovava un nuovo falso amico (`Montagen`, `Plantagen`,
 * `per le 17 persone`). Il principio di questo giro:
 *
 * 1. LISTE CHIUSE. I composti tedeschi di un'unita' di tempo sono un elenco di
 *    forme verificate (prefisso + unita'), non `\p{L}{3,}tage`.
 * 2. AMBIGUITA' = NESSUNA PROVA. Un indizio ambiguo (`per le`, `le`, `delle`,
 *    `ab`) non prova un orario; il target non puo' introdurre un tipo che la
 *    fonte non prova con un indizio non ambiguo (`classifyTimeCue`).
 * 3. VALUTE. Le parentesi e la punteggiatura di contorno fra cifra e valuta
 *    (`USD (0,8328) CHF`) non nascondono la valuta ne' la coppia di un tasso.
 * 4. LOG. Il rifiuto riporta tutte le cause trovate (separatore con
 *    sottotipo, valuta accanto a un valore che cambia); non cambia l'esito.
 *
 * COME GIRA. Stessa tecnica di numeric-contract-symmetric-signature.test.mjs.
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
    return await translateInChunks(source, 'body1', (chunk) => chunk, 'test-closed-lists', locale);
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




/** Come `validated`, ma restituisce anche le righe del log. */
async function validatedWithLogs(source, translated, locale) {
  const original = console.error;
  const lines = [];
  console.error = (message) => { lines.push(String(message)); };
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
    const out = await translateInChunks(source, 'body1', (chunk) => chunk, 'test-closed-lists', locale);
    return { out, lines };
  } finally {
    console.error = original;
  }
}

test('1. un orario si prova solo con un indizio non ambiguo', async () => {
  await rejects('Sono aperti per le 17 persone.', 'They are open for 17 hours.', 'en', '`per le 17 persone` non e\' un orario (rilievo della review)');
  await rejects('Sono aperti per le 17 persone.', 'Sie sind fuer 17 Stunden offen.', 'de', 'idem in tedesco');
  await rejects('Sono aperti per le 17 persone.', 'They are open at 17 sharp.', 'en', 'idem con `at 17 sharp`');
  await accepts('Sono aperti per le 17 persone.', 'They are open for 17 people.', 'en', 'la quantita\' resta una quantita\'');
  await accepts('Ci vediamo alle 17.', 'See you at 5 pm.', 'en', 'alle 17 → at 5 pm');
  await accepts('Ci vediamo alle 17.', 'See you at 17:00.', 'en', 'alle 17 → at 17:00');
  await accepts('Ci vediamo per le 17.', 'See you at 5 pm.', 'en', '`per le 17` a fine frase e\' un orario');
  await accepts('Ci vediamo per le 17, ok.', 'See you at 5 pm, ok.', 'en', '`per le 17,` e\' un orario');
  await accepts('Ci vediamo per le 17 ore.', 'We meet for 17 hours.', 'en', '`per le 17 ore` e\' una durata');
  await rejects('Ci vediamo per le 3 famiglie.', 'We meet at 3 sharp for the families.', 'en', '`per le 3 famiglie`: nome contabile');
  await rejects('Dalle 9 persone presenti.', 'Come at 9 sharp.', 'en', '`dalle 9 persone`: nome contabile');
  // La forma con il punto puo\' essere un decimale: senza indizio non prova un orario.
  await rejects('Il prezzo medio e\' 9.30 punti.', 'The average price is 9.30 pm.', 'en', '9.30 senza indizio non e\' un orario');
  await accepts('Alle 9.30 si parte.', 'At 9:30 am we leave.', 'en', 'alle 9.30 e\' un orario');
});

test('2. la valuta non si nasconde dietro le parentesi', async () => {
  await rejects('Il cambio USD (0,8328) CHF oggi.', 'The rate EUR (0.8328) CHF today.', 'en', 'USD (0,8328) CHF → EUR (0.8328) CHF (rilievo della review)');
  await rejects('Il cambio USD (0,8328) CHF oggi.', 'The rate USD (0.8328) GBP today.', 'en', 'cambia l\'altra valuta');
  await rejects('Il cambio USD [0,8328] CHF oggi.', 'The rate EUR [0.8328] CHF today.', 'en', 'parentesi quadre');
  await rejects('Il cambio USD «0,8328» CHF oggi.', 'The rate EUR \u201c0.8328\u201d CHF today.', 'en', 'virgolette');
  await rejects('Il cambio USD: 0,8328 CHF oggi.', 'The rate EUR: 0.8328 CHF today.', 'en', 'due punti');
  await accepts('Il cambio USD (0,8328) CHF oggi.', 'The rate USD (0.8328) CHF today.', 'en', 'stessa coppia');
  await accepts('Il cambio USD [0,8328] CHF oggi.', 'The rate USD [0.8328] CHF today.', 'en', 'stessa coppia fra quadre');
  await rejects('Costa (CHF) 25 oggi.', 'It costs (EUR) 25 today.', 'en', 'singola valuta fra parentesi');
  await accepts('Costa (CHF) 25 oggi.', 'It costs (CHF) 25 today.', 'en', 'stessa valuta fra parentesi');
});

test('3. i composti tedeschi di un\'unita\' di tempo sono un elenco chiuso', async () => {
  await accepts('Servono 10 montaggi.', 'Es braucht 10 Montagen.', 'de', '`Montagen` non e\' un giorno (rilievo della review)');
  await accepts('Servono 10 giorni lavorativi.', 'Es dauert 10 Arbeitstage.', 'de', 'Arbeitstage = giorni');
  await rejects('Servono 10 giorni.', 'Es dauert 10 Montagen.', 'de', '10 giorni → 10 Montagen perde l\'unita\'');
  await rejects('Servono 10 giorni.', 'Es dauert 10 Nachmittagen.', 'de', '`Nachmittagen` non e\' un giorno');
  await accepts('Servono 10 piante.', 'Es gibt 10 Plantagen.', 'de', '`Plantagen` non e\' un giorno');
  await accepts('Servono 10 reportage.', 'Es gibt 10 Reportagen.', 'de', '`Reportagen` non e\' un giorno');
  await accepts('Servono 10 kilowattora.', 'Es braucht 10 Kilowattstunden.', 'de', '`Kilowattstunden` non sono ore');
  for (const compound of ['Werktage', 'Ferientage', 'Feiertage', 'Kalendertage', 'Urlaubstage', 'Krankheitstage', 'Lebenstage',
    'Schultage', 'Wochentage', 'Sitzungstage', 'Messetage', 'Streiktage', 'Arbeitstagen', 'Werktagen', 'Kalendertagen']) {
    await accepts('Servono 10 giorni.', `Es dauert 10 ${compound}.`, 'de', `10 giorni → 10 ${compound}`);
    await rejects('Servono 10 persone.', `Es dauert 10 ${compound}.`, 'de', `10 persone → 10 ${compound}: un tipo aggiunto`);
  }
  await accepts('Servono 3 settimane.', 'Es dauert 3 Arbeitswochen.', 'de', 'Arbeitswochen = settimane');
  await accepts('Servono 3 mesi.', 'Es dauert 3 Sommermonate.', 'de', 'Sommermonate = mesi');
  // Le parole inglesi non sono unita\' tedesche.
  await accepts('Servono 10 etichette.', 'They need 10 tags.', 'en', '`tags` in inglese non e\' un giorno');
});

test('4. il log riporta tutte le cause, con il sottotipo del separatore', async () => {
  const separator = await validatedWithLogs('Il valore e\' 1,234 unita\'.', 'The value is 1,234 units.', 'en');
  assert.equal(separator.out, null);
  const line = separator.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_SEPARATOR'));
  assert.ok(line, 'la riga del separatore c\'e\'');
  assert.match(line, /subtype=lone-mark-three-digits/u);
  assert.match(line, /expected=1\.234:/u);
  assert.match(line, /observed=1234:/u);

  // Conteggi diversi: la causa del separatore non si perde.
  const counts = await validatedWithLogs('Valore 1,234 su 7 unita\'.', 'Value 1,234 units.', 'en');
  assert.equal(counts.out, null);
  const countLine = counts.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_SEPARATOR'));
  assert.ok(countLine, 'anche con conteggi diversi la riga del separatore c\'e\'');
  assert.match(countLine, /pairing=by-position-counts-differ/u);

  // Valore e valuta divergono insieme: due cause, due righe.
  const both = await validatedWithLogs('Costa CHF 5 e 1,234 unita\'.', 'It costs EUR 5 and 1,234 units.', 'en');
  assert.equal(both.out, null);
  assert.ok(both.lines.some((message) => message.startsWith('TRANSLATION_NUMBER_SEPARATOR')), 'separatore');
  const currency = both.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_CURRENCY'));
  assert.ok(currency, 'la valuta accanto al valore che cambia non si perde');
  assert.match(currency, /alongside=values/u);
  assert.ok(both.lines.some((message) => message.startsWith('TRANSLATION_NUMBER_VALUES')), 'valori');

  // Un numero lungo non si tronca a 40 caratteri: si taglia al centro.
  const longFigure = `1${'2'.repeat(200)},5`;
  const clipped = await validatedWithLogs(`Il valore e' ${longFigure}.`, `The value is ${longFigure.replace(',5', ',6')}.`, 'en');
  assert.equal(clipped.out, null);
  const values = clipped.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_VALUES'));
  assert.ok(values, 'riga dei valori');
  assert.match(values, /…/u, 'taglio al centro');
});
