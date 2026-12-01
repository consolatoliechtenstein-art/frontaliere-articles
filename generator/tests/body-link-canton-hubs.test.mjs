/**
 * O3 / PR-1: hub tematici cantonali come destinazioni dei link nel corpo. Offline: l'elenco e'
 * generator/data/body-link-destinations.json (chiave `cantonHubs`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichArticleInternalLinks } from '../scripts/lib/contextual-article-links.mjs';
import { destinationPaths, loadBodyLinkDestinations } from '../scripts/lib/body-link-destinations.mjs';
import { build, FUEL_HUB_CANTONS, HUB_THEMES } from '../../scripts/ci/build-body-link-destinations.mjs';

const bodySections = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => /^body\d+$/.test(k)));
const run = (content, sectionName) => {
  const data = { content: structuredClone(content) };
  enrichArticleInternalLinks(data, { isPending: () => false, bodySections, sectionName });
  return data.content;
};
const links = (text) => [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map((m) => ({ anchor: m[1], target: m[2] }));
const one = (locale, text, section) => links(run({ [locale]: { body1: text } }, section)[locale].body1);
// Solo le pagine del sito (gli strumenti `nav:` sono il matcher storico).
const sitePages = (locale, text, section) => one(locale, text, section).filter((l) => !l.target.startsWith('nav:'));

test('fisco: locuzione fiscale, hub del cantone della sezione, quattro lingue', () => {
  assert.deepEqual(one('it', 'Il Gran Consiglio vuole ridurre l’imposta cantonale nel 2027.', 'canton-zh'), [{ anchor: 'imposta cantonale', target: '/articoli-zurigo/fisco/' }]);
  assert.deepEqual(one('en', 'The government wants to lower the cantonal tax in 2027.', 'canton-zh'), [{ anchor: 'cantonal tax', target: '/en/zurich-articles/tax/' }]);
  assert.deepEqual(one('de', 'Die Regierung will den Steuerfuss im Jahr 2027 senken.', 'canton-zh'), [{ anchor: 'Steuerfuss', target: '/de/zurich-artikel/steuern/' }]);
  assert.deepEqual(one('fr', 'Le gouvernement veut baisser le taux d’imposition en 2027.', 'canton-zh'), [{ anchor: 'taux d’imposition', target: '/fr/articles-zurich/fiscalite/' }]);
  // Seconda frase per lingua: un altro cantone, un altro hub.
  assert.deepEqual(one('it', 'Il comune di Zugo vuole ridurre il moltiplicatore d’imposta nel 2027.', 'canton-zg'), [{ anchor: 'moltiplicatore d’imposta', target: '/articoli-zugo/fisco/' }]);
  assert.deepEqual(one('en', 'Zug wants to cut the withholding tax paid by cross-border workers.', 'canton-zg'), [{ anchor: 'withholding tax', target: '/en/zug-articles/tax/' }]);
  assert.deepEqual(one('de', 'Die Quellensteuer für Grenzgänger bleibt unverändert.', 'canton-zg'), [{ anchor: 'Quellensteuer', target: '/de/zug-artikel/steuern/' }]);
  assert.deepEqual(one('fr', 'L’impôt à la source reste inchangé pour les frontaliers.', 'canton-zg'), [{ anchor: 'impôt à la source', target: '/fr/articles-zoug/fiscalite/' }]);
  // Gruppi di mezzi cantoni: il codice e' quello del gruppo URL.
  assert.deepEqual(one('it', 'La riforma fiscale approda in aula.', 'canton-basilea'), [{ anchor: 'riforma fiscale', target: '/articoli-basilea/fisco/' }]);
  assert.deepEqual(one('de', 'Die Steuerreform kommt in den Grossen Rat.', 'canton-appenzello'), [{ anchor: 'Steuerreform', target: '/de/appenzell-artikel/steuern/' }]);
});

test('mobilita: chiusure, lavori e trasporto pubblico, quattro lingue', () => {
  assert.deepEqual(one('it', 'La strada cantonale sarà chiusa al traffico ogni notte.', 'canton-ur'), [{ anchor: 'chiusa al traffico', target: '/articoli-uri/mobilita/' }]);
  assert.deepEqual(one('it', 'Il Cantone amplia il trasporto pubblico nella valle.', 'canton-ur'), [{ anchor: 'trasporto pubblico', target: '/articoli-uri/mobilita/' }]);
  assert.deepEqual(one('en', 'Roadworks on the A2 will last until March.', 'canton-lu'), [{ anchor: 'Roadworks', target: '/en/lucerne-articles/mobility/' }]);
  assert.deepEqual(one('de', 'Die Strassensperrung dauert bis Montag.', 'canton-lu'), [{ anchor: 'Strassensperrung', target: '/de/luzern-artikel/mobilitaet/' }]);
  assert.deepEqual(one('fr', 'Les travaux routiers durent jusqu’en mars.', 'canton-vd'), [{ anchor: 'travaux routiers', target: '/fr/articles-vaud/mobilite/' }]);
  assert.deepEqual(one('en', 'More public transport is planned for the valley.', 'canton-vd'), [{ anchor: 'public transport', target: '/en/vaud-articles/mobility/' }]);
});

test('pensioni, servizi e carburanti: quattro lingue', () => {
  assert.deepEqual(one('it', 'La cassa pensione del Cantone aumenta i contributi.', 'canton-be'), [{ anchor: 'cassa pensione', target: '/articoli-berna/pensioni/' }]);
  assert.deepEqual(one('en', 'The pension fund raises contributions next year.', 'canton-be'), [{ anchor: 'pension fund', target: '/en/bern-articles/pensions/' }]);
  assert.deepEqual(one('de', 'Die Pensionskasse erhöht die Beiträge.', 'canton-be'), [{ anchor: 'Pensionskasse', target: '/de/bern-artikel/renten/' }]);
  assert.deepEqual(one('fr', 'La caisse de pension augmente les cotisations.', 'canton-be'), [{ anchor: 'caisse de pension', target: '/fr/articles-berne/retraites/' }]);
  assert.deepEqual(one('it', 'Le farmacie di turno cambiano orario nel weekend.', 'canton-so'), [{ anchor: 'farmacie di turno', target: '/articoli-soletta/servizi/' }]);
  assert.deepEqual(one('fr', 'Les pharmacies de garde changent d’horaire ce week-end.', 'canton-so'), [{ anchor: 'pharmacies de garde', target: '/fr/articles-soleure/services/' }]);
  // Carburanti: solo TI, GR e VS (i tre cantoni con il blocco prezzi).
  assert.deepEqual(one('it', 'I prezzi dei carburanti salgono nei Grigioni.', 'canton-gr'), [{ anchor: 'prezzi dei carburanti', target: '/articoli-grigioni/carburanti/' }]);
  assert.deepEqual(one('en', 'Fuel prices rise across Valais.', 'canton-vs'), [{ anchor: 'Fuel prices', target: '/en/valais-articles/fuel/' }]);
  assert.deepEqual(one('de', 'Die Treibstoffpreise steigen im Wallis.', 'canton-vs'), [{ anchor: 'Treibstoffpreise', target: '/de/wallis-artikel/treibstoff/' }]);
  assert.deepEqual(one('fr', 'Le prix des carburants augmente aux Grisons.', 'canton-gr'), [{ anchor: 'prix des carburants', target: '/fr/articles-grisons/carburants/' }]);
  assert.deepEqual(one('it', 'I prezzi dei carburanti salgono a Zurigo.', 'canton-zh'), []);
  assert.deepEqual(one('de', 'Die Treibstoffpreise steigen im Aargau.', 'canton-ag'), []);
});

test('casi negativi: traffico di droga, negazioni, altro cantone, tabelle e sezioni non cantonali', () => {
  for (const [locale, text, section] of [
    ['it', 'La polizia ha sgominato un traffico di droga lungo l’autostrada.', 'canton-zh'],
    ['it', 'Il traffico di armi e il traffico di esseri umani sono in calo.', 'canton-zh'],
    ['en', 'Police broke up a drug trafficking ring along the motorway.', 'canton-zh'],
    ['de', 'Der Drogenhandel an der Autobahn wurde zerschlagen.', 'canton-zh'],
    ['fr', 'La police a démantelé un trafic de drogue sur l’autoroute.', 'canton-vd'],
    // Negazioni ed esclusioni.
    ['it', 'Il testo non riporta dati sull’imposta cantonale.', 'canton-zh'],
    ['it', 'Non sono previsti lavori stradali né chiusure.', 'canton-zh'],
    ['it', 'La misura è stata annunciata senza indicare la cassa pensione coinvolta.', 'canton-be'],
    ['en', 'The notice does not mention any road closure.', 'canton-lu'],
    ['en', 'There is no public transport on Sundays.', 'canton-lu'],
    ['de', 'Die Mitteilung nennt keine Strassensperrung.', 'canton-lu'],
    ['de', 'Die Pensionskasse ist nicht betroffen.', 'canton-be'],
    ['fr', 'L’avis ne mentionne aucune fermeture de route.', 'canton-vd'],
    ['fr', 'Il n’y a pas de travaux routiers cette semaine.', 'canton-vd'],
    // Frase di un altro cantone: il tema non e' del cantone della sezione.
    ['it', 'A Berna l’imposta cantonale scende, a Zurigo no.', 'canton-zh'],
    ['en', 'Roadworks between Lucerne and Zug start in May.', 'canton-lu'],
    // Parole nude e usi non fiscali o non stradali.
    ['it', 'Il traffico di dati cresce, e il tram di Basilea è un simbolo.', 'canton-zh'],
    ['it', 'Il cantiere edile del nuovo ospedale è aperto.', 'canton-zh'],
    ['it', 'Una frase su pensione e tasse, senza locuzioni del tema.', 'canton-zh'],
    // Riga di tabella e voce «Fatti chiave»: etichette, non prose.
    ['it', '| Imposta alla fonte | CHF 4000 | 9,3% |', 'canton-lu'],
    ['it', '- Tema → imposta cantonale', 'canton-lu'],
  ]) assert.deepEqual(sitePages(locale, text, section), [], text);
  // Sezioni non cantonali non hanno hub.
  assert.deepEqual(one('it', 'Il Gran Consiglio vuole ridurre l’imposta cantonale.', 'frontaliere'), []);
  assert.deepEqual(one('it', 'Il Gran Consiglio vuole ridurre l’imposta cantonale.', 'svizzera'), []);
});

test('un hub per tema e per articolo, tetto di due destinazioni, idempotenza', () => {
  const text = 'L’imposta cantonale e le aliquote fiscali salgono. Il trasporto pubblico costa di più. La cassa pensione e l’AVS cambiano. I trasporti pubblici crescono.';
  const out = run({ it: { body1: text } }, 'canton-lu').it.body1;
  const found = links(out).filter((l) => l.target.startsWith('/articoli-lucerna/'));
  // Tetto 2: fisco e mobilita (nell'ordine del testo), mai due link allo stesso hub, pensioni fuori budget.
  assert.deepEqual(found, [{ anchor: 'imposta cantonale', target: '/articoli-lucerna/fisco/' }, { anchor: 'trasporto pubblico', target: '/articoli-lucerna/mobilita/' }]);
  assert.equal(new Set(found.map((l) => l.target)).size, found.length);
  assert.equal(run({ it: { body1: out } }, 'canton-lu').it.body1, out);
});

test('priorita: ricerca lavoro e pagine specifiche prima dell hub', () => {
  const text = 'Le offerte di lavoro in Argovia crescono. Gli stipendi degli infermieri in Argovia salgono. La riforma fiscale divide e il trasporto pubblico cresce.';
  const targets = sitePages('it', text, 'canton-ag').map((l) => l.target);
  assert.deepEqual(targets, ['/cerca-lavoro-argovia/', '/stipendio-infermiere-argovia/']);
  // Se la frase specifica non c'e', l'hub riempie il budget.
  const hubs = sitePages('it', 'La riforma fiscale divide e il trasporto pubblico cresce.', 'canton-ag').map((l) => l.target);
  assert.deepEqual(hubs, ['/articoli-argovia/fisco/', '/articoli-argovia/mobilita/']);
  // Stessa locuzione di una pagina specifica del Ticino: vince la pagina specifica.
  assert.deepEqual(sitePages('it', 'Il prezzo della benzina sale in Ticino.', 'canton-ti').map((l) => l.target), ['/prezzi-benzina/oggi/']);
});

test('elenco: 24 cantoni x 4 temi, carburanti solo TI/GR/VS, quattro lingue, percorsi con lo slug della sezione', () => {
  const data = loadBodyLinkDestinations();
  assert.equal(Object.keys(data.cantonHubs).length, 24);
  for (const [code, themes] of Object.entries(data.cantonHubs)) {
    const expected = ['fisco', 'mobilita', 'pensioni', 'servizi', ...(FUEL_HUB_CANTONS.has(code) ? ['carburanti'] : [])];
    assert.deepEqual(Object.keys(themes).sort(), expected.sort(), code);
    for (const quad of Object.values(themes)) assert.deepEqual(Object.keys(quad).sort(), ['de', 'en', 'fr', 'it'], code);
  }
  assert.deepEqual(HUB_THEMES, ['fisco', 'mobilita', 'pensioni', 'servizi', 'carburanti']);
  for (const locale of ['it', 'en', 'de', 'fr']) {
    const paths = destinationPaths(locale);
    assert.equal(Object.keys(paths).filter((k) => k.startsWith('hub:')).length, 99);
    for (const [id, target] of Object.entries(paths)) {
      if (!id.startsWith('hub:')) continue;
      assert.ok(target.startsWith(locale === 'it' ? '/articoli-' : `/${locale}/`), target);
      assert.ok(target.endsWith('/') && !target.includes('//'), target);
    }
  }
  assert.deepEqual(data.rejected, []);
});

test('builder O3: hub dalla sitemap del cantone, solo con le quattro lingue; scarto di cio che non verifica', async () => {
  const loc = (...paths) => `<urlset>${paths.map((p) => `<url><loc>https://frontaliereticino.ch${p}</loc></url>`).join('')}</urlset>`;
  const hubQuad = (it, en, de, fr, it2 = it) => [`/articoli-${it}/${it2}/`, `/en/${en}-articles/${it2 === 'fisco' ? 'tax' : 'fuel'}/`, `/de/${de}-artikel/${it2 === 'fisco' ? 'steuern' : 'treibstoff'}/`, `/fr/articles-${fr}/${it2 === 'fisco' ? 'fiscalite' : 'carburants'}/`];
  const xml = {
    // TI: fisco completo, carburanti completo, mobilita senza la lingua francese (esce).
    'sitemap-articles-canton-ti.xml': loc(
      ...hubQuad('ticino', 'ticino', 'tessin', 'tessin', 'fisco'),
      ...hubQuad('ticino', 'ticino', 'tessin', 'tessin', 'carburanti'),
      '/articoli-ticino/mobilita/', '/en/ticino-articles/mobility/', '/de/tessin-artikel/mobilitaet/',
    ),
    // ZH: fisco completo; carburanti completo nella sitemap ma il cantone non ha il blocco prezzi: non entra.
    'sitemap-articles-canton-zh.xml': loc(
      ...hubQuad('zurigo', 'zurich', 'zurich', 'zurich', 'fisco'),
      ...hubQuad('zurigo', 'zurich', 'zurich', 'zurich', 'carburanti'),
    ),
  };
  const data = await build({
    readXml: async (name) => xml[name] ?? '',
    readAlternates: async (p) => ({ it: p, en: `/en${p}`, de: `/de${p}`, fr: `/fr${p}` }),
    verifyPaths: async (paths) => new Map(paths.map((p) => [p, p === '/de/zurich-artikel/steuern/' ? { ok: false, status: 404, canonical: null } : { ok: true }])),
  });
  assert.deepEqual(Object.keys(data.cantonHubs), ['TI']);
  assert.deepEqual(Object.keys(data.cantonHubs.TI).sort(), ['carburanti', 'fisco']);
  assert.deepEqual(data.cantonHubs.TI.fisco, { it: '/articoli-ticino/fisco/', en: '/en/ticino-articles/tax/', de: '/de/tessin-artikel/steuern/', fr: '/fr/articles-tessin/fiscalite/' });
  assert.deepEqual(data.rejected, [{ path: '/de/zurich-artikel/steuern/', status: 404, canonical: null }]);
});
