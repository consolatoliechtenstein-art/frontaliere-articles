/**
 * numeric-contract-format-variants.test.mjs — il contratto numerico della
 * traduzione (#1875) non deve rigettare una traduzione per il solo FORMATO di
 * un numero, ma deve continuare a rigettare un numero diverso.
 *
 * COSA SI MISURAVA. Le run di generazione cantonale del 04-05/12 avevano 386
 * `TRANSLATION_BODY_REJECT` (72% `numeric-association`, 20% `numeric-values`) e
 * 12 cantoni con bozze ferme in traduzione. Rieseguendo il validatore VERO sui
 * 635 articoli cantonali pubblicati (IT -> en/de/fr) comparivano varianti di
 * formato che la regola leggeva come numeri diversi: «38 Prozent» contro
 * «38%», «1970er» contro «1970», «15h45» e «3:45 p.m.» contro «15.45», «13.»
 * contro «13ª», «Juli» (assente dal lessico dei mesi), «tra il 2 e il 6
 * novembre» contro «zwischen dem 2. und 6. November», un `CHF` reso «francs»
 * o «Franken», e una virgola dopo un'apertura temporale
 * («À partir du 1er janvier 2027,», «In 2025,», «On Sunday, October 25,
 * 2026,») che tagliava la data dalle ancore della sua frase.
 *
 * COSA NON CAMBIA. Ogni caso ha il suo controcaso: una cifra diversa, due
 * importi scambiati, un'unita' persa (`%`), una valuta diversa, un'ora
 * spostata, un giorno diverso restano rigettati. In particolare «12°» →
 * «12.» resta rigettato (un grado non e' un ordinale), come asserisce
 * pending-body-second-lane.test.mjs.
 *
 * COME GIRA. Stessa tecnica di pending-body-second-lane.test.mjs: la funzione
 * `translateInChunks` e' ritagliata VERBATIM da create-article.mjs (non
 * importabile dalle gate del generatore) ed eseguita con `new Function`.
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

test('percentuale scritta in lettere: stessa unita\' di «%», ma cifra e unita\' restano vincolanti', async () => {
  const source = 'Il 38% degli intervistati è soddisfatto.';
  await accepts(source, 'Von den Befragten sind 38 Prozent zufrieden.', 'de', 'Prozent = %');
  await accepts(source, 'Selon l’enquête, 38 pour cent des personnes sont satisfaites.', 'fr', 'pour cent = %');
  await accepts(source, 'Of those surveyed, 38 per cent are satisfied.', 'en', 'per cent = %');
  await accepts(source, 'Of those surveyed, 38 percent are satisfied.', 'en', 'percent = %');
  await accepts(
    'Il 38 per cento degli intervistati è soddisfatto.',
    'Of those surveyed, 38% are satisfied.',
    'en',
    '«per cento» nel sorgente = %',
  );
  await accepts(
    'La quota sale di 3 punti percentuali.',
    'Der Anteil steigt um 3 Prozentpunkte.',
    'de',
    'i punti percentuali non sono una percentuale',
  );
  await rejects(source, 'Von den Befragten sind 39 Prozent zufrieden.', 'de', 'una cifra diversa resta rigettata');
  await rejects(source, 'Von den Befragten sind 38 zufrieden.', 'de', 'l\'unita\' % persa resta rigettata');
});

test('decennio: «anni 1970» = «1970er-Jahre»/«1970s», ma il decennio non si inventa', async () => {
  const source = 'L’uso risale dagli anni 1970.';
  await accepts(source, 'Die Verwendung reicht bis in die 1970er-Jahre zurück.', 'de', '1970er = 1970');
  await accepts(source, 'Its use dates back to the 1970s.', 'en', '1970s = 1970');
  await rejects(source, 'Die Verwendung reicht bis in die 1971er-Jahre zurück.', 'de', 'un decennio diverso');
  await rejects(
    'L’uso risale agli anni Sessanta.',
    'Die Verwendung reicht bis in die 1960er-Jahre zurück.',
    'de',
    'un decennio che il sorgente non scrive in cifre resta una cifra aggiunta (come prima)',
  );
  await accepts(
    'L’uso risale agli anni Sessanta.',
    'Its use dates back to the 1960s.',
    'en',
    '«1960s» senza cifre nel sorgente resta ignorato, come prima dell\'introduzione del suffisso',
  );
});

test('ore: «15.45» = «15h45» = «3:45 p.m.», «21» = «9 p.m.»; un\'ora diversa no', async () => {
  await accepts(
    'La chiusura inizia alle 21 e finisce alle 15.45.',
    'La fermeture commence à 21h et se termine à 15h45.',
    'fr',
    '21h e 15h45',
  );
  await accepts('La fine è fissata alle 17.00.', 'La fin est fixée à 17 h 00.', 'fr', '17 h 00');
  await accepts('Il servizio è stato aggiornato alle 16:30.', 'Le service a été mis à jour à 16h30.', 'fr', '16:30');
  await accepts(
    'Il disagio dovrebbe durare fino alle 21 circa.',
    'The disruption is expected to last until about 9 p.m.',
    'en',
    '21 = 9 p.m.',
  );
  await accepts('L’evento inizia alle 19.30.', 'The event starts at 7:30 p.m.', 'en', '19.30 = 7:30 p.m.');
  await rejects(
    'Il disagio dovrebbe durare fino alle 21 circa.',
    'The disruption is expected to last until about 8 p.m.',
    'en',
    '8 p.m. non e\' le 21',
  );
  await rejects(
    'Il servizio è stato aggiornato alle 16:30.',
    'Le service a été mis à jour à 16h31.',
    'fr',
    'un minuto diverso',
  );
});

test('ordinale femminile «ª» e suffissi ordinali: solo le cifre contano; un grado non e\' un ordinale', async () => {
  const source = 'La 13ª rendita AVS viene pagata a dicembre.';
  await accepts(source, 'Die 13. AHV-Rente wird im Dezember ausgezahlt.', 'de', '13ª = 13.');
  await accepts(source, 'The 13th AVS pension is paid in December.', 'en', '13ª = 13th');
  await accepts(source, 'La 13e rente AVS est versée en décembre.', 'fr', '13ª = 13e');
  await rejects(source, 'Die 14. AHV-Rente wird im Dezember ausgezahlt.', 'de', 'un\'altra cifra');
  await accepts(
    'Gli alunni di 7ª e 8ª classe partecipano.',
    'Les élèves de 7ème et 8ème années participent.',
    'fr',
    '«7ème» e\' una cifra con suffisso ordinale',
  );
  await accepts(
    'La 7ª classe e l’8ª classe partecipano.',
    'Les 7e et 8e classes participent.',
    'fr',
    'un ordinale senza mese non e\' una data (niente localized-calendar)',
  );
  await rejects(
    'Temperatura misurata a 12° dopo altre parole.',
    'Temperatur gemessen bei 12. nach anderen Wörtern.',
    'de',
    'il punto ordinale non allenta una misura in gradi',
  );
});

test('«Juli» e\' un mese: la data ordinale tedesca di luglio resta una data verificata', async () => {
  const source = 'Fino al 2 luglio 2026 compreso.';
  await accepts(source, 'Bis zum 2. Juli 2026 einschliesslich.', 'de', '2. Juli 2026');
  await rejects(source, 'Bis zum 3. Juli 2026 einschliesslich.', 'de', 'un altro giorno di luglio');
});

test('intervalli di date con articolo o giorno della settimana tra gli estremi', async () => {
  const source = 'Tra il 2 e il 6 novembre la strada resta chiusa.';
  await accepts(source, 'Zwischen dem 2. und 6. November bleibt die Strasse gesperrt.', 'de', 'tra il 2 e il 6');
  await rejects(source, 'Zwischen dem 2. und 7. November bleibt die Strasse gesperrt.', 'de', 'un altro estremo');
  const weekdays = 'La chiusura vale da lunedì 26 a venerdì 30 ottobre 2026.';
  await accepts(weekdays, 'La fermeture vaut du lundi 26 au vendredi 30 octobre 2026.', 'fr', 'da lunedì 26 a venerdì 30');
  await rejects(weekdays, 'La fermeture vaut du lundi 26 au vendredi 31 octobre 2026.', 'fr', 'un altro estremo');
  await accepts(
    'La finestra va da mercoledì alle 21 fino a giovedì 8 ottobre alle 18.',
    'The window runs from Wednesday at 21 to Thursday, October 8 at 18.',
    'en',
    'un\'ora seguita da «fino a» non diventa il primo estremo di un intervallo di date',
  );
});

test('valuta: «CHF» = «francs»/«Franken»/«Fr.», ma un\'altra valuta o importi scambiati no', async () => {
  const source = 'Il Comune Alfa ha speso CHF 5 milioni per la strada. Il Canton Beta ha speso CHF 7 milioni per la ferrovia.';
  await accepts(
    source,
    'La commune Alfa a dépensé 5 millions de francs pour la route. Le canton Beta a dépensé CHF 7 millions pour la voie ferrée.',
    'fr',
    'francs',
  );
  await accepts(
    source,
    'Die Gemeinde Alfa gab 5 Millionen Franken für die Strasse aus. Der Kanton Beta gab CHF 7 Millionen für die Bahn aus.',
    'de',
    'Franken',
  );
  await rejects(
    source,
    'La commune Alfa a dépensé 7 millions de francs pour la route. Le canton Beta a dépensé CHF 5 millions pour la voie ferrée.',
    'fr',
    'importi scambiati',
  );
  await rejects(
    source,
    'La commune Alfa a dépensé 5 millions d’euros pour la route. Le canton Beta a dépensé CHF 7 millions pour la voie ferrée.',
    'fr',
    'una valuta diversa',
  );
});

test('virgola dopo un\'apertura temporale: punteggiatura, non un nuovo fatto', async () => {
  const amsa = 'Nel 2025 AMSA ha trasportato circa 3 milioni di passeggeri. AMSA gestisce 12 linee urbane.';
  await accepts(amsa, 'In 2025, AMSA carried about 3 million passengers. AMSA operates 12 urban lines.', 'en', 'In 2025,');
  await rejects(
    amsa,
    'In 2025, AMSA carried about 12 million passengers. AMSA operates 3 urban lines.',
    'en',
    'cifre scambiate',
  );
  await accepts(
    'Dal 1° gennaio 2027 il salario minimo di Basilea sale a CHF 22,50. Basilea resta sopra la media.',
    'À partir du 1er janvier 2027, le salaire minimum de Basilea passe à CHF 22,50. Basilea reste au-dessus de la moyenne.',
    'fr',
    'À partir du 1er janvier 2027,',
  );
});

test('il punto ordinale di una data tedesca non chiude la frase', async () => {
  const source = 'Mercoledì 28 ottobre Wil ha presentato la richiesta di esame urgente. Wil prevede 30 posti.';
  await accepts(
    source,
    'Am Mittwoch, dem 28. Oktober, hat Wil den Antrag auf dringende Prüfung eingereicht. Wil sieht 30 Plätze vor.',
    'de',
    '28. Oktober',
  );
  await rejects(
    source,
    'Am Mittwoch, dem 29. Oktober, hat Wil den Antrag auf dringende Prüfung eingereicht. Wil sieht 30 Plätze vor.',
    'de',
    'un altro giorno',
  );
  await accepts(
    'La data di riferimento è il 30 giugno. Il Comune Alfa registra 12 casi.',
    'The reference date is June 30. The municipality Alfa records 12 cases.',
    'en',
    '«June 30.» chiude la frase: il punto non e\' ordinale',
  );
});

test('virgole dentro la data: dopo il giorno della settimana e tra giorno e anno', async () => {
  await accepts(
    'Domenica 25 ottobre 2026 Luterbach chiude 4 strade. Luterbach ha 9 incroci.',
    'On Sunday, October 25, 2026, Luterbach closes 4 roads. Luterbach has 9 junctions.',
    'en',
    'On Sunday, October 25, 2026,',
  );
  await accepts(
    '- Incidente a Schleitheim domenica 18 ottobre 2026\n- Il motociclista di 61 anni è rimasto ferito\n- Schleitheim chiusa per 1 ora',
    '- Incident in Schleitheim on Sunday, October 18, 2026\n- 61-year-old scooter rider injured\n- Schleitheim closed for 1 hour',
    'en',
    'Sunday, October 18, 2026 in un elenco',
  );
  await rejects(
    'Domenica 25 ottobre 2026 Luterbach chiude 4 strade. Luterbach ha 9 incroci.',
    'On Sunday, October 26, 2026, Luterbach closes 4 roads. Luterbach has 9 junctions.',
    'en',
    'un altro giorno',
  );
});
