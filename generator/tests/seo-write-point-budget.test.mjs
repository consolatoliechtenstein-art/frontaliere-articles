/**
 * Il punto di scrittura dell'entry `content/seo/**` (`modifySeoService`) deve
 * rifiutare di scrivere una description/ogDescription oltre il budget, anche
 * quando il valore non e' passato dai cap a monte (`optimizeSeoMetadata`,
 * `clampSeoDescriptions`).
 *
 * Incidente: `blog-sondaggio-preoccupazioni-impiego` (commit 4032b50921,
 * 2026-11-28) e' stato scritto con una ogDescription di 306 caratteri contro un
 * massimo di 250 e ha reso rosso `seo-description-cap` su main.
 *
 * Come in `seo-description-cap.test.mjs`, la funzione pura e' estratta dal
 * sorgente e valutata in sandbox (la closure di create-article.mjs tira
 * dipendenze npm che questa CI non installa); l'estrazione che si rompe fa
 * fallire il test, non lo fa passare a vuoto.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  selectCompleteExcerptSource,
  minimumDescriptionLength,
} from '../scripts/lib/article-excerpt.mjs';
import {
  SEO_DESCRIPTION_MAX,
  SEO_OG_DESCRIPTION_MAX,
} from '../scripts/lib/seo-description-contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'generator', 'scripts', 'create-article.mjs'), 'utf8');

function slice(header, closing) {
  const start = SRC.indexOf(header);
  assert.notEqual(start, -1, `"${header}" non trovato in create-article.mjs`);
  const rel = SRC.slice(start).search(closing);
  assert.notEqual(rel, -1, `chiusura di "${header}" non trovata`);
  return SRC.slice(start, start + rel + 2);
}

const budgets = slice('const SEO_DESCRIPTION_BUDGETS = {', /\n\};\n/).replace(/\n\};\n?$/, '\n};');
const fn = slice('function enforceSeoEntryBudgets(data) {', /\n\}\n/);
const { enforceSeoEntryBudgets } = new Function(
  'SEO_DESCRIPTION_MAX',
  'SEO_OG_DESCRIPTION_MAX',
  'selectCompleteExcerptSource',
  'minimumDescriptionLength',
  `${budgets}\n${fn}\nreturn { enforceSeoEntryBudgets };`,
)(SEO_DESCRIPTION_MAX, SEO_OG_DESCRIPTION_MAX, selectCompleteExcerptSource, minimumDescriptionLength);

// Testo reale dell'incidente: 306 caratteri, due frasi complete.
const OFFENDER =
  "Il dodicesimo sondaggio rappresentativo presentato da Travail.Suisse e dalla Scuola universitaria "
  + "professionale di Berna ha coinvolto 1'419 lavoratori tra 16 e 64 anni. Il 54% è preoccupato per "
  + "l'impiego, poco più di quattro su dieci si sente stressato e quasi tre su dieci hanno lavorato "
  + 'nel tempo libero.';

describe('enforceSeoEntryBudgets (punto di scrittura dell\'entry SEO)', () => {
  it('il testo dell\'incidente sfora davvero il budget (il test si autoverifica)', () => {
    assert.ok(OFFENDER.length > SEO_OG_DESCRIPTION_MAX);
  });

  it('riporta una ogDescription fuori budget a una frase completa gia\' presente nel testo', () => {
    const data = { id: 'x', seo: { description: 'a'.repeat(100) + '.', ogDescription: OFFENDER } };
    enforceSeoEntryBudgets(data);
    assert.ok(data.seo.ogDescription.length <= SEO_OG_DESCRIPTION_MAX);
    assert.ok(OFFENDER.startsWith(data.seo.ogDescription), 'solo parole gia\' presenti, dall\'inizio');
    assert.match(data.seo.ogDescription, /[.!?]$/u);
  });

  it('riporta una description fuori budget entro 150 senza toccare la ogDescription valida', () => {
    const long = 'Prima frase completa e abbastanza lunga da superare gli ottanta caratteri del minimo. '
      + 'Seconda frase che porta il totale oltre il budget della description SERP di centocinquanta caratteri.';
    assert.ok(long.length > SEO_DESCRIPTION_MAX);
    const og = 'Una ogDescription valida e gia\' dentro il budget.';
    const data = { id: 'x', seo: { description: long, ogDescription: og } };
    enforceSeoEntryBudgets(data);
    assert.ok(data.seo.description.length <= SEO_DESCRIPTION_MAX);
    assert.ok(long.startsWith(data.seo.description));
    assert.equal(data.seo.ogDescription, og);
  });

  it('non tocca valori gia\' dentro il budget', () => {
    const seo = { description: 'Descrizione valida.', ogDescription: 'Og valida.' };
    const data = { id: 'x', seo: { ...seo } };
    enforceSeoEntryBudgets(data);
    assert.deepEqual(data.seo, seo);
  });

  it('rifiuta (qualityReject) se nessuna frase completa sta nel budget, invece di scrivere', () => {
    const noSentence = 'parola '.repeat(60).trim() + '.';
    const data = { id: 'x', seo: { description: 'Ok.', ogDescription: noSentence } };
    assert.throws(
      () => enforceSeoEntryBudgets(data),
      (error) => error.qualityReject === true && /seo\.ogDescription/.test(error.message),
    );
  });

  it('modifySeoService lo chiama prima di costruire e validare l\'entry', () => {
    const body = slice('function modifySeoService(data) {', /\n\}\n/);
    const enforceAt = body.indexOf('enforceSeoEntryBudgets(data);');
    const plainAt = body.indexOf('assertPlainDescriptionFields(data.seo');
    const templateAt = body.indexOf("const seoEntry = `");
    assert.ok(enforceAt > -1);
    assert.ok(enforceAt < plainAt);
    assert.ok(plainAt < templateAt);
  });
});
