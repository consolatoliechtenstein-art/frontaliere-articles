/**
 * O3 / PR-2: pagine tematiche per cantone (premi di cassa malati, salario minimo) che nel sito hanno uno slug
 * diverso da `canton-url-slugs.json` (Friburgo = `friborgo`) o una pagina per mezzo cantone (Basilea Città /
 * Campagna, Appenzello Interno / Esterno). Offline: l'elenco e' generator/data/body-link-destinations.json.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichArticleInternalLinks } from '../scripts/lib/contextual-article-links.mjs';
import { destinationPaths, loadBodyLinkDestinations } from '../scripts/lib/body-link-destinations.mjs';
import { build, topicPageCandidates } from '../../scripts/ci/build-body-link-destinations.mjs';

const bodySections = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => /^body\d+$/.test(k)));
const run = (content, sectionName) => {
  const data = { content: structuredClone(content) };
  enrichArticleInternalLinks(data, { isPending: () => false, bodySections, sectionName });
  return data.content;
};
const links = (text) => [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map((m) => ({ anchor: m[1], target: m[2] }));
const sitePages = (locale, text, section) => links(run({ [locale]: { body1: text } }, section)[locale].body1).filter((l) => !l.target.startsWith('nav:'));
const data = loadBodyLinkDestinations();
const target = (topic, key, locale) => data.topicLanding[topic][key][locale];

const PREMIUMS = {
  it: ['premi di cassa malati', 'premi della cassa malati', 'premi dell’assicurazione malattia'],
  en: ['health insurance premiums', 'health premiums', 'LAMal premiums'],
  de: ['Krankenkassenprämien', 'Krankenversicherungsprämien', 'Prämien der Krankenkasse'],
  fr: ['primes d’assurance maladie', 'primes de caisse maladie', 'primes LAMal'],
};
const sentence = (locale, name, phrase) => ({
  it: `Nel 2027 i ${phrase} di ${name} aumentano ancora.`,
  en: `In 2027 the ${phrase} in ${name} rise again.`,
  de: `Im Jahr 2027 steigen die ${phrase} in ${name} erneut.`,
  fr: `En 2027, les ${phrase} de ${name} augmentent encore.`,
}[locale]);

// [sezione, chiave della tabella, nome per lingua]: tre frasi per cantone e per lingua.
const CASES = [
  ['canton-fr', 'FR', { it: 'Friburgo', en: 'Fribourg', de: 'Freiburg', fr: 'Fribourg' }],
  ['canton-basilea', 'BS', { it: 'Basilea Città', en: 'Basel-Stadt', de: 'Basel-Stadt', fr: 'Bâle-Ville' }],
  ['canton-basilea', 'BL', { it: 'Basilea Campagna', en: 'Basel-Landschaft', de: 'Basel-Landschaft', fr: 'Bâle-Campagne' }],
  ['canton-appenzello', 'AI', { it: 'Appenzello Interno', en: 'Appenzell Innerrhoden', de: 'Appenzell Innerrhoden', fr: 'Appenzell Rhodes-Intérieures' }],
  ['canton-appenzello', 'AR', { it: 'Appenzello Esterno', en: 'Appenzell Ausserrhoden', de: 'Appenzell Ausserrhoden', fr: 'Appenzell Rhodes-Extérieures' }],
];

test('premi di cassa malati: FR, mezzi cantoni di Basilea e Appenzello, tre frasi per cantone in quattro lingue', () => {
  for (const [section, key, names] of CASES) {
    for (const locale of ['it', 'en', 'de', 'fr']) {
      for (const phrase of PREMIUMS[locale]) {
        const found = sitePages(locale, sentence(locale, names[locale], phrase), section);
        assert.deepEqual(found, [{ anchor: phrase, target: target('health-premiums', key, locale) }], `${section} ${key} ${locale} ${phrase}`);
      }
    }
  }
  // Le pagine sono quelle vere del sito (slug `friborgo`, non `friburgo`).
  assert.equal(target('health-premiums', 'FR', 'it'), '/premi-cassa-malati/friborgo/');
  assert.equal(target('health-premiums', 'BS', 'it'), '/premi-cassa-malati/basilea-citta/');
  assert.equal(target('health-premiums', 'BL', 'it'), '/premi-cassa-malati/basilea-campagna/');
  assert.equal(target('health-premiums', 'AI', 'it'), '/premi-cassa-malati/appenzello-interno/');
  assert.equal(target('health-premiums', 'AR', 'it'), '/premi-cassa-malati/appenzello-esterno/');
});

test('premi: Friburgo senza il nome nella frase usa la sezione; i mezzi cantoni mai per ripiego', () => {
  assert.deepEqual(sitePages('it', 'I premi di cassa malati aumentano ancora nel 2027.', 'canton-fr').map((l) => l.target), ['/premi-cassa-malati/friborgo/']);
  assert.deepEqual(sitePages('de', 'Die Krankenkassenprämien steigen im Jahr 2027 erneut.', 'canton-fr').map((l) => l.target), [target('health-premiums', 'FR', 'de')]);
  // Gruppo senza mezzo cantone (o con il nome generico, nella sezione del gruppo): hub nazionale come prima, mai un mezzo cantone a caso.
  for (const [locale, text, section] of [
    ['it', 'I premi di cassa malati aumentano ancora nel 2027.', 'canton-basilea'],
    ['it', 'Nel 2027 i premi di cassa malati di Basilea aumentano ancora.', 'canton-basilea'],
    ['it', 'I premi di cassa malati di Appenzello aumentano ancora.', 'canton-appenzello'],
    ['en', 'Health insurance premiums in Basel rise again.', 'canton-basilea'],
    ['fr', 'Les primes d’assurance maladie de Bâle augmentent encore.', 'canton-basilea'],
  ]) assert.deepEqual(sitePages(locale, text, section).map((l) => l.target), [target('health-premiums', 'CH', locale)], text);
  // Due mezzi cantoni nella stessa frase: ambigua, nessun link. Nome generico di un gruppo in una sezione altrui:
  // la frase parla di un altro cantone, non si ripiega sulla pagina della sezione.
  for (const [locale, text, section] of [
    ['it', 'I premi di cassa malati sono più alti a Basilea Città che a Basilea Campagna.', 'canton-basilea'],
    ['de', 'Die Krankenkassenprämien in Appenzell Innerrhoden und Appenzell Ausserrhoden steigen.', 'canton-appenzello'],
    ['it', 'I premi di cassa malati di Basilea sono più alti che altrove.', 'canton-sz'],
    ['it', 'I premi di cassa malati di Basilea aumentano ancora.', 'canton-zh'],
  ]) assert.deepEqual(sitePages(locale, text, section), [], text);
  // Un mezzo cantone nominato in una sezione altrui vale: e' il cantone della frase.
  assert.deepEqual(sitePages('it', 'I premi di cassa malati di Basilea Campagna aumentano ancora.', 'canton-zh').map((l) => l.target), ['/premi-cassa-malati/basilea-campagna/']);
});

test('premi: negazioni ed esclusioni non producono link, nelle quattro lingue', () => {
  for (const [locale, text, section] of [
    ['it', 'Il testo non cita i premi di cassa malati di Friburgo.', 'canton-fr'],
    ['it', 'Non sono documentati effetti sui premi di cassa malati di Basilea Città.', 'canton-basilea'],
    ['en', 'The notice does not mention the health insurance premiums in Fribourg.', 'canton-fr'],
    ['en', 'Nor are the health premiums in Appenzell Innerrhoden mentioned.', 'canton-appenzello'],
    ['de', 'Die Mitteilung nennt die Krankenkassenprämien in Freiburg nicht.', 'canton-fr'],
    ['de', 'Weder Krankenkassenprämien noch Steuern in Basel-Landschaft werden genannt.', 'canton-basilea'],
    ['fr', 'L’avis ne mentionne pas les primes d’assurance maladie de Fribourg.', 'canton-fr'],
    ['fr', 'Ni les primes LAMal ni les impôts d’Appenzell Rhodes-Extérieures ne sont cités.', 'canton-appenzello'],
  ]) assert.deepEqual(sitePages(locale, text, section), [], text);
});

test('salario minimo: Basilea Città nella sezione canton-basilea, nelle quattro lingue; Basilea Campagna e altre sezioni no', () => {
  const MIN = {
    it: ['salario minimo', 'salari minimi'],
    en: ['minimum wage', 'minimum wages'],
    de: ['Mindestlohn', 'Mindestlöhne'],
    fr: ['salaire minimum', 'salaires minimaux'],
  };
  const text = {
    it: (p, n) => `A ${n} il ${p} sale nel 2027.`,
    en: (p, n) => `In ${n} the ${p} rises in 2027.`,
    de: (p, n) => `In ${n} steigt der ${p} im Jahr 2027.`,
    fr: (p, n) => `À ${n}, le ${p} augmente en 2027.`,
  };
  const names = { it: 'Basilea Città', en: 'Basel-Stadt', de: 'Basel-Stadt', fr: 'Bâle-Ville' };
  const generic = { it: 'Basilea', en: 'Basel', de: 'Basel', fr: 'Bâle' };
  const landschaft = { it: 'Basilea Campagna', en: 'Basel-Landschaft', de: 'Basel-Landschaft', fr: 'Bâle-Campagne' };
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const wanted = target('minimum-wage', 'BS', locale);
    // Tre frasi per lingua: mezzo cantone nominato, nome generico del gruppo (nella sezione del gruppo), forma plurale.
    assert.deepEqual(sitePages(locale, text[locale](MIN[locale][0], names[locale]), 'canton-basilea'), [{ anchor: MIN[locale][0], target: wanted }], `${locale} citta`);
    assert.deepEqual(sitePages(locale, text[locale](MIN[locale][0], generic[locale]), 'canton-basilea'), [{ anchor: MIN[locale][0], target: wanted }], `${locale} generico`);
    assert.deepEqual(sitePages(locale, text[locale](MIN[locale][1], names[locale]), 'canton-basilea'), [{ anchor: MIN[locale][1], target: wanted }], `${locale} plurale`);
    // Basilea Campagna non ha la pagina: nessun link (e mai quella di Basilea Città).
    assert.deepEqual(sitePages(locale, text[locale](MIN[locale][0], landschaft[locale]), 'canton-basilea'), [], `${locale} campagna`);
  }
  assert.equal(target('minimum-wage', 'BS', 'it'), '/salario-minimo/basilea-citta/');
  // Il filtro per sezione resta: un'altra sezione cantonale non linka il salario minimo di Basilea.
  assert.deepEqual(sitePages('it', 'A Basilea Città il salario minimo sale nel 2027.', 'canton-sz'), []);
  // Le altre pagine non cambiano.
  assert.deepEqual(sitePages('it', 'A Ginevra il salario minimo sale nel 2027.', 'canton-ge').map((l) => l.target), [target('minimum-wage', 'GE', 'it')]);
  // Negazione: nessun link.
  assert.deepEqual(sitePages('it', 'Non sono documentati effetti sul salario minimo di Basilea Città.', 'canton-basilea'), []);
});

test('elenco rigenerato: tutte le chiavi attese, quattro lingue, nessuna scartata', () => {
  assert.deepEqual(Object.keys(data.topicLanding['health-premiums']).sort(), ['AG', 'AI', 'AR', 'BE', 'BL', 'BS', 'CH', 'FR', 'GE', 'GL', 'GR', 'JU', 'LU', 'NE', 'NW', 'OW', 'SG', 'SH', 'SO', 'SZ', 'TG', 'TI', 'UR', 'VD', 'VS', 'ZG', 'ZH']);
  assert.deepEqual(Object.keys(data.topicLanding['minimum-wage']).sort(), ['BS', 'CH', 'GE', 'JU', 'NE', 'TI']);
  for (const table of Object.values(data.topicLanding)) for (const quad of Object.values(table)) assert.deepEqual(Object.keys(quad).sort(), ['de', 'en', 'fr', 'it']);
  for (const locale of ['it', 'en', 'de', 'fr']) assert.ok(destinationPaths(locale)['topic:health-premiums:BL'] && destinationPaths(locale)['topic:minimum-wage:BS']);
  assert.deepEqual(data.rejected, []);
});

test('builder O3: alias di slug (friborgo, mezzi cantoni) dalle sitemap, gemelli dagli hreflang', async () => {
  const loc = (...paths) => `<urlset>${paths.map((p) => `<url><loc>https://frontaliereticino.ch${p}</loc></url>`).join('')}</urlset>`;
  const xml = {
    'sitemap-health-premiums.xml': loc('/premi-cassa-malati/', '/premi-cassa-malati/friborgo/', '/premi-cassa-malati/basilea-citta/', '/premi-cassa-malati/basilea-campagna/', '/premi-cassa-malati/appenzello-interno/', '/premi-cassa-malati/appenzello-esterno/', '/premi-cassa-malati/zurigo/', '/premi-cassa-malati/zurigo/adulto-26-30/'),
    'sitemap-minimum-wage.xml': loc('/salario-minimo/', '/salario-minimo/basilea-citta/', '/salario-minimo/ginevra/'),
  };
  const out = await build({
    readXml: async (name) => xml[name] ?? '',
    readAlternates: async (p) => ({ it: p, en: `/en${p}`, de: `/de${p}`, fr: `/fr${p}` }),
    verifyPaths: async (paths) => new Map(paths.map((p) => [p, p === '/fr/premi-cassa-malati/appenzello-esterno/' ? { ok: false, status: 404, canonical: null } : { ok: true }])),
  });
  // AR esce perche' una lingua non verifica; le altre chiavi vengono dagli alias, non dallo slug dell'elenco (`friburgo`).
  assert.deepEqual(Object.keys(out.topicLanding['health-premiums']).sort(), ['AI', 'BL', 'BS', 'CH', 'FR', 'ZH']);
  assert.equal(out.topicLanding['health-premiums'].FR.it, '/premi-cassa-malati/friborgo/');
  assert.deepEqual(Object.keys(out.topicLanding['minimum-wage']).sort(), ['BS', 'CH', 'GE']);
  assert.deepEqual(out.rejected, [{ path: '/fr/premi-cassa-malati/appenzello-esterno/', status: 404, canonical: null }]);
  // Candidati: l'alias del sito e lo slug dell'elenco, in quest'ordine; la prima pagina trovata vince.
  const codes = new Map([['friburgo', 'FR'], ['basilea', 'BASILEA']]);
  assert.deepEqual(topicPageCandidates('/premi-cassa-malati/', codes), [
    ['/premi-cassa-malati/', 'CH'], ['/premi-cassa-malati/friborgo/', 'FR'], ['/premi-cassa-malati/friburgo/', 'FR'],
    ['/premi-cassa-malati/basilea-citta/', 'BS'], ['/premi-cassa-malati/basilea-campagna/', 'BL'], ['/premi-cassa-malati/basilea/', 'BASILEA'],
  ]);
});

// Revisione #4180: la frase nomina TUTTE le localita' cantonali; piu' di una destinazione possibile = nessun link,
// il default di sezione vale solo se la frase non nomina alcuna localita'.
const targets = (locale, text, section) => sitePages(locale, text, section).map((l) => l.target);
const P = {
  it: (a, b) => `I premi di cassa malati ${a} ${b}.`,
  en: (a, b) => `Health insurance premiums ${a} ${b}.`,
  de: (a, b) => `Die Krankenkassenprämien ${a} ${b}.`,
  fr: (a, b) => `Les primes d’assurance maladie ${a} ${b}.`,
};
const W = {
  it: (a, b) => `Il salario minimo ${a} ${b}.`,
  en: (a, b) => `The minimum wage ${a} ${b}.`,
  de: (a, b) => `Der Mindestlohn ${a} ${b}.`,
  fr: (a, b) => `Le salaire minimum ${a} ${b}.`,
};
const VS = {
  it: 'rispetto a', en: 'compared with', de: 'im Vergleich zu', fr: 'par rapport à',
};
const N = {
  it: { bs: 'Basilea Città', geneva: 'Ginevra', vaud: 'Vaud', zh: 'Zurigo', ai: 'Appenzello Interno', gBasel: 'Basilea', gApp: 'Appenzello', bl: 'Basilea Campagna' },
  en: { bs: 'Basel-Stadt', geneva: 'Geneva', vaud: 'Vaud', zh: 'Zurich', ai: 'Appenzell Innerrhoden', gBasel: 'Basel', gApp: 'Appenzell', bl: 'Basel-Landschaft' },
  de: { bs: 'Basel-Stadt', geneva: 'Genf', vaud: 'Waadt', zh: 'Zürich', ai: 'Appenzell Innerrhoden', gBasel: 'Basel', gApp: 'Appenzell', bl: 'Basel-Landschaft' },
  fr: { bs: 'Bâle-Ville', geneva: 'Genève', vaud: 'Vaud', zh: 'Zurich', ai: 'Appenzell Rhodes-Intérieures', gBasel: 'Bâle', gApp: 'Appenzell', bl: 'Bâle-Campagne' },
};

test('confronto tra un mezzo cantone e un altro cantone: nessun link, in entrambi gli ordini e nelle quattro lingue', () => {
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const n = N[locale];
    for (const [build, section] of [[P[locale], 'canton-basilea'], [P[locale], 'canton-ge'], [P[locale], 'canton-appenzello']]) {
      assert.deepEqual(targets(locale, build(n.bs, `${VS[locale]} ${n.geneva}`), section), [], `${locale} ${section} bs-vs-ge`);
      assert.deepEqual(targets(locale, build(n.geneva, `${VS[locale]} ${n.bs}`), section), [], `${locale} ${section} ge-vs-bs`);
      assert.deepEqual(targets(locale, build(n.ai, `${VS[locale]} ${n.geneva}`), section), [], `${locale} ${section} ai-vs-ge`);
    }
    assert.deepEqual(targets(locale, W[locale](n.bs, `${VS[locale]} ${n.geneva}`), 'canton-basilea'), [], `${locale} salario bs-vs-ge`);
    assert.deepEqual(targets(locale, W[locale](n.geneva, `${VS[locale]} ${n.bs}`), 'canton-ge'), [], `${locale} salario ge-vs-bs`);
  }
});

test('due gruppi nella stessa frase: ambigua, nessun link, in entrambi gli ordini', () => {
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const n = N[locale];
    assert.deepEqual(targets(locale, P[locale](n.gBasel, `${VS[locale]} ${n.gApp}`), 'canton-basilea'), [], `${locale} basilea-appenzello`);
    assert.deepEqual(targets(locale, P[locale](n.gApp, `${VS[locale]} ${n.gBasel}`), 'canton-basilea'), [], `${locale} appenzello-basilea`);
    assert.deepEqual(targets(locale, P[locale](n.gApp, `${VS[locale]} ${n.gBasel}`), 'canton-appenzello'), [], `${locale} appenzello-basilea sez. appenzello`);
  }
});

test('cantone nominato senza pagina tematica: niente default di sezione; premi del cantone nominato se ha la pagina', () => {
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const n = N[locale];
    // Salario minimo: Zurigo e Vaud non hanno la pagina; in canton-basilea non si ripiega su Basilea Città.
    assert.deepEqual(targets(locale, W[locale]('in', n.zh), 'canton-basilea'), [], `${locale} salario zh`);
    assert.deepEqual(targets(locale, W[locale]('in', n.vaud), 'canton-basilea'), [], `${locale} salario vd`);
    // Premi: Vaud ha la propria pagina, quella vale (non la pagina nazionale né un mezzo cantone di Basilea).
    assert.deepEqual(targets(locale, P[locale]('in', n.vaud), 'canton-basilea'), [target('health-premiums', 'VD', locale)], `${locale} premi vd`);
  }
  // Senza alcuna localita' il default di sezione resta (salario minimo: Basilea Città).
  assert.deepEqual(targets('it', 'Il salario minimo sale nel 2027.', 'canton-basilea'), [target('minimum-wage', 'BS', 'it')]);
});

test('alias dei mezzi cantoni nelle quattro lingue: Baselbiet, Baselland, Innerrhoden, Ausserrhoden, Rhodes', () => {
  const cases = [
    ['de', 'Die Krankenkassenprämien im Baselbiet steigen.', 'canton-basilea', 'BL'],
    ['de', 'Die Krankenkassenprämien in Baselland steigen.', 'canton-basilea', 'BL'],
    ['en', 'Health insurance premiums in Baselland rise.', 'canton-basilea', 'BL'],
    ['it', 'I premi di cassa malati di Basilea Stadt aumentano.', 'canton-basilea', 'BS'],
    ['fr', 'Les primes d’assurance maladie de Bâle-Ville augmentent.', 'canton-basilea', 'BS'],
    ['de', 'Die Krankenkassenprämien in Innerrhoden steigen.', 'canton-appenzello', 'AI'],
    ['de', 'Die Krankenkassenprämien in Ausserrhoden steigen.', 'canton-appenzello', 'AR'],
    ['en', 'Health insurance premiums in Appenzell Outer Rhodes rise.', 'canton-appenzello', 'AR'],
    ['en', 'Health insurance premiums in Appenzell Inner Rhodes rise.', 'canton-appenzello', 'AI'],
    ['fr', 'Les primes d’assurance maladie d’Appenzell Rhodes-Extérieures augmentent.', 'canton-appenzello', 'AR'],
    ['it', 'I premi di cassa malati di Appenzello Rhodes Interne aumentano.', 'canton-appenzello', 'AI'],
  ];
  for (const [locale, text, section, key] of cases) assert.deepEqual(targets(locale, text, section), [target('health-premiums', key, locale)], text);
  // Un alias di BL con il salario minimo (che esiste solo per BS): nessun link, mai BS per ripiego.
  assert.deepEqual(targets('de', 'Der Mindestlohn im Baselbiet steigt.', 'canton-basilea'), []);
  // Friburgo nelle quattro lingue.
  for (const [locale, text] of [
    ['it', 'I premi di cassa malati di Friburgo aumentano.'], ['en', 'Health insurance premiums in Fribourg rise.'],
    ['de', 'Die Krankenkassenprämien in Freiburg steigen.'], ['fr', 'Les primes d’assurance maladie de Fribourg augmentent.'],
  ]) assert.deepEqual(targets(locale, text, 'canton-zh'), [target('health-premiums', 'FR', locale)], text);
});

test('confronto con negazione e ordine inverso: nessun link', () => {
  assert.deepEqual(targets('it', 'Il testo non confronta i premi di cassa malati di Ginevra con quelli di Basilea Città.', 'canton-basilea'), []);
  assert.deepEqual(targets('it', 'Rispetto a Ginevra, a Basilea Città i premi di cassa malati sono più bassi.', 'canton-basilea'), []);
  assert.deepEqual(targets('de', 'Im Vergleich zu Genf liegt der Mindestlohn in Basel-Stadt höher.', 'canton-basilea'), []);
});
