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

  // Conteggi diversi: nessun abbinamento per posizione; la causa del
  // separatore si trova lo stesso, sul multiinsieme dei valori.
  const counts = await validatedWithLogs('Valore 1,234 su 7 unita\'.', 'Value 1,234 units.', 'en');
  assert.equal(counts.out, null);
  const countLine = counts.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_SEPARATOR'));
  assert.ok(countLine, 'anche con conteggi diversi la riga del separatore c\'e\'');
  assert.match(countLine, /pairing=multiset-counts-differ/u);
  assert.doesNotMatch(countLine, /position=/u, 'nessuna posizione: non si abbina per posizione');
  const countsList = counts.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_COUNTS'));
  assert.ok(countsList, 'i due elenchi e la differenza fra multiinsiemi');
  assert.match(countsList, /expectedCount=2 observedCount=1/u);
  assert.match(countsList, /onlyExpected=\[[^\]]*\]/u);
  assert.match(countsList, /onlyObserved=\[[^\]]*\]/u);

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

test('5. un decimale con il punto non e\' un orario, la forma con indizio si', async () => {
  // Il rilievo delle 04:19Z: `22.50` decimale non deve diventare un orario nella fonte.
  await accepts('Il tasso e\' del 22.50 per cento.', 'The rate is 22.5 percent.', 'en', '22.50 per cento → 22.5 percent');
  await accepts('Il tasso e\' del 22.50 per cento.', 'The rate is 22.50 percent.', 'en', 'stessa forma');
  await accepts('Il costo e\' di 22.50 franchi.', 'The cost is 22.5 francs.', 'en', 'un importo con il punto non e\' un orario');
  await accepts('Il punteggio medio e\' 22.50 su 30.', 'The average score is 22.5 out of 30.', 'en', '22.50 senza indizio non e\' un orario (rilievo della review)');
  await accepts('Il punteggio medio e\' 9.50 su 10.', 'The average score is 9.5 out of 10.', 'en', 'idem con 9.50');
  await accepts('Ci vediamo alle 22.50.', 'See you at 22:50.', 'en', 'alle 22.50 → at 22:50');
  await accepts('Ci vediamo alle 22.50.', 'See you at 10:50 pm.', 'en', 'alle 22.50 → at 10:50 pm');
  await rejects('Ci vediamo alle 22.50.', 'See you at 22.', 'en', 'cambia il valore');
});

test('6. l\'orario del target si riconosce con gli indizi della sua lingua', async () => {
  await rejects('Ci sono 9 candidati.', 'Es gibt 9 Uhr Kandidaten.', 'de', '9 candidati → 9 Uhr: un orario aggiunto');
  await rejects('Ci sono 9 candidati.', 'There are 9 o\'clock candidates.', 'en', '9 → 9 o\'clock');
  await rejects('Ci sono 9 candidati.', 'Ils sont 9 heures candidats.', 'fr', '9 → 9 heures');
  await rejects('Ci sono 9 candidati.', 'Ils sont 9 h candidats.', 'fr', '9 → 9 h');
  await rejects('Ci sono 9 candidati.', 'Ils sont 9 du matin candidats.', 'fr', '9 → 9 du matin');
  await rejects('Ci sono 9 candidati.', 'There are 9 in the morning candidates.', 'en', '9 → 9 in the morning');
  await rejects('Ci sono 9 candidati.', 'Es gibt 9 morgens Kandidaten.', 'de', '9 → 9 morgens');
  await rejects('Ci sono 9 candidati.', 'There are 9 a.m. candidates.', 'en', '9 → 9 a.m.');
  await accepts('Ci vediamo alle 9.', 'Wir treffen uns um 9 Uhr.', 'de', 'alle 9 → um 9 Uhr');
  await accepts('Ci vediamo alle 9.', 'We meet at 9 o\'clock.', 'en', 'alle 9 → at 9 o\'clock');
  await accepts('Ci vediamo alle 9.', 'On se retrouve a 9 heures.', 'fr', 'alle 9 → 9 heures');
  await accepts('Ci vediamo alle 9.', 'We meet at 9 in the morning.', 'en', 'alle 9 → 9 in the morning');
  await accepts('Ci sono 9 candidati.', 'Es gibt 9 Kandidaten.', 'de', 'la quantita\' resta una quantita\'');
  // Un articolo (`le`, `per le`) e' ambiguo anche nella direzione inversa.
  await accepts('Non usare le 16 come orario.', 'Do not use 16 as the time.', 'en', '`le 16 come orario`: l\'articolo non prova un orario da conservare');
});

