/**
 * canton-evergreen-dossier.mjs — i dossier di fatti ufficiali dei pilastri
 * evergreen cantonali (WP3.10). Run with
 * `node --test generator/tests/canton-evergreen-dossier.test.mjs`.
 */
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  cantonEvergreenDossierBrief,
  cantonEvergreenDossierTopics,
  loadCantonEvergreenDossierData,
  usableDossierEntries,
  validateCantonEvergreenDossiers,
} from '../scripts/lib/canton-evergreen-dossier.mjs';
import { robotsAllows, robotsRulesFor } from '../scripts/check-canton-evergreen-sources.mjs';
import { checkYmylPublishable, isOfficialSourceUrl } from '../scripts/lib/article-ymyl-gate.mjs';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const STALLED = ['GE', 'JU', 'NW', 'OW', 'UR', 'VS', 'ZG'];

function fixture() {
  return {
    schemaVersion: 1,
    maxAgeDays: 400,
    pillars: {
      p1: { keyword: 'tema %c uno', angle: 'Tema %C uno.' },
    },
    sources: {
      s1: {
        url: 'https://www.bsv.admin.ch/x.pdf',
        label: 'UFAS',
        publisher: 'UFAS',
        license: 'citazione con link',
        verifiedAt: '2026-11-28',
      },
    },
    cantons: {
      UR: {
        name: 'Uri',
        pillars: {
          p1: {
            facts: [
              { source: 's1', text: 'Nel Canton Uri il valore del primo fatto di prova e di CHF 240 al mese, come da tabella.' },
              { source: 's1', text: 'Nel Canton Uri il secondo fatto di prova vale l\'1,7% e decorre dal 1° gennaio 2026.' },
            ],
          },
        },
      },
    },
  };
}

test('il file dati del repo e valido e copre i sette cantoni fermi', () => {
  const data = loadCantonEvergreenDossierData();
  const { errors, validEntries } = validateCantonEvergreenDossiers(data, { now: NOW });
  assert.deepEqual(errors, []);
  assert.ok(validEntries >= 17, `voci valide: ${validEntries}`);
  for (const code of STALLED) {
    const topics = cantonEvergreenDossierTopics([code], { data, now: NOW });
    assert.ok(topics.length >= 2, `${code}: ${topics.length} pilastri con dossier`);
    assert.ok(topics.every((topic) => topic.cantonCode === code));
  }
});

test('ogni fonte del file e https, ufficiale e verificata', () => {
  const data = loadCantonEvergreenDossierData();
  for (const [id, source] of Object.entries(data.sources)) {
    assert.ok(source.url.startsWith('https://'), id);
    assert.equal(isOfficialSourceUrl(source.url), true, id);
    assert.match(source.verifiedAt, /^\d{4}-\d{2}-\d{2}$/, id);
  }
  // Ogni fonte registrata e usata da almeno un fatto.
  const used = new Set();
  for (const canton of Object.values(data.cantons)) {
    for (const entry of Object.values(canton.pillars)) entry.facts.forEach((fact) => used.add(fact.source));
  }
  assert.deepEqual([...used].sort(), Object.keys(data.sources).sort());
});

test('un pilastro senza dossier non entra nel pool', () => {
  const data = fixture();
  assert.equal(cantonEvergreenDossierTopics(['UR'], { data, now: NOW }).length, 1);
  assert.deepEqual(cantonEvergreenDossierTopics(['NW'], { data, now: NOW }), []);
  assert.deepEqual(cantonEvergreenDossierTopics([], { data, now: NOW }), []);
  assert.deepEqual(cantonEvergreenDossierTopics(['UR'], { data: null, now: NOW }), []);
});

test('il tema ha keyword e angolo del cantone', () => {
  const [topic] = cantonEvergreenDossierTopics(['ur'], { data: fixture(), now: NOW });
  assert.equal(topic.keyword, 'tema canton Uri uno');
  assert.equal(topic.angle, 'Tema nel Cantone di Uri uno.');
  assert.equal(topic.cantonCode, 'UR');
});

