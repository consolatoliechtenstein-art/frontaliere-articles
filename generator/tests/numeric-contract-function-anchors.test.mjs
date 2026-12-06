/**
 * numeric-contract-function-anchors.test.mjs — una parola funzionale scritta
 * con la maiuscola a inizio frase («La», «Il», «Le», «In», «Die», «The»...)
 * non e' un'ancora del contratto di associazione numerica (#1875).
 *
 * COSA SUCCEDEVA. Le ancore sono le parole con la maiuscola che sopravvivono
 * sia nel sorgente sia nella traduzione. «La» apre una frase in italiano e in
 * francese, «In» in italiano e in inglese: la stessa parola compariva nei due
 * testi per caso e diventava una prova di appartenenza. Una frase tradotta con
 * un'altra apertura («Le plafond...» per «La commissione...») era rigettata
 * come numero associato a un'altra ancora. Nel replay dei 635 articoli
 * cantonali pubblicati erano circa un terzo dei rigetti di associazione
 * rimasti (139 su 404).
 *
 * COSA NON CAMBIA. Un nome proprio, un termine tenuto nella lingua di arrivo o
 * un codice come CHF resta un'ancora: un numero associato a un'altra ancora di
 * contenuto, o una cifra diversa, restano rigettati (controcasi qui sotto).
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


test('le parole funzionali a inizio frase non sono ancore (La/La, In/In)', async () => {
  await accepts(
    'La commissione ha fissato il tetto a 40 posti. La proposta del Comune di Alfa prevede 12 aule.',
    'Le plafond fixé par la commission est de 40 places. La proposition de la commune d’Alfa prévoit 12 salles.',
    'fr',
    '«La» apre una frase in entrambi i testi ma non prova niente',
  );
  await accepts(
    'In Ticino il tetto è di 40 posti. In Alfa la proposta prevede 12 aule. Alfa resta al centro.',
    'The cap in Ticino is 40 places. In Alfa the proposal provides for 12 classrooms. Alfa remains central.',
    'en',
    '«In» apre una frase in entrambi i testi ma non prova niente',
  );
  await accepts(
    'L’ufficio Alfa registra 40 posti. L’Aia ospita 12 aule. Alfa conferma.',
    'Le bureau Alfa enregistre 40 places. La Haye accueille 12 salles. Alfa confirme.',
    'fr',
    'l\'articolo elisio non e\' un\'ancora',
  );
});

test('un nome proprio scambiato con la STESSA sequenza di cifre e\' un segnale, non un rigetto (limite noto)', async () => {
  // Prima della PR concatenata sulle ancore (NUM-6) questi due casi erano
  // rigettati dal confronto delle ancore. Con la sequenza dei valori identica
  // e la stessa firma di tipo in ogni posizione il disaccordo delle parole
  // ancora e' solo un segnale (TRANSLATION_NUMBER_ASSOCIATION_SIGNAL): misurato
  // sulle traduzioni pubblicate era un falso allarme 14 volte su 14. Resta un
  // limite noto: lo scambio dei nomi non viene piu' fermato dal contratto
  // numerico. Una cifra cambiata, persa o aggiunta e una valuta cambiata
  // restano rigettate (test sotto).
  await accepts(
    'Alfa ha 40 posti. La proposta di Beta prevede 12 aule. Il Comune conferma.',
    'Beta a 40 places. La proposition d’Alfa prévoit 12 salles. La commune confirme.',
    'fr',
    'Alfa e Beta scambiate fra le due cifre: segnale, limite noto',
  );
  await accepts(
    'In Alfa il tetto è di 40 posti. In Beta la proposta prevede 12 aule.',
    'In Beta the cap is 40 places. In Alfa the proposal provides for 12 classrooms.',
    'en',
    'stesse aperture «In», ancore Alfa/Beta scambiate: segnale, limite noto',
  );
});

test('le cifre restano vincolanti anche senza ancore funzionali', async () => {
  const source = 'La commissione ha fissato il tetto a 40 posti. La proposta del Comune di Alfa prevede 12 aule.';
  await rejects(
    source,
    'Le plafond fixé par la commission est de 12 places. La proposition de la commune d’Alfa prévoit 40 salles.',
    'fr',
    'cifre scambiate',
  );
  await rejects(
    source,
    'Le plafond fixé par la commission est de 41 places. La proposition de la commune d’Alfa prévoit 12 salles.',
    'fr',
    'cifra cambiata',
  );
});