test('7. i composti tedeschi: suffisso aperto, eccezioni chiuse', async () => {
  await rejects('Servono 13.', 'Es dauert 13 Reisetage.', 'de', '13 senza giorni → 13 Reisetage');
  await accepts('Servono 13 giorni di viaggio.', 'Es dauert 13 Reisetage.', 'de', '13 giorni → 13 Reisetage');
  await accepts('Servono 10 montaggi.', 'Es braucht 10 Montagen.', 'de', 'Montagen');
  await accepts('Servono 10 reportage.', 'Es gibt 10 Reportagen.', 'de', 'Reportagen');
  await accepts('Servono 3 piani.', 'Das Haus hat 3 Etagen.', 'de', 'Etagen');
  await accepts('Servono 2 congressi.', 'Es gibt 2 Parteitage.', 'de', 'Parteitage');
  await accepts('Servono 2 assemblee.', 'Es gibt 2 Landtage.', 'de', 'Landtage');
  await accepts('Servono 3 tirocini.', 'Es gibt 3 Stagen.', 'de', 'Stagen');
  await accepts('Servono 10 kilowattora.', 'Es braucht 10 Kilowattstunden.', 'de', 'Kilowattstunden');
  await rejects('Servono 10 persone.', 'Es dauert 10 Projektarbeitstage.', 'de', 'un composto mai visto in un elenco e\' comunque un giorno');
  await rejects('Servono 10 persone.', 'Es dauert 10 Schulungswochen.', 'de', 'un composto in -wochen e\' comunque una durata');
  await accepts('Servono 10 giorni lavorativi.', 'Es dauert 10 Arbeitstage.', 'de', 'Arbeitstage resta un giorno (non finisce in un\'eccezione)');
  await accepts('Il testo parla di 19 aziende.', 'Der Text zeigt 19 Firmen, die zutage treten.', 'de', '`zutage` (= emerso) non e\' un giorno');
  await accepts('Il testo parla di 19 aziende.', 'Heutzutage nennt der Text 19 Firmen.', 'de', '`heutzutage` non e\' un giorno');
});

test('8. il log con conteggi diversi riporta valute, elenchi e posizioni omesse', async () => {
  const counts = await validatedWithLogs('Costa CHF 5 e 7 unita\'.', 'It costs EUR 5 units.', 'en');
  assert.equal(counts.out, null);
  const currency = counts.lines.find((message) => message.startsWith('TRANSLATION_NUMBER_CURRENCY'));
  assert.ok(currency, 'le valute si confrontano anche a conteggi diversi');
  assert.match(currency, /onlyExpected=\["chf x1"\]/u);
  assert.match(currency, /onlyObserved=\["eur x1"\]/u);

  const many = (code, amounts) => amounts.map((n) => `${code} ${n}`).join(' e ');
  const amounts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const omitted = await validatedWithLogs(`Costi ${many('CHF', amounts)} e 1,234 unita\'.`, `Costs ${many('EUR', amounts)} and 1,234 units.`, 'en');
  assert.equal(omitted.out, null);
  const positions = omitted.lines.filter((message) => message.startsWith('TRANSLATION_NUMBER_CURRENCY') && /position=/u.test(message));
  assert.equal(positions.length, 8, 'otto posizioni stampate');
  assert.ok(omitted.lines.some((message) => /omitted=4 shown=8 total=12/u.test(message)), 'le omesse si contano');
});