test('fail-closed: fonte non ufficiale, http, scaduta o fatti senza cifre scartano la voce', () => {
  const cases = {
    'dominio non ufficiale': (d) => { d.sources.s1.url = 'https://www.esempio.com/x'; },
    'url http': (d) => { d.sources.s1.url = 'http://www.bsv.admin.ch/x'; },
    'verifica scaduta': (d) => { d.sources.s1.verifiedAt = '2025-01-01'; },
    'verifica nel futuro': (d) => { d.sources.s1.verifiedAt = '2027-06-01'; },
    'data non ISO': (d) => { d.sources.s1.verifiedAt = '28/11/2026'; },
    'un solo fatto': (d) => { d.cantons.UR.pillars.p1.facts.pop(); },
    'fatto senza cifre': (d) => { d.cantons.UR.pillars.p1.facts[1].text = 'Un fatto di prova abbastanza lungo ma privo di qualsiasi numero o data.'; },
    'fatto troppo breve': (d) => { d.cantons.UR.pillars.p1.facts[1].text = 'CHF 240'; },
    'fonte non registrata': (d) => { d.cantons.UR.pillars.p1.facts[1].source = 'zzz'; },
    'pilastro sconosciuto': (d) => { d.cantons.UR.pillars.p9 = d.cantons.UR.pillars.p1; delete d.cantons.UR.pillars.p1; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const data = fixture();
    mutate(data);
    assert.deepEqual(cantonEvergreenDossierTopics(['UR'], { data, now: NOW }), [], name);
    assert.ok(validateCantonEvergreenDossiers(data, { now: NOW }).errors.length > 0, name);
  }
});

test('il brief porta fatti, fonte con data e link ufficiali; vuoto senza dossier', () => {
  const data = fixture();
  const brief = cantonEvergreenDossierBrief('tema canton Uri uno', ['UR'], { data, now: NOW });
  assert.match(brief, /DOSSIER UFFICIALE DEL CANTONE/);
  assert.match(brief, /CHF 240 al mese/);
  assert.match(brief, /\[Fonte: UFAS, verificata il 2026-11-28\]/);
  assert.match(brief, /\[UFAS\]\(https:\/\/www\.bsv\.admin\.ch\/x\.pdf\)/);
  assert.equal(cantonEvergreenDossierBrief('tema canton Nidvaldo uno', ['UR'], { data, now: NOW }), '');
  assert.equal(cantonEvergreenDossierBrief('', ['UR'], { data, now: NOW }), '');
});

test('il brief del dossier reale porta un link che il gate YMYL riconosce come ufficiale', () => {
  const data = loadCantonEvergreenDossierData();
  for (const code of STALLED) {
    for (const topic of cantonEvergreenDossierTopics([code], { data, now: NOW })) {
      const brief = cantonEvergreenDossierBrief(topic.keyword, [code], { data, now: NOW });
      assert.ok(brief.length > 0, topic.keyword);
      const links = [...brief.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].map((m) => m[1]);
      assert.ok(links.length >= 1 && links.every(isOfficialSourceUrl), topic.keyword);
      // Un articolo YMYL che cita il primo link supera il controllo della fonte.
      const verdict = checkYmylPublishable({
        id: 'x',
        content: { it: { title: 'Imposta alla fonte e premi cassa malati', excerpt: 'fisco', body1: `Vedi [fonte](${links[0]}).` } },
      });
      assert.ok(!verdict.problems.includes('nessun link a una fonte ufficiale'), topic.keyword);
    }
  }
});

test('lo stato dei sette cantoni: pilastri con dossier ufficiale', () => {
  const data = loadCantonEvergreenDossierData();
  const counts = Object.fromEntries(STALLED.map((code) => [code, usableDossierEntries([code], { data, now: NOW }).length]));
  assert.deepEqual(counts, { GE: 4, JU: 3, NW: 2, OW: 2, UR: 3, VS: 2, ZG: 3 });
});

test('il controllo delle fonti rispetta robots.txt: percorsi vietati a * o al nostro agente', () => {
  const robots = `User-agent: *\nDisallow: /documents/\nDisallow: /*.pdf\n\nUser-agent: GPTBot\nDisallow: /\n`;
  const rules = robotsRulesFor(robots);
  assert.equal(robotsAllows(rules, '/documents/d/scc/x'), false);
  assert.equal(robotsAllows(rules, '/dam/fr/guida.pdf'), false);
  assert.equal(robotsAllows(rules, '/dam/fr/guida.html'), true);
  assert.equal(robotsAllows(robotsRulesFor('User-agent: FrontaliereTicinoBot\nDisallow: /\n'), '/x'), false);
  assert.equal(robotsAllows(robotsRulesFor('User-agent: *\nDisallow:\n'), '/x'), true);
  assert.equal(robotsAllows(robotsRulesFor(''), '/x'), true);
});

test('il Vallese non ha il dossier frontalieri: la fonte cantonale e vietata dal robots.txt', () => {
  const data = loadCantonEvergreenDossierData();
  assert.equal(data.cantons.VS.pillars['frontalieri-francesi-imposizione'], undefined);
});
