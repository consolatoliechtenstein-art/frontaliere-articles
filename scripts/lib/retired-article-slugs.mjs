/**
 * Slug localizzati di un articolo ritirato: la riga della mappa e la tombstone.
 *
 * Un articolo pubblicato in modo parziale (decisione 17: italiano con le lingue
 * verificate) ha una riga slug SENZA le lingue mancanti. Quando lo si ritira,
 * la tombstone deve conservare solo gli slug che esistono: una lingua senza
 * slug non ha mai avuto una URL, quindi non c'e' niente da ritirare ne' da
 * reindirizzare sul lato edge. La regola e' la stessa dei lettori a valle
 * (`isArticleLocalePageEmitted` in corpus-sections.mjs): la lingua esiste se ha
 * lo slug. `it` resta obbligatoria, perche' il registro e' italiano-canonico.
 *
 * Il modulo e' l'UNICA definizione, usata dal comando di ritiro e dal lettore
 * delle tombstone del risolutore di conflitti: due copie divergerebbero e un
 * ledger scritto dall'una verrebbe rifiutato dall'altra.
 */

export const RETIRED_SLUG_LOCALES = Object.freeze(['it', 'en', 'de', 'fr']);

/**
 * Estrae `{ it, en, de, fr }` dal corpo di una riga `'<id>': { it: '…', … }`.
 * Solo le lingue presenti.
 *
 * @param {string} rowBody il testo fra le graffe della riga
 * @returns {Record<string, string>}
 */
export function parseSlugRowLocales(rowBody) {
  const slugs = {};
  const slugRx = /\b(it|en|de|fr)\s*:\s*'([^']+)'/g;
  let match;
  while ((match = slugRx.exec(rowBody)) !== null) slugs[match[1]] = match[2];
  return slugs;
}

/**
 * Il difetto di una mappa di slug di un articolo ritirato, o `null` se valida:
 * `it` obbligatoria, le altre lingue facoltative ma, se presenti, stringhe non
 * vuote (una chiave vuota o non testuale e' un record rovinato, non una lingua
 * assente).
 *
 * @param {unknown} slugs
 * @returns {string | null} il suffisso del messaggio dopo `<etichetta>.slugs`
 */
export function retiredSlugsProblem(slugs) {
  if (!slugs || typeof slugs !== 'object' || Array.isArray(slugs)) return ' deve essere un oggetto';
  for (const locale of RETIRED_SLUG_LOCALES) {
    const has = Object.prototype.hasOwnProperty.call(slugs, locale);
    if (locale === 'it' && !has) return `.${locale} deve essere una stringa non vuota`;
    if (has && (typeof slugs[locale] !== 'string' || slugs[locale].trim() === '')) {
      return `.${locale} deve essere una stringa non vuota`;
    }
  }
  return null;
}

/** Le lingue con uno slug, nell'ordine canonico. */
export function retiredSlugLocales(slugs) {
  return RETIRED_SLUG_LOCALES.filter((locale) => typeof slugs?.[locale] === 'string' && slugs[locale].trim() !== '');
}
