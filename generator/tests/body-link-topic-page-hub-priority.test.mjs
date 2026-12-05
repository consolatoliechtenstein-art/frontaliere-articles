/**
 * O3 / PR-2 + PR-1: una frase su premi o salario minimo e una frase su un tema dell'hub nello stesso articolo
 * rispettano il tetto di 2 destinazioni e la priorita' pagina specifica > hub, in qualunque ordine di scrittura.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichArticleInternalLinks } from '../scripts/lib/contextual-article-links.mjs';
import { loadBodyLinkDestinations } from '../scripts/lib/body-link-destinations.mjs';

const bodySections = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => /^body\d+$/.test(k)));
const run = (content, sectionName) => {
  const data = { content: structuredClone(content) };
  enrichArticleInternalLinks(data, { isPending: () => false, bodySections, sectionName });
  return data.content;
};
const sitePages = (locale, text, section) =>
  [...run({ [locale]: { body1: text } }, section)[locale].body1.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)]
    .map((m) => ({ anchor: m[1], target: m[2] })).filter((l) => !l.target.startsWith('nav:'));
const data = loadBodyLinkDestinations();
const hub = (code, theme, locale) => data.cantonHubs[code][theme][locale];
const premi = (key, locale) => data.topicLanding['health-premiums'][key][locale];

// [lingua, frase specifica (premi di Friburgo), frasi hub fisco/mobilita/pensioni]
const IT = {
  premi: 'Nel 2027 i premi di cassa malati di Friburgo aumentano ancora.',
  fisco: 'Il Gran Consiglio vuole ridurre l’imposta cantonale.',
  mobilita: 'Il Cantone amplia il trasporto pubblico nella valle.',
  pensioni: 'La cassa pensione del Cantone aumenta i contributi.',
};

test('premi + un tema hub: entrambi i link, nei due ordini', () => {
  for (const order of [[IT.premi, IT.fisco], [IT.fisco, IT.premi]]) {
    const found = sitePages('it', order.join(' '), 'canton-fr');
    assert.equal(found.length, 2, JSON.stringify(found));
    assert.deepEqual(found.map((l) => l.target).sort(), [premi('FR', 'it'), hub('FR', 'fisco', 'it')].sort());
  }
});

test('premi + tre temi hub: tetto 2, la pagina specifica vince sull hub, nei due ordini', () => {
  const hubs = [IT.fisco, IT.mobilita, IT.pensioni];
  const orders = [[IT.premi, ...hubs], [...hubs, IT.premi], [hubs[1], IT.premi, hubs[0], hubs[2]]];
  for (const order of orders) {
    const found = sitePages('it', order.join(' '), 'canton-fr');
    assert.equal(found.length, 2, JSON.stringify(found));
    assert.ok(found.some((l) => l.target === premi('FR', 'it')), `pagina specifica persa: ${JSON.stringify(found)}`);
    const hubTargets = found.filter((l) => l.target !== premi('FR', 'it'));
    assert.equal(hubTargets.length, 1);
    assert.ok(['fisco', 'mobilita', 'pensioni'].some((t) => hub('FR', t, 'it') === hubTargets[0].target));
  }
});

test('salario minimo di Basilea Città + tre temi hub: tetto 2, specifica prima dell hub, nei due ordini', () => {
  const sal = 'Il salario minimo di Basilea Città sale nel 2027.';
  const salTarget = data.topicLanding['minimum-wage'].BS.it;
  const hubs = [IT.fisco, IT.mobilita, IT.pensioni];
  for (const order of [[sal, ...hubs], [...hubs, sal]]) {
    const found = sitePages('it', order.join(' '), 'canton-basilea');
    assert.equal(found.length, 2, JSON.stringify(found));
    assert.ok(found.some((l) => l.target === salTarget), `salario minimo perso: ${JSON.stringify(found)}`);
  }
});
