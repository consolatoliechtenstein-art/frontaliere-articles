/**
 * numeric-contract-type-marks.test.mjs — terza review della PR #95: una
 * marcatura di tipo nella traduzione equivale alla cifra semplice SOLO se
 * anche la fonte ha lo stesso tipo.
 *
 * LA REGOLA. Ordinale, orario, decennio e valuta sono tipi. Il confronto
 * scartava il suffisso ordinale fuori dalle date (`7` e `7th` diventavano
 * `7`), convertiva `9` in `9 a.m.` senza che il sorgente parlasse di un
 * orario e lasciava passare `25h` come `25`. Ora:
 * - un ordinale (`7th`, `7ème`, `7°`, `7ª`) vale solo contro un ordinale del
 *   sorgente; il punto ordinale tedesco (`7.`) non si distingue da un punto
 *   fermo e vale solo dove il sorgente scrive `ª`; `12°` contro `12.` resta
 *   rigettato (un grado non e' un ordinale);
 * - un orario (`9 a.m.`, `15h45`, `21h`) vale solo se il sorgente esprime un
 *   orario per quella cifra (`alle 9`, `ore 9:00`, una forma `9:00`); le ore
 *   oltre 23 (`25h`) sono una durata e chiedono le «ore» del sorgente;
 * - il decennio (`1970s`) vale solo contro un decennio del sorgente; la
 *   valuta resta un conflitto se diversa su entrambi i lati, ma una valuta
 *   nominata per chiarezza dalla traduzione e' ammessa (richiederla al
 *   sorgente rigettava 68 campi pubblicati);
 * - eccezioni misurate sul replay: il giorno del mese scritto come numero
 *   (`il 27`, `fino al 20`) puo' avere l'ordinale nel target (`27th`), `50er`
 *   tedesco e' un aggettivo e non un ordinale, un orario puo' avere due
 *   estremi (`dalle 8 alle 16-17`).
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


test('un ordinale nella traduzione vale solo contro un ordinale del sorgente', async () => {
  const quantity = 'Ci sono 7 casi aperti.';
  await rejects(quantity, 'There are 7th cases open.', 'en', 'una quantita\' non diventa un ordinale (7th)');
  await rejects(quantity, 'Il y a 7ème cas ouverts.', 'fr', '7ème');
  await rejects(quantity, 'Il y a 7e cas ouverts.', 'fr', '7e');
  await accepts(
    'Gli alunni di 7° anno partecipano.',
    'The pupils of the 7th year take part.',
    'en',
    '7° → 7th',
  );
  await accepts(
    'Gli alunni di 7° anno partecipano.',
    'Les élèves de 7ème année participent.',
    'fr',
    '7° → 7ème',
  );
  const feminine = 'La 7ª edizione si tiene a maggio.';
  await accepts(feminine, 'Die 7. Ausgabe findet im Mai statt.', 'de', '7ª → 7. (punto ordinale tedesco)');
  await accepts(feminine, 'The 7th edition takes place in May.', 'en', '7ª → 7th');
  await accepts(feminine, 'La 7ème édition a lieu en mai.', 'fr', '7ª → 7ème');
  await rejects(
    'Temperatura misurata a 12° dopo altre parole.',
    'Temperatur gemessen bei 12. nach anderen Wörtern.',
    'de',
    '12° → 12. resta rigettato',
  );
  await accepts('Ci sono 7 edizioni a maggio.', 'Es gibt 7 Ausgaben im Mai.', 'de', 'una quantita\' resta una quantita\'');
});

test('il giorno del mese scritto come numero puo\' avere l\'ordinale nel target; 50er non e\' un ordinale', async () => {
  await accepts('Il termine scade fino al 20 del mese.', 'The deadline runs until the 20th of the month.', 'en', 'fino al 20 → 20th');
  await accepts('Evento martedì 27 in piazza.', 'Event on Tuesday 27th in the square.', 'en', 'martedì 27 → 27th');
  await rejects('Ci sono 27 eventi in piazza.', 'There are 27th events in the square.', 'en', 'una quantita\' non e\' un giorno');
  await accepts('Negli anni \'50 nacque la ditta.', 'Die Firma entstand in den 50er-Jahren.', 'de', 'anni \'50 → 50er');
  await accepts('Riguarda le zone 30 della città.', 'Es betrifft die 30er-Zonen der Stadt.', 'de', 'zone 30 → 30er-Zonen');
  await accepts('Dalle 8 alle 16-17 con pausa.', 'De 8h à 16h-17h avec pause.', 'fr', 'estremi di un intervallo di orari');
  await accepts('La 14ª sessione si apre.', 'Die 14. (ordentliche) Sitzung beginnt.', 'de', '14ª → 14. seguito da una parentesi');
});

test('un orario nella traduzione vale solo se il sorgente esprime un orario', async () => {
  await rejects('Sono 9 persone presenti.', 'There are 9 a.m. people present.', 'en', '9 → 9 a.m. (conteggio)');
  await rejects('Sono 12 persone presenti.', 'There are 12 p.m. people present.', 'en', '12 → 12 p.m. (conteggio)');
  await accepts('Inizio alle 9.', 'Starts at 9 a.m.', 'en', 'alle 9 → 9 a.m.');
  await accepts('Inizio ore 9:00.', 'Starts at 9 a.m.', 'en', 'ore 9:00 → 9 a.m.');
  await accepts('Pranzo alle 12.', 'Lunch at 12 p.m.', 'en', 'alle 12 → 12 p.m.');
  await accepts('Fine fino alle 21 circa.', 'Ends until about 9 p.m.', 'en', 'alle 21 → 9 p.m.');
  await rejects('Sono 9 persone presenti.', 'Il y a 9h personnes présentes.', 'fr', '9 → 9h (conteggio)');
  await accepts('Inizio alle 9.', 'Début à 9h.', 'fr', 'alle 9 → 9h');
  await rejects('Il prezzo è 16,30 franchi.', 'Le prix est de 16h30 francs.', 'fr', '16,30 → 16h30 (non un orario)');
  await accepts('Inizio alle 16.30.', 'Début à 16h30.', 'fr', 'alle 16.30 → 16h30');
  await accepts('Pubblicato ore 15.45.', 'Publié à 15 h 45.', 'fr', 'ore 15.45 → 15 h 45');
  await accepts('Orario: 6.00-20.00 al giorno.', 'Horaire : 6h00-20h00 par jour.', 'fr', 'una forma 6.00 e\' gia\' un orario');
});

test('le ore oltre 23 sono una durata: 25h vale 25 solo se il sorgente dice 25 ore', async () => {
  await rejects('Sono 25 persone presenti.', 'Il y a 25h personnes.', 'fr', '25 → 25h (caso della review)');
  await rejects('Sono 24 persone presenti.', 'Il y a 24h personnes.', 'fr', '24 → 24h');
  await accepts('Un turno di 25 ore.', 'Un service de 25h.', 'fr', '25 ore → 25h');
  await accepts('Un turno di 12 ore.', 'Un service de 12h.', 'fr', '12 ore → 12h');
});

test('anche decennio, valuta e percentuale seguono la regola del tipo', async () => {
  await rejects('Nel 1970 fu fondata la società.', 'The company was founded in the 1970s.', 'en', 'nel 1970 → 1970s');
  await accepts('Negli anni 1970 fu fondata.', 'It was founded in the 1970s.', 'en', 'anni 1970 → 1970s');
  await rejects('Costa CHF 5.', 'Coûte 5 euros.', 'fr', 'CHF 5 → 5 euros: un\'altra valuta');
  await accepts(
    'Costa 5 milioni al giorno.',
    'Coûte 5 millions de francs par jour.',
    'fr',
    'una valuta nominata per chiarezza resta ammessa (68 campi pubblicati la nominano)',
  );
  await accepts('Costa CHF 5.', 'Coûte 5 francs.', 'fr', 'CHF 5 → 5 francs');
  await rejects('Sono 38 persone.', '38 percent are persons.', 'en', '38 → 38 percent');
  await accepts('Il 38% è soddisfatto.', '38 percent are satisfied.', 'en', '38% → 38 percent');
});

test('il tipo scritto dalla FONTE va conservato: ore, decennio e meridiano non si riducono alla cifra nuda (rilievo review 05/12)', async () => {
  const hours = 'Un turno di 25 ore.';
  await rejects(hours, 'Un service de 25.', 'fr', '25 ore → 25 senza unita\'');
  await rejects(hours, 'Eine Schicht von 25.', 'de', '25 ore → 25 senza unita\'');
  await accepts(hours, 'Un service de 25 heures.', 'fr', '25 ore → 25 heures');
  await accepts(hours, 'Eine Schicht von 25 Stunden.', 'de', '25 ore → 25 Stunden');
  await accepts(hours, 'A shift of 25 hours.', 'en', '25 ore → 25 hours');
  await accepts(hours, 'Un service de 25h.', 'fr', '25 ore → 25h');

  const decade = 'Negli anni 1970 fu fondata la società.';
  await rejects(decade, 'La société a été fondée en 1970.', 'fr', 'anni 1970 → 1970');
  await rejects(decade, 'Die Gesellschaft wurde 1970 gegründet.', 'de', 'anni 1970 → 1970');
  await accepts(decade, 'La société a été fondée dans les années 1970.', 'fr', 'anni 1970 → années 1970');
  await accepts(decade, 'Die Gesellschaft wurde in den 1970er Jahren gegründet.', 'de', 'anni 1970 → 1970er Jahre');
  await accepts(decade, 'The company was founded in the 1970s.', 'en', 'anni 1970 → 1970s');

  const meridiem = 'L\'apertura è fissata per le 9 a.m. in piazza.';
  await rejects(meridiem, 'L\'ouverture est fixée pour 9 sur la place.', 'fr', '9 a.m. → 9 senza meridiano');
  await rejects(meridiem, 'The opening is set for 9 in the square.', 'en', '9 a.m. → 9 senza meridiano');
  await accepts(meridiem, 'L\'ouverture est fixée à 9 h sur la place.', 'fr', '9 a.m. → 9 h');
  await accepts(meridiem, 'Die Eröffnung ist um 9 Uhr auf dem Platz.', 'de', '9 a.m. → 9 Uhr');
  await accepts(meridiem, 'The opening is set for 9 a.m. in the square.', 'en', '9 a.m. → 9 a.m.');
});

test('il tipo della fonte conservato non indebolisce le cifre: +1 resta rigettato', async () => {
  await rejects('Un turno di 25 ore.', 'Un service de 26 heures.', 'fr', '25 ore → 26 heures');
  await rejects('Negli anni 1970 fu fondata.', 'Fondée dans les années 1971.', 'fr', 'anni 1970 → années 1971');
  await rejects('Inizio 9 a.m. in piazza.', 'Début à 10 h sur la place.', 'fr', '9 a.m. → 10 h');
});

test('le ore della fonte restano marcate anche se l\'unita\' e\' un composto tedesco o segue la descrizione', async () => {
  const source = 'Il capitolo sul traffico indica fino a 422.000 ore al giorno perse negli ingorghi.';
  await accepts(source, 'Das Verkehrskapitel weist auf bis zu 422.000 Staustunden pro Tag hin.', 'de', 'ore → Staustunden (composto)');
  await accepts(source, 'Die Zahl von bis zu 422.000 täglich in Staus verlorenen Stunden.', 'de', 'ore dopo la descrizione');
  await rejects(source, 'Das Verkehrskapitel weist auf bis zu 422.000 pro Tag hin.', 'de', 'ore sparite dal target');
});

test('«alle 9» non diventa un «9» nudo: il target deve avere una forma o un indizio orario (review 01:15Z, 1)', async () => {
  const source = 'Il negozio apre alle 9.';
  await rejects(source, 'Le magasin ouvre 9.', 'fr', 'alle 9 → 9 senza indizio');
  await rejects(source, 'Das Geschäft öffnet 9.', 'de', 'alle 9 → 9 senza indizio');
  await rejects(source, 'The shop opens 9.', 'en', 'alle 9 → 9 senza indizio');
  await accepts(source, 'Le magasin ouvre à 9 h.', 'fr', 'alle 9 → à 9 h');
  await accepts(source, 'Das Geschäft öffnet um 9 Uhr.', 'de', 'alle 9 → um 9 Uhr');
  await accepts(source, 'The shop opens at 9.', 'en', 'alle 9 → at 9');
  await accepts(source, 'The shop opens at 9:00.', 'en', 'alle 9 → at 9:00');
  await accepts(source, 'Le magasin ouvre à 9h.', 'fr', 'alle 9 → à 9h');
  await accepts('Il negozio apre ore 9:00.', 'The shop opens 9:00.', 'en', 'ore 9:00 → 9:00');
  await accepts('Aperto dalle 8 alle 18.', 'Open from 8 to 18.', 'en', 'estremi di un intervallo di orari');
  await accepts('L\'A2 è stata riaperta dalle 14.', 'The A2 was reopened as of 14.', 'en', 'dalle 14 → as of 14');
  await accepts('L\'A2 è stata riaperta dalle 14.', 'L\'A2 a été rouverte à partir de 14.', 'fr', 'dalle 14 → à partir de 14');
  await accepts('Chiuso dalle 20 alle 5 del giorno seguente.', 'Fermé de 20 à 5 le lendemain.', 'fr', 'dalle 20 alle 5 → de 20 à 5');
  await accepts('Il lavoro termina alle 5 del mattino.', 'The work ends at 5 in the morning.', 'en', 'alle 5 del mattino → 5 in the morning');
  await accepts('Il lavoro termina alle 5 del mattino.', 'The work is scheduled for 5 in the morning.', 'en', 'indizio dopo la cifra');
  await accepts('Crollo verso le 4 di notte.', 'Collapse around 4 at night.', 'en', 'verso le 4 → around 4');
  // Una quantita' dopo «alle» non e' un orario: nessun indizio richiesto.
  await accepts('Hanno partecipato alle 3 tavole rotonde.', 'Ils ont participé aux 3 tables rondes.', 'fr', 'alle 3 tavole = quantita\'');
  await rejects(source, 'Le magasin ouvre à 10 h.', 'fr', 'alle 9 → à 10 h');
});

test('le ore dichiarate prima del numero o nel resto della proposizione restano ore (review 01:15Z, 2)', async () => {
  await rejects('Durata in ore 25.', 'Durée : 25.', 'fr', 'in ore 25 → 25 senza unita\'');
  await rejects('Totale ore: 25.', 'Gesamt: 25.', 'de', 'ore: 25 → 25 senza unita\'');
  await accepts('Durata in ore 25.', 'Durée en heures : 25.', 'fr', 'in ore 25 → en heures : 25');
  await accepts('Totale ore: 25.', 'Gesamtstunden: 25.', 'de', 'ore: 25 → Gesamtstunden: 25');
  await accepts('Totale ore: 25.', 'Total hours: 25.', 'en', 'ore: 25 → hours: 25');
  const mixed = 'Hanno partecipato 25 persone in 3 ore.';
  await accepts(mixed, 'Il y a eu 25 personnes en 3 heures.', 'fr', '25 persone in 3 ore: le ore sono del 3');
  await rejects(mixed, 'Il y a eu 25 personnes en 3.', 'fr', 'le ore del 3 sono sparite');
  await rejects('Si contano 422.000 persone perse in ore di coda.', 'On compte 422.000 personnes perdues dans les files.', 'fr', 'ore nella proposizione, perse dal target');
  await accepts('Si contano 422.000 ore perse ogni giorno in coda.', 'On compte 422.000 heures perdues chaque jour dans les files.', 'fr', 'ore dopo il numero');
  // Un orario («ore 9:00», «il 25 aprile ore 9») non e' una durata.
  await accepts('Il 25 aprile ore 9:00 si apre.', 'Le 25 avril à 9:00 on ouvre.', 'fr', 'ore 9:00 non e\' una durata');
  await accepts('Costa 25 franchi all\'ora.', 'Cela coûte 25 francs par heure.', 'fr', 'tariffa oraria: niente ore');
});

test('GBP, JPY e CNY sono valute riconosciute: una valuta diversa e\' un conflitto (review 01:15Z, 3)', async () => {
  await rejects('Costa GBP 5.', 'Coûte EUR 5.', 'fr', 'GBP 5 → EUR 5');
  await rejects('Costa 5 sterline.', 'Es kostet 5 Euro.', 'de', '5 sterline → 5 Euro');
  await rejects('Costa £5.', 'It costs 5 euros.', 'en', '£5 → 5 euros');
  await rejects('Costa ¥500.', 'It costs 500 euros.', 'en', '¥500 → 500 euros');
  await rejects('Costa 500 yen.', 'Cela coûte 500 francs.', 'fr', '500 yen → 500 francs');
  await rejects('Costa CNY 500.', 'It costs USD 500.', 'en', 'CNY 500 → USD 500');
  await rejects('Costa CHF 5.', 'It costs £5.', 'en', 'CHF 5 → £5');
  await accepts('Costa £5.', 'It costs 5 pounds.', 'en', '£5 → 5 pounds');
  await accepts('Costa 5 sterline.', 'Es kostet 5 Pfund.', 'de', '5 sterline → 5 Pfund');
  await accepts('Costa GBP 5.', 'Coûte 5 livres sterling.', 'fr', 'GBP 5 → 5 livres sterling');
  await accepts('Costa ¥500.', 'It costs 500 yen.', 'en', '¥500 → 500 yen');
  await accepts('Costa CNY 500.', 'Coûte 500 yuan.', 'fr', 'CNY 500 → 500 yuan');
});
