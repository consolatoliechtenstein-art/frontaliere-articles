/**
 * numeric-contract-association-signal.test.mjs — i falsi rifiuti di
 * `numeric-association` e `numeric-values` misurati da NUM-M sulle traduzioni
 * pubblicate (PR concatenata alla #95).
 *
 * Dopo la #95 circa l'82% dei rifiuti numerici che restavano era FALSO. Le
 * quattro cause, una funzione ciascuna in `translateInChunks`:
 *
 * 1. SEQUENZA IDENTICA -> SEGNALE. Se fonte e traduzione hanno la STESSA
 *    sequenza di valori normalizzati, con la stessa firma di tipo in ogni
 *    posizione, il disaccordo delle parole-ancora non rifiuta: si registra
 *    `TRANSLATION_NUMBER_ASSOCIATION_SIGNAL reason=numeric-association-signal`.
 *    Una cifra cambiata, persa o aggiunta e una valuta cambiata restano
 *    rifiuti. LIMITE NOTO per scelta: «10 dipendenti e 5 sedi» -> «10 sites
 *    and 5 employees» passa (stessa sequenza, etichette scambiate).
 * 2. ORDINE PER CLASSE. Se la sequenza non e' identica si confronta l'ordine
 *    DENTRO ogni classe (anno, percentuale, ordinale, decennio, unita' di
 *    tempo, numero) e non per indice globale: «nel 2024 il 30%» -> «30% in
 *    2024» e' lecito, «30% e 40%» -> «40% and 30%» no. Due cifre con le stesse
 *    cifre che si incrociano non provano niente e si rigettano.
 * 3. ANNOTAZIONI. Elenco chiuso: il segno ordinale `°` davanti a un nome
 *    ordinale (pilastro, anno, anniversario, posto, piano, trimestre,
 *    scudetto, paese) puo' diventare una cifra semplice («3° pilastro» ->
 *    «pillar 3»); `12°` davanti ad altre parole resta un grado.
 * 4. IDENTIFICATIVI DI ATTO. `\\d{2}\\.\\d{3,4}` dopo un indizio chiuso
 *    (iniziativa, mozione, Geschaeft, objet, ...) e' un TOKEN e si confronta
 *    come stringa identica, non come decimale.
 *
 * COME GIRA. Stessa tecnica di numeric-contract-symmetric-signature.test.mjs.
 * Tutti gli esempi sono inventati.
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
async function validated(source, translated, locale, lines = null) {
  const original = console.error;
  console.error = lines ? (message) => lines.push(String(message)) : () => {};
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
    return await translateInChunks(source, 'body1', (chunk) => chunk, 'test-association-signal', locale);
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




const SIGNAL = 'TRANSLATION_NUMBER_ASSOCIATION_SIGNAL';

test('1. sequenza identica con ancore diverse: passa e registra il segnale', async () => {
  const lines = [];
  const source = 'Alfa ha 40 posti. La proposta di Beta prevede 12 aule. Il Comune conferma.';
  const target = 'Beta a 40 places. La proposition d’Alfa prévoit 12 salles. La commune confirme.';
  assert.equal(await validated(source, target, 'fr', lines), target);
  assert.ok(lines.some((line) => line.startsWith(SIGNAL) && line.includes('reason=numeric-association-signal')),
    'segnale assente nel log');
  assert.ok(!lines.some((line) => line.startsWith('TRANSLATION_NUMBER_ASSOCIATION ')), 'nessun rifiuto di associazione');
  await accepts(
    'Per i prezzi tra 800 e 1200 CHF al mese chiedere ad Alfa.',
    'Für Preise zwischen 800 und 1200 CHF pro Monat, Gebiet Alfa, fragen Sie bei Alfa nach.',
    'de',
    'un\'ancora in piu\' nella finestra del numero non e\' una cifra diversa',
  );
});

test('1. limite noto per scelta: «10 dipendenti e 5 sedi» -> «10 sites and 5 employees» passa', async () => {
  await accepts(
    'Ci sono 10 dipendenti e 5 sedi.',
    'There are 10 sites and 5 employees.',
    'en',
    'stessa sequenza (10, 5): le etichette scambiate non sono piu\' un rifiuto',
  );
});

test('1. cifra cambiata, persa o aggiunta e valuta cambiata restano rifiuti con le stesse ancore', async () => {
  const source = 'Alfa ha 10 posti. Beta ha 5 aule. Il Comune conferma.';
  await accepts(source, 'Alfa a 10 places. Beta a 5 salles. La commune confirme.', 'fr', 'controllo positivo');
  await rejects(source, 'Alfa a 10 places. Beta a 6 salles. La commune confirme.', 'fr', 'cifra cambiata');
  await rejects(source, 'Alfa a 10 places. Beta a des salles. La commune confirme.', 'fr', 'cifra persa');
  await rejects(source, 'Alfa a 10 places. Beta a 5 salles et 3 bureaux. La commune confirme.', 'fr', 'cifra aggiunta');
  await rejects('Alfa costa CHF 10. Beta costa CHF 5.', 'Alfa coûte EUR 10. Beta coûte CHF 5.', 'fr', 'valuta cambiata');
});

test('2. riordino fra classi diverse: l\'anno prima o dopo la cifra e\' lecito', async () => {
  await accepts(
    'Nel 2024 il 30% dei posti è stato assegnato.',
    '30% of the places were assigned in 2024.',
    'en',
    '«nel 2024 il 30%» -> «30% in 2024»',
  );
  await accepts(
    'Per il 2027 sono previsti circa CHF 70 milioni.',
    'CHF 70 million are planned in 2027.',
    'en',
    'anno e importo',
  );
  await accepts(
    'Nel 2022 i salari sono scesi del 15%.',
    'Die Löhne sind um 15 % im Jahr 2022 gesunken.',
    'de',
    'anno e percentuale in tedesco',
  );
});

test('2. riordino dentro la stessa classe: rifiutato', async () => {
  await rejects('Il 30% e il 40% dei posti sono liberi.', '40% and 30% of the places are free.', 'en', '«30% e 40%» -> «40% and 30%»');
  await accepts('Il 30% e il 40% dei posti sono liberi.', '30% and 40% of the places are free.', 'en', 'stesso ordine');
  await rejects('Ci sono 12 posti e 5 aule.', 'There are 5 places and 12 classrooms.', 'en', 'due numeri semplici scambiati');
  await rejects(
    'Il 30% dei posti è occupato nel 2024 e il 40% nel 2025.',
    'In 2025, 40% of the places are occupied and 30% in 2024.',
    'en',
    'le percentuali si scambiano anche se gli anni si spostano',
  );
});

test('2. un cambio di classe o di cifra con riordino resta rifiutato', async () => {
  await rejects('Nel 2024 il 30% dei posti è libero.', '31% of the places are free in 2024.', 'en', 'cifra cambiata e riordinata');
  await rejects('Nel 2024 il 30% dei posti è libero.', '2024% of the places are free in 30.', 'en', 'anno e percentuale scambiati di tipo');
  await rejects('Il 7° anno ha 7 premi.', 'The 7 year has 7th prizes.', 'en', 'cifre uguali che si incrociano non provano niente');
});

test('2. la valuta di un importo spostato resta la stessa', async () => {
  await accepts('Nel 2024 costa CHF 50.', 'It costs CHF 50 in 2024.', 'en', 'riordino con la stessa valuta');
  await rejects('Nel 2024 costa CHF 50.', 'It costs EUR 50 in 2024.', 'en', 'riordino con un\'altra valuta');
});

test('3. annotazione: «3° pilastro» -> «pillar 3», ma «12°» altrove resta un grado', async () => {
  await accepts('Il 3° pilastro aiuta il risparmio.', 'The pillar 3 helps saving.', 'en', '3° pilastro -> pillar 3');
  await accepts('Il 3° pilastro aiuta il risparmio.', 'Die 3. Säule hilft beim Sparen.', 'de', '3° pilastro -> 3. Säule');
  await accepts('Il 3° pilastro aiuta il risparmio.', 'The 3rd pillar helps saving.', 'en', '3° pilastro -> 3rd pillar');
  await accepts('Il 21° anno di età è la soglia.', 'La 21e année d\'âge est le seuil.', 'fr', '21° anno -> 21e année');
  await rejects('Il 21° anno di età è la soglia.', 'Le seuil est l\'âge de 21 ans.', 'fr', '21 ans e\' una quantita\', non un ordinale');
  await rejects('Fuori ci sono 12° dopo la pioggia.', 'Outside it is 12 after the rain.', 'en', 'un grado non e\' un ordinale');
  await rejects('Il 3° pilastro aiuta il risparmio.', 'The pillar 4 helps saving.', 'en', 'cifra cambiata');
  await accepts('Il 3° pilastro aiuta il risparmio.', 'Le pilier 3 aide l\'épargne.', 'fr', '3° pilastro -> pilier 3');
  await accepts('Il 3° pilastro aiuta il risparmio.', 'Die Säule 3 hilft beim Sparen.', 'de', '3° pilastro -> Säule 3');
  await rejects('Il 3° pilastro aiuta il risparmio.', 'The 3 pillars help saving.', 'en', '3 pillars e\' una quantita\' (rilievo della review)');
  await rejects('Il 3° pilastro aiuta il risparmio.', 'Die 3 Säulen helfen beim Sparen.', 'de', '3 Säulen e\' una quantita\'');
  await rejects('Il 3° pilastro aiuta il risparmio.', 'Les 3 piliers aident l\'épargne.', 'fr', '3 piliers e\' una quantita\'');
  await accepts('Il 3° pilastro aiuta il risparmio.', 'Die Sa\u0308ule 3 hilft beim Sparen.', 'de', 'nome ordinale con forma decomposta (NFD)');
  await rejects('Il 3° pilastro aiuta il risparmio.', 'Die 3 Sa\u0308ulen helfen beim Sparen.', 'de', 'plurale decomposto: quantita\'');
});

test('4. identificativi di atto: «iniziativa 25.403» e\' un token', async () => {
  await accepts('L\'iniziativa 25.403 è stata depositata.', 'Initiative 25.403 was filed.', 'en', 'iniziativa 25.403 -> initiative 25.403');
  await accepts('La mozione 24.123 è stata respinta.', 'Die Motion 24.123 wurde abgelehnt.', 'de', 'mozione -> Motion');
  await accepts('Si veda AP 24.123 del Consiglio.', 'See AP 24.123 of the Council.', 'en', 'AP 24.123');
  await accepts('Il Geschäft 25.403 è in agenda.', 'L\'objet 25.403 est à l\'ordre du jour.', 'fr', 'Geschäft -> objet');
  await rejects('L\'iniziativa 25.403 è stata depositata.', 'Initiative 25,403 was filed.', 'en', '«25,403» e\' un altro numero');
  await rejects('L\'iniziativa 25.403 è stata depositata.', 'Initiative 25.404 was filed.', 'en', 'un altro identificativo');
});

test('4. un importo dopo un indizio generico non e\' un identificativo (rilievo della review)', async () => {
  await rejects('L\'oggetto costava 25.403 franchi.', 'The object cost 25.403 francs.', 'en', 'una parola qualsiasi fra indizio e cifra: resta un numero (it 25403, en 25.403)');
  await rejects('L\'oggetto costava 25.403 franchi.', 'Object costs 25.403 francs.', 'en', 'indizio inglese senza qualificatore');
  await accepts('L\'oggetto costava 25.403 franchi.', 'The object cost 25,403 francs.', 'en', 'it 25.403 = en 25,403 come numero');
  await rejects('Iniziativa 25.403 franchi.', 'Initiative 25.403 francs.', 'en', 'un importo con valuta non e\' un identificativo');
  await accepts('Il Geschäft Nr. 24.3946 è in agenda.', 'Business No. 24.3946 is on the agenda.', 'en', 'Geschäft Nr. 24.3946');
  // La valuta accanto e' quella del parser valuta (parentesi, punteggiatura, codici, simboli): un importo non e' mai un identificativo.
  for (const [it, en] of [
    ['L\'oggetto 25.403 (CHF) è noto.', 'The object 25.403 (CHF) is known.'],
    ['L\'oggetto CHF (25.403) è noto.', 'The object CHF (25.403) is known.'],
    ['L\'oggetto 25.403 CHF è noto.', 'The object 25.403 CHF is known.'],
    ['L\'oggetto 25.403 fr. è noto.', 'The object 25.403 fr. is known.'],
    ['L\'oggetto 25.403 € è noto.', 'The object 25.403 € is known.'],
    ['L\'oggetto 25.403 milioni è noto.', 'The object 25.403 million is known.'],
  ]) await rejects(it, en, 'en', `importo con valuta accanto: ${en}`);
  await accepts('L\'oggetto 25.403 (CHF) è noto.', 'The object 25,403 (CHF) is known.', 'en', 'it 25.403 = en 25,403 come importo');
  await accepts('L\'objet 22.047 è in agenda.', 'Objet 22.047 est à l\'ordre du jour.', 'fr', 'objet 22.047');
  await accepts('Si veda l\'iniziativa parlamentare 25.403.', 'See parliamentary initiative 25.403.', 'en', 'qualificatore dell\'elenco chiuso');
});

test('2. la classe anno richiede una prova di contesto (rilievo della review)', async () => {
  await rejects('Ci sono 2.024 voti e 30 posti.', 'There are 30 votes and 2,024 positions.', 'en', '2.024 con separatore e\' un conteggio, non un anno');
  await rejects('Ci sono 2024 voti e 30 posti.', 'There are 30 votes and 2024 positions.', 'en', '2024 senza indizio di anno e\' un numero generico');
  await accepts('Ci sono 2.024 voti e 30 posti.', 'There are 2,024 votes and 30 positions.', 'en', 'stesso ordine');
  await accepts('Nel 2024 il 30% dei posti è libero.', '30% of the places are free in 2024.', 'en', 'nel 2024 resta un anno');
  // La prova e' per occorrenza, non per valore: un indizio solo nel target non fa di un conteggio un anno.
  await rejects('Ci sono 2024 dipendenti e il 30% è part time.', 'The 30% are part time in 2024 and there are employees.', 'en', 'cifra nuda nella fonte, indizio solo nel target');
  await rejects('Ci sono 2024 dipendenti, il 30% è part time.', 'The 30% are part time, there are employees in 2024.', 'en', 'stesso caso con altra frase');
  await accepts('Nel 2024 il 30% è part time.', '30% are part time in 2024.', 'en', 'indizio in entrambi i testi');
  await accepts('Il pacchetto del 2024 vale il 30%.', 'The 30% is worth the 2024 package.', 'en', 'indizio solo nella fonte: il target eredita l\'anno');
  await accepts('Dal 2024 al 2026 il 30% sale.', 'The 30% rises from 2024 to 2026.', 'en', 'intervallo di anni');
  await accepts('Il pacchetto del 2024 vale il 30% del totale.', 'The 30% of the total is worth the 2024 package.', 'en', 'la prova dell\'anno basta su un solo lato');
  await accepts('Il simulatore 3° pilastro conta il 30% del totale.', 'Der Säule-3-Simulator zählt 30% des Totals.', 'de', 'Säule-3 composto');
});

test('4. senza indizio un `25.403` resta un numero con il suo separatore', async () => {
  await accepts('Servono 25.403 franchi.', 'It takes 25,403 francs.', 'en', 'it 25.403 = en 25,403');
  await rejects('Servono 25.403 franchi.', 'It takes 25.403 francs.', 'en', 'en 25.403 e\' un decimale');
  await accepts('Costa oggetto 25.000 franchi.', 'It costs object 25,000 francs.', 'en', 'un importo tondo (.000) non e\' un identificativo: resta un numero');
});

test('review 09:29Z: il riordino per classe non copre lo scambio di etichette identiche (exact false resta un rifiuto)', async () => {
  // Anno e percentuale scambiano posto E le etichette identiche nei due testi si scambiano i valori: inversione semantica.
  await rejects(
    'Alpha 2024; Beta 30%.',
    'Alpha 30%; Beta 2024.',
    'en',
    'Alpha/Beta scambiano anno e percentuale',
  );
  // Lo stesso riordino fra classi, senza etichette identiche scambiate, resta lecito.
  await accepts('Nel 2024 il 30% dei posti è occupato.', '30% of the places are occupied in 2024.', 'en', 'riordino lecito fra classi');
});

// ── PR #189, review su a71c447 + NUM189-BRIEF ────────────────────────────────

test('review a71c447 #1: «per» non prova un anno, quindi «per 2024 famiglie» non si scambia con «30 imprese»', async () => {
  await rejects(
    'Un contributo per 2024 famiglie e 30 imprese.',
    'A contribution for 30 households and 2024 businesses.',
    'en',
    'il conteggio 2024 non e\' un anno: lo scambio con 30 cambia l\'associazione',
  );
  await accepts(
    'Nel 2024 il 30% dei posti è stato assegnato.',
    '30% of the places were assigned in 2024.',
    'en',
    'controllo positivo: con «nel» e\' un anno',
  );
});

test('review a71c447 #2: la normalizzazione ordinale non rompe le associazioni (stesso span)', async () => {
  const lines = [];
  const source = 'Alfa 3° trimestre chiude in positivo.';
  const translated = 'Alfa trimestre 3 chiude in positivo.';
  assert.equal(await validated(source, translated, 'it', lines), translated);
  assert.ok(!lines.some((line) => line.startsWith(SIGNAL)), 'l’ordinale normalizzato non deve produrre un segnale di associazione');
  await rejects(
    'Il 3° trimestre chiude in positivo.',
    'Il trimestre 4 chiude in positivo.',
    'it',
    'cifra cambiata dopo la normalizzazione',
  );
});

for (const cue of ['su', 'tra', 'fra']) {
  test(`review #189: «${cue} 2024 famiglie» resta un conteggio e non si scambia con «30 imprese»`, async () => {
    await rejects(
      `Il sondaggio ${cue} 2024 famiglie e 30 imprese è finito.`,
      'The survey covered 30 households and 2024 businesses.',
      'en',
      'i conteggi scambiati devono restare nella stessa classe',
    );
  });
}

test('review #189: «nel 2024» e gli intervalli fra anni consentono il riordino per classe', async () => {
  await accepts(
    'Nel 2024 il 30% dei posti è stato assegnato.',
    '30% of the places were assigned in 2024.',
    'en',
    '«nel 2024» prova un anno',
  );
  await accepts(
    'Tra 2024 e 2026 il 30% dei posti viene assegnato.',
    '30% of the places are assigned between 2024 and 2026.',
    'en',
    'i due estremi provano un intervallo',
  );
});

test('NUM189 #1: una valuta tra parentesi lega l\'importo alla sua occorrenza', async () => {
  await accepts('Costa 75 000 (CHF) al mese.', 'It costs 75,000 (CHF) per month.', 'en', 'stessa valuta con parentesi');
  await rejects('Costa 75 000 (CHF) al mese.', 'It costs 75,000 (EUR) per month.', 'en', 'valuta cambiata tra parentesi');
  await rejects('Costa 75 000 (CHF) al mese.', 'It costs 75.000 (CHF) per month.', 'en', 'importo letto con altro separatore');
  await rejects('L\'oggetto 25.403 (CHF) costa poco.', 'The object 25.403 (CHF) costs little.', 'en', 'importo dopo cue generico con valuta tra parentesi non e\' un identificativo');
  await rejects('Il 2024 (CHF) costa 5 e la sede 50 (CHF).', 'The 2024 (EUR) costs 5 and the site 50 (CHF).', 'en', 'valuta cambiata su un\'occorrenza tra due uguali in forma');
});

test('NUM189 #2: la prova di anno e\' per occorrenza, non per cifre (duplicati avversari)', async () => {
  await rejects(
    '2024 dipendenti lavorano qui e nel 2024 il 30% è assunto.',
    'In 2024 30% are hired and 2024 employees work here.',
    'en',
    'il conteggio non diventa anno per il cue dell\'altra occorrenza',
  );
  await rejects(
    'Nel 2024, 2024 dipendenti hanno il 30% dei posti.',
    '30% of the places go to 2024 employees, the 2024 plan.',
    'en',
    'due occorrenze con prova diversa: la prova di una non passa all\'altra (allineamento ambiguo)',
  );
  await accepts(
    'Nel 2024 e nel 2024 il 30% dei posti.',
    '30% of the places in 2024 and in 2024.',
    'en',
    'tutte le occorrenze con prova propria restano anni',
  );
  await accepts(
    'Nel 2024 il 30% dei posti è stato assegnato.',
    '30% of the places were assigned in 2024.',
    'en',
    'controllo positivo',
  );
});
