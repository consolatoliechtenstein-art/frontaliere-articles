/**
 * canton-news-anchor.test.mjs — l'ancora geografica dello scan cantonale in
 * tedesco e francese (`generator/scripts/lib/canton-news-anchor.mjs`). `node
 * --test`, offline.
 *
 * Cosa prova:
 *   - i titoli REALI che il gate scartava (campione dei feed Google News delle
 *     24 sezioni, 2026-12-04/05) ora sono ancorati al loro cantone;
 *   - demonimi, nomi e forme «Kanton X»/«Stadt X»/«canton de X»/«ville de X»;
 *   - i FALSI AMICI NON ancorano: «Zug» treno, «Bern»/«Bundesbern» politica
 *     federale, «Jura» massiccio, «Freiburg im Breisgau», «Basel III», «Genfer
 *     Konvention», «Uri Geller», «Schwyzerdütsch»;
 *   - `buildCantonProfile(...).anchors` somma la nuova ancora senza cambiare
 *     `isInCantonArea` (che alimenta registro e hub) e senza ancorare un alias
 *     condiviso come «Unterwalden».
 */
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CANTON_NEWS_ANCHOR_CODES,
  findCantonNewsAnchor,
  hasCantonNewsAnchor,
} from '../scripts/lib/canton-news-anchor.mjs';
import { CANTON_DISPLAY_NAMES, buildCantonProfile } from '../scripts/lib/canton-section-profile.mjs';
import { isInCantonArea } from '../scripts/lib/canton-classifier.mjs';

const sectionOf = (code) => `canton-${code.toLowerCase()}`;
const profileOf = (code) => buildCantonProfile(sectionOf(code), { nationalTopicalKeywords: [], nationalAdmissionKeywords: [] });

/** Titoli reali dei feed (R1, 2026-12-04/05) che nominano il cantone e che l'ancora vecchia perdeva. */
const REAL_TITLES = [
  ['ZG', 'Unbekannte verschmieren frisch renoviertes Zuger Schloss'],
  ['ZG', 'Zuger Mitte-Ständerat Peter Hegglin tritt 2027 nicht mehr an'],
  ['LU', 'Mercosur-Gegner scheitern im Luzerner Kantonsrat'],
  ['LU', 'Massnahme gegen Hitze: Luzerns Stadtrat will Sprühnebel-Anlagen aufstellen'],
  ['ZH', 'Zürcher Parteien wollen Sonnenblumen-Bändel überall im Kanton'],
  ['ZH', 'Zürcher Kantonsrat berät Budget 2027: Streit um Bildung, Verkehr und Digitales'],
  ['NE', 'Un troisième candidat pour succéder à Laurent Favre au gouvernement neuchâtelois'],
  ['NE', 'Une intelligence artificielle pour guider les Neuchâtelois en difficultés financières'],
  ['NE', 'Des poissons contaminés aux PFAS dans une rivière neuchâteloise'],
  ['SO', 'Solothurner Unternehmerpreis 2027: Diese drei Newcomer sind nominiert'],
  ['SO', 'Solothurns Grundwasser erholt sich – aber im Gäu weiter nur langsam'],
  ['SG', 'In St.Galler Schulen wird das Handy bald verboten'],
  ['SG', 'St. Galler Kantonsrat beschliesst Auflagen für den Bau von Moscheen'],
  ['GL', 'Glarner Landrat spricht weniger Geld für Lohnerhöhungen'],
  ['GL', 'Abzockerpreise? So teuer ist Parkieren im Glarnerland verglichen mit dem Rest der Schweiz'],
  ['OW', 'Obwaldner Parlament gibt Budget mit Sparauftrag an Regierung zurück'],
  ['UR', 'Urner GLP, SP und Grüne bedauern Nein zu höheren Strassenverkehrssteuern'],
  ['SZ', 'Schwyzer Jäger erlegen 453 Rothirsche und 367 Gämsen'],
  ['SZ', 'Neue Rektorin des Heilpädagogischen Zentrums Ausserschwyz bestimmt'],
  ['TG', 'Thurgauer Parlament beschliesst das Budget für 2027'],
  ['AG', '21 Aargauer Gemeinden erhöhen die Steuern für 2027 – nur vier senken sie'],
  ['GR', 'Bündner SVP fordert eine erneute Steuersenkung'],
  ['GR', 'Spotify Wrapped 2026: Wie bündnerisch ist dein Musikgeschmack?'],
  ['BE', 'Berner Grosser Rat will temporäre Badeverbote bei Hitze'],
  ['BE', 'Die Gewinner*innen des Berner Sozialpreises 2026'],
  ['BE', 'Samichlaus-Auftritt im Berner Rathaus: «Eigentlich seid ihr eine flotte Truppe»'],
  ['FR', 'Neuf moutons tués par le loup et le lynx dans les pâturages fribourgeois en 2026'],
  ['FR', 'Spotify: quel titre est le plus écouté par les Fribourgeois?'],
  ['VD', 'Pourquoi l\'économie vaudoise envoie des signaux d\'alarme'],
  ['VD', 'L\'alliance centriste lance sa campagne pour les élections vaudoises de 2027'],
  ['VS', 'Thomas Burgener, ancien conseiller d\'Etat valaisan, est décédé à 72 ans'],
  ['VS', 'Pour les défenseurs du patrimoine, «de nombreuses communes valaisannes refusent de respecter la loi»'],
  ['APPENZELLO', 'Wer sich in St.Gallen und dem Appenzellerland noch gegen Covid impfen lässt'],
  ['APPENZELLO', 'Innerrhoden beteiligt sich an Justiz-Digitalisierung'],
  ['BASILEA', 'Basler Polizei verstärkt nach Vorfällen ihre Präsenz bei Schulen'],
];

/**
 * Titoli reali con «Zug» NUDO e nessun segnale cantonale specifico nella stessa
 * proposizione: con la prova positiva NON sono piu' ancorati (falso negativo
 * accettato per scelta, vedi il body della PR). Prima della prova positiva lo erano.
 */
const ACCEPTED_FALSE_NEGATIVES = [
  ['ZG', 'Radarkontrollen Zug am 5. Dezember 2026'],
  ['ZG', 'Radarkontrollen Zug am 4. Dezember 2026'],
  ['ZG', 'Zug bleibt Steuerparadies'],
  ['ZG', 'Neuer SBB-Fahrplan: Das ändert sich in Luzern und Zug'],
];

test('titoli reali con «Zug» nudo senza segnale cantonale: falso negativo accettato', () => {
  for (const [code, title] of ACCEPTED_FALSE_NEGATIVES) {
    assert.equal(hasCantonNewsAnchor(code, title), false, `${code}: ${title}`);
  }
  // Gli stessi titoli con un segnale specifico nella stessa proposizione ancorano.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Baar verteilen 150 Millionen – die Nachfrage liegt bei über einer Milliarde'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Wegen Kraneinsatz: Poststrasse in Zug (ZG) in beiden Richtungen gesperrt'), true);
  // Forma locativa (preposizione senza articolo subito prima): ancora senza altro segnale.
  assert.equal(hasCantonNewsAnchor('ZG', 'In Zug finden selbst gut Qualifizierte keinen Job mehr'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Wegen Kraneinsatz: Poststrasse in Zug in beiden Richtungen gesperrt'), true);
});

test('titoli reali dei feed: ora ancorati al cantone della loro sezione', () => {
  for (const [code, title] of REAL_TITLES) {
    assert.equal(hasCantonNewsAnchor(code, title), true, `${code}: ${title}`);
    assert.equal(profileOf(code).anchors(title, 'https://example.invalid/a', 'https://example.invalid/feed'), true, `profilo ${code}: ${title}`);
  }
});

test('le 24 chiavi coincidono con i gruppi URL delle sezioni cantonali', () => {
  assert.deepEqual([...CANTON_NEWS_ANCHOR_CODES].sort(), Object.keys(CANTON_DISPLAY_NAMES).sort());
});

test('demonimi tedeschi e francesi dell\'elenco del compito', () => {
  const cases = {
    ZG: ['Zuger'], BE: ['Berner', 'bernois'], LU: ['Luzerner'], ZH: ['Zürcher'], SO: ['Solothurner'],
    SG: ['St. Galler', 'St.Galler'], GL: ['Glarner'], OW: ['Obwaldner'], NW: ['Nidwaldner'], UR: ['Urner'],
    SZ: ['Schwyzer'], TG: ['Thurgauer'], AG: ['Aargauer'], SH: ['Schaffhauser'], GR: ['Bündner'],
    BASILEA: ['Basler'], APPENZELLO: ['Appenzeller'], VS: ['Walliser', 'valaisan'], FR: ['Freiburger', 'fribourgeois'],
    GE: ['genevois'], VD: ['vaudois'], NE: ['neuchâtelois'], JU: ['jurassien'],
  };
  for (const [code, demonyms] of Object.entries(cases)) {
    for (const d of demonyms) {
      const found = findCantonNewsAnchor(code, `Der ${d} Verein in Bulle entscheidet`);
      assert.equal(found?.kind, 'demonym', `${code}: ${d}`);
    }
  }
});

test('desinenze e genitivo: Zürcherinnen, genevoises, Luzerns', () => {
  assert.equal(hasCantonNewsAnchor('ZH', 'Zürcherinnen streiken'), true);
  assert.equal(hasCantonNewsAnchor('GE', 'Les Genevoises votent'), true);
  assert.equal(hasCantonNewsAnchor('LU', 'Luzerns Budget'), true);
  assert.equal(hasCantonNewsAnchor('VD', 'Les élections vaudoises'), true);
  assert.equal(hasCantonNewsAnchor('ZH', 'Zürich: Neue Regeln'), true);
  assert.equal(hasCantonNewsAnchor('ZH', 'Zuerich: Neue Regeln'), true);
});

test('forme formali: Kanton X, Stadt X, canton de X, ville de X', () => {
  const formal = [
    ['BE', 'Kanton Bern senkt die Steuern'],
    ['BE', 'Die Stadt Bern erhöht die Kulturgelder'],
    ['BE', 'Le canton de Berne réduit les impôts'],
    ['BE', 'La ville de Berne ferme la route'],
    ['ZG', 'Kanton Zug erhöht den Steuerfuss'],
    ['ZG', 'Stadt Zug baut ein neues Schulhaus'],
    ['ZG', 'Der Zug entgleist im Kanton Zug'],
    ['FR', 'Kanton Freiburg erhöht die Prämienverbilligung'],
    ['FR', 'Stadt Freiburg plant ein neues Quartier in Bulle'],
    ['FR', 'Le canton de Fribourg adopte son budget'],
    ['JU', 'Kanton Jura erhöht den Mindestlohn'],
    ['JU', 'Le canton du Jura adopte son budget'],
    ['JU', 'La République et canton du Jura publie un communiqué'],
    ['UR', 'Kanton Uri senkt die Steuern'],
    ['UR', 'Le canton d\'Uri adopte son budget'],
  ];
  for (const [code, text] of formal) {
    assert.equal(hasCantonNewsAnchor(code, text), true, `${code}: ${text}`);
  }
  assert.equal(findCantonNewsAnchor('BE', 'Kanton Bern senkt die Steuern')?.kind, 'formal');
});

test('«Zug» treno: non e\' il cantone', () => {
  const trains = [
    'Der Zug entgleist bei Zürich',
    'Zug entgleist: Strecke gesperrt',
    'Im Zug nach Basel gestürzt',
    'Zug nach Luzern fällt aus',
    'Passagiere im Zug eingeschlossen',
    'Zug erfasst Auto auf Bahnübergang',
    'Ein Zug der SBB hat Verspätung',
    'Zug um Zug zum Erfolg',
    'Jetzt ist der Bundesrat am Zug',
    'Das Parlament kommt zum Zug',
    'Neuer Güterzug fährt durch den Gotthard',
    'Zug verliert zwei Waggons',
    'Zug: Waggonladung beschädigt',
  ];
  for (const text of trains) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Il treno non ancora nemmeno quando e' nominato un altro cantone.
  assert.equal(hasCantonNewsAnchor('LU', 'Der Zug entgleist bei Zürich'), false);
});

test('confine del titolo e locuzione locativa «rund um Zug»', () => {
  for (const text of [
    'Zug: Der Stadtrat plant neue Wohnungen in Cham',
    'Zug – Der Stadtrat plant neue Wohnungen in Cham',
    'Rund um Zug und Baar entstehen neue Wohnungen',
    'RUND UM Zug: Neue Wohnungen in Baar geplant',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // L'articolo dopo i due punti non rende cantonale un titolo che parla del treno.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Der Zug entgleist auf der Strecke'), false);
  // La locuzione «Zug um Zug» resta esclusa: «um» non viene rimosso dal blocco.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug um Zug zum Erfolg'), false);
});

test('«Zug» nudo: Fahrplan generico, orari e ritardi sono contesto ferroviario', () => {
  // Rilievo della review: «Fahrplan» generico e «später» non erano nel lessico.
  for (const text of [
    'Fahrplan: Zug kommt 20 Minuten später',
    'Zug kommt 20 Minuten später',
    'Zug mit 5 Minuten Verspätung',
    'Zug mit Abfahrt um 8 Uhr',
    'Zug: Ankunft in Zürich um 9 Uhr',
    'Zug kommt pünktlich an',
    'Zug fährt um 8 Uhr ab',
    'Zug hält in Baar',
    'Fahrplan 2027: Zug mit neuem Halt',
    'Zug: Neuer Fahrplan ab Dezember',
    'Fahrplanwechsel: Zug fährt öfter',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // «später», «kommt», «bleibt» da soli non sono ferroviari.
  for (const text of [
    'Zug: Entscheid in Baar kommt später',
    'Zug: Gemeinde Cham entscheidet später über das Budget',
    'Zug und Cham bleiben Steuerparadies',
    'Zug und Baar verteilen 150 Millionen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Senza un segnale cantonale specifico gli stessi titoli non ancorano (prova positiva).
  for (const text of [
    'Zug bleibt Steuerparadies',
    'Radarkontrollen Zug am 5. Dezember 2026',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // «Zug» a inizio frase + verbo istituzionale di un elenco chiuso (forma di cronaca del cantone).
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug verteilt 150 Millionen'), true);
  // «Zug» a inizio titolo seguito da «:» o da un trattino e' la citta' (forma locativa).
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Entscheid kommt später'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Gemeinde entscheidet später über das Budget'), true);
});

test('«Zug» nudo: contesti ferroviari come «im Fernverkehr» non ancorano, «Verkehr» da solo si', () => {
  // Rilievo della review: «Zug im Fernverkehr» passava perche' «im» non e' bloccato
  // e il lessico ferroviario non nominava il traffico di linea.
  for (const text of [
    'Zug im Fernverkehr',
    'Zug im Regionalverkehr',
    'Zug in der Nahverkehr-Strategie',
    'Zug im Güterverkehr stark gefragt',
    'Zug im Fernverkehrsnetz der Zukunft',
    'Zug mit Taktfahrplan und Halbstundentakt',
    'Zug auf der Zugverbindung nach Zürich',
    'Zug im S-Bahn-Takt',
    'Zug im ICE-Netz',
    'Zug: SBB-Fahrplan ändert sich',
    'Zug: Ersatzbus für Linie 2',
    'Zug: Bahnübergänge werden gesichert',
    'Zug in der Eisenbahn-Debatte',
    'Zug mit dem Intercity-Konzept',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // «Verkehr» non e' ferroviario: sono notizie di Zugo.
  for (const text of [
    'Zug: Verkehrschaos nach Unfall in Baar',
    'Verkehr in Zug und Cham: Neue Tempo-30-Zonen kommen',
    'Zug: Mehr Verkehr auf der Autobahn bei Baar erwartet',
    'Zug ZG: Verkehr im Zentrum wegen Baustelle gesperrt',
    'Zug: Lokale Firmen in Cham wachsen',
    'Zug: Trainer des EV Zug entlassen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Un'altra frase con lessico ferroviario non spegne la menzione.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Baar verteilen 150 Millionen. Der Fernverkehr der SBB wird ausgebaut.'), true);
});

test('esclusioni dei falsi amici: spazio, trattino, trattino Unicode e composti', () => {
  const pairs = [
    ['BE', ['Berner Konvention', 'Berner-Konvention', 'Berner\u2011Konvention', 'Berner\u2013Konvention', 'Bernerkonvention', 'Berner Sennenhund', 'Berner-Sennenhund', 'Berner\u2011Sennenhund', 'Convention de Berne', 'Convention-de-Berne']],
    ['BASILEA', ['Basel III', 'Basel-III', 'Basel\u2011III', 'Basel 3', 'Basel-3', 'Basler Komitee', 'Basler-Komitee', 'Basler\u2011Komitee', 'Basler Ausschuss', 'Art Basel Miami', 'Art-Basel-Miami', 'Comité de Bâle', 'Bâle III', 'Bâle-III']],
    ['GE', ['Genfer Konvention', 'Genfer-Konvention', 'Genfer\u2011Konvention', 'Genfer Flüchtlingskonvention', 'Genfer-Atomgespräche', 'Convention de Genève', 'Conventions-de-Genève', 'Accords de Genève']],
    ['VS', ['Wallis and Futuna', 'Wallis-und-Futuna', 'Wallis\u2011et\u2011Futuna', 'Wallis & Futuna', 'Wallis&Futuna', 'Wallis-&-Futuna']],
    ['JU', ['Arc jurassien', 'Arc-jurassien', 'Arc\u2011jurassien', 'Chaîne jurassienne', 'Massif-jurassien']],
    ['NE', ['Neuenburg am Rhein', 'Neuenburg-am-Rhein', 'Neuenburg\u2011am\u2011Rhein']],
    ['TI', ['Parco del Ticino', 'Parco-del-Ticino', 'Boffalora sopra Ticino', 'fiume Ticino', 'fiume-Ticino']],
    ['FR', ['Freiburg im Breisgau', 'Freiburg-im-Breisgau', 'Freiburg\u2011im\u2011Breisgau', 'Freiburg i. Br.', 'Freiburg i.Br.', 'Fribourg-en-Brisgau']],
  ];
  for (const [code, phrases] of pairs) {
    for (const phrase of phrases) {
      assert.equal(hasCantonNewsAnchor(code, `Wichtige Nachrichten: ${phrase} wird diskutiert`), false, `${code}: ${phrase}`);
    }
  }
  // L'esclusione non cancella il cantone quando il testo lo nomina altrove.
  assert.equal(hasCantonNewsAnchor('BE', 'Berner-Konvention: Der Berner Grosse Rat berät den Wolf'), true);
  assert.equal(hasCantonNewsAnchor('GE', 'Genfer-Konvention: Genfer Regierung reagiert'), true);
  assert.equal(hasCantonNewsAnchor('BASILEA', 'Basel-III: Basler Kantonalbank passt Kapital an'), true);
});

test('«Bern»/«Bundesbern»: la politica federale non e\' il cantone', () => {
  const federal = [
    'Bundesbern streicht Subventionen für die Landwirtschaft',
    'Bern will die Zuwanderung begrenzen',
    'Entscheid aus Bern: Der Bundesrat lehnt die Initiative ab',
    'Le Conseil fédéral à Berne veut limiter les frontaliers',
    'Berne et Bruxelles négocient un accord',
    'Bundesrat und Bern uneins über die Armeebotschaft',
  ];
  for (const text of federal) {
    assert.equal(hasCantonNewsAnchor('BE', text), false, text);
  }
  assert.equal(hasCantonNewsAnchor('BE', 'Der Berner Sennenhund gewinnt den Preis'), false);
  assert.equal(hasCantonNewsAnchor('BE', 'Die Berner Konvention schützt Wölfe'), false);
  assert.equal(hasCantonNewsAnchor('BE', 'La Convention de Berne protège le loup'), false);
});

test('«Jura»: massiccio e Jura bernese non sono il cantone', () => {
  const notJu = [
    'Le Jura français est recouvert de neige',
    'Randonnée dans l\'arc jurassien',
    'Le massif jurassien accueille des lynx',
    'Un accident dans le Jura bernois',
    'Un tremblement de terre secoue le Jura souabe',
    'Il giudice giura fedeltà',
  ];
  for (const text of notJu) {
    assert.equal(hasCantonNewsAnchor('JU', text), false, text);
  }
});

test('«Freiburg» tedesco e Friburgo in Brisgovia non sono il cantone', () => {
  const notFr = [
    'Freiburg im Breisgau eröffnet ein neues Stadion',
    'Der SC Freiburg gewinnt in der Bundesliga',
    'Stadt Freiburg in Baden-Württemberg erhöht die Gebühren',
    'Freiburg i. Br. plant einen neuen Radweg',
    'Fribourg-en-Brisgau accueille un colloque',
    'Freiburger Studenten im Schwarzwald unterwegs',
    'Freiburg verbietet Laubbläser',
  ];
  for (const text of notFr) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
});

/** Come la run: titolo e sommario incollati con uno spazio. */
const withLead = (headline, lead) => `${headline} ${lead}`;

test('«Freiburg»: la guardia guarda la frase della menzione, non il lead intero', () => {
  // Rilievo della review: una menzione estranea nel lead non deve spegnere il match svizzero.
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Freiburger Staatsrat erhöht die Prämienverbilligung für Familien',
      'Der Staatsrat hat das Budget verabschiedet. Im Sport gewinnt der Verein in der Bundesliga gegen Bayern München.',
    )),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Freiburger Regierung erhöht die Prämienverbilligung für Familien in Bulle und Murten, die Vorlage kommt im Frühling vors Parlament',
      'Beim Fussball spielt Deutschland eine Rolle, die Bundesliga ist weit weg.',
    )),
    true,
  );
  assert.equal(hasCantonNewsAnchor('FR', withLead('Stadt Freiburg in Murten baut ein neues Schulhaus für 300 Kinder im Quartier Schönberg', 'Auch die Bundesliga ist ein Thema in Deutschland.')), true);
  // Nel contesto della menzione la guardia scatta ancora.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Spieler in der Bundesliga überzeugen'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'SC Freiburg gewinnt in der Bundesliga'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'SC Freiburg gewinnt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Die Stadt Freiburg in Baden-Württemberg erhöht die Gebühren'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Studenten im Schwarzwald unterwegs'), false);
  // Una menzione guardata non cancella una seconda, non guardata, piu' lontana.
  assert.equal(
    hasCantonNewsAnchor('FR', 'Freiburger Spieler in der Bundesliga überzeugen. Die Freiburger Regierung in Bulle hat gestern das Budget verabschiedet'),
    true,
  );
});

test('«Freiburg» debole: serve un segnale POSITIVO svizzero o cantonale nel contesto', () => {
  // Rilievo della review: l'assenza di indizi tedeschi non prova Friburgo svizzera.
  for (const text of [
    'Stadt Freiburg plant ein neues Quartier',
    'Freiburger Regierung erhöht die Gebühren für Familien',
    'Freiburger Stadtrat beschliesst das Budget 2027',
    'Freiburger Studierende protestieren gegen die Mieten',
    'Stadt Freiburg erhöht die Parkgebühren ab Januar',
    // Un «Kanton» GENERICO non e' un segnale: puo' essere un altro cantone (rilievo della review).
    'Freiburger Regierung erhöht die Gebühren im Kanton',
    'Freiburger Unternehmen protestieren gegen Steuerplan im Kanton Aargau',
    'Stadt Freiburg plant ein neues Quartier im Kanton',
    'Freiburger Verein im Kanton Bern feiert Jubiläum',
    'Les Freiburger du canton de Vaud',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // Con un segnale positivo SPECIFICO nella stessa proposizione (Kanton Freiburg, comuni, distretti) ancora.
  for (const text of [
    'Freiburger Fussballer überzeugen in Bulle',
    'Freiburger Verein in Düdingen feiert Jubiläum',
    'Freiburger Gemeinden im Sensebezirk fusionieren',
    'Freiburger Staatsrat beschliesst das Budget',
    'Freiburger Regierungsrat und Kantonspolizei im Einsatz',
    'Freiburger Unternehmen protestieren gegen Steuerplan im Kanton Freiburg',
    'Freiburger Bauern in Murten klagen über die Preise',
    'Stadt Freiburg im Sensebezirk erhöht die Parkgebühren',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  }
  // Il segnale positivo non scavalca la guardia negativa nel contesto della menzione.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Spieler in der Bundesliga, ein Schweizer Trainer'), false);
  // Il segnale positivo deve essere VICINO alla menzione, non in un'altra frase.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Regierung erhöht die Gebühren. In Bulle bleibt alles gleich.'), false);
  // Nome inequivocabile e riferimenti espliciti restano forti, senza altro segnale.
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg: Neues Quartier geplant'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg plant ein neues Quartier'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Les Fribourgeois votent'), true);
});

test('«Freiburg» debole con fonte a scope FR: l\'ancora vecchia del profilo resta', () => {
  // Il gate composito ancora gia' qualunque testo di una fonte con scope FR o del filtro per cantone.
  const fr = profileOf('FR');
  assert.equal(fr.anchors('Freiburger Regierung erhöht die Gebühren', 'https://example.invalid/a', 'https://example.invalid/feed'), false);
  assert.equal(fr.anchors('Freiburger Regierung erhöht die Gebühren', 'https://example.invalid/a', 'https://example.invalid/feed', 'FR'), true);
});

test('«Freiburg»: un riferimento cantonale esplicito prevale sulla guardia', () => {
  for (const text of [
    'Kanton Freiburg setzt auf Deutschland und die Bundesliga',
    'Freiburger Kantonsrat besucht ein Bundesliga-Spiel in Deutschland',
    'Freiburger Staatsrat reist nach Baden-Württemberg',
    'Le canton de Fribourg accueille un match de Bundesliga',
    'Fribourg: Deutschland und Baden-Württemberg investieren in den Kanton',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  }
  assert.equal(findCantonNewsAnchor('FR', 'Kanton Freiburg setzt auf Deutschland')?.kind, 'explicit');
});

test('«Zug» nudo: il lessico ferroviario conta solo nel contesto della menzione', () => {
  // Stesso caso del rilievo: lessico da treno in un'altra frase o lontano dalla menzione.
  assert.equal(
    hasCantonNewsAnchor('ZG', withLead(
      'Zug und Baar verteilen 150 Millionen Franken an Unternehmen',
      'Die Regierung hat den Beschluss gefasst. Die SBB bauen den Bahnhof und die Gleise um.',
    )),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('ZG', withLead(
      'Zug und Baar verteilen 150 Millionen Franken an Unternehmen und Gemeinden im ganzen Kanton, die Nachfrage ist gross',
      'Gleichzeitig meldet die SBB Verspätungen auf der Strecke.',
    )),
    true,
  );
  // Nel contesto della menzione resta treno.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: SBB meldet Störung auf der Strecke'), false);
  // «SBB» e' a 8 parole dalla menzione: fuori dal contesto locale, e il titolo nomina davvero Zugo.
  assert.equal(hasCantonNewsAnchor('ZG', 'Neuer SBB-Fahrplan: Das ändert sich in Luzern, Baar und Zug'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'SBB-Fahrplan: Das ändert sich in Zug'), false);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Zug entgleist', 'Die Lok kippt auf die Seite.')), false);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Der Zug nach Basel', 'Die SBB melden eine Verspätung.')), false);
  // Ogni menzione si giudica da sola: la seconda, senza lessico da treno, ancora.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: SBB meldet Störung. In Zug und Baar verteilt der Kanton Geld an Firmen'), true);
});

test('«Basel» (BS e BL nello stesso gruppo) contro Basilea III e gli omonimi', () => {
  for (const text of [
    'Basel: Neue Tramlinie eröffnet',
    'Basel-Landschaft erhöht den Steuerfuss',
    'Kanton Basel-Stadt senkt die Prämien',
    'Baselbieter Regierung beschliesst Budget',
    'Le canton de Bâle-Campagne adopte son budget',
  ]) {
    assert.equal(hasCantonNewsAnchor('BASILEA', text), true, text);
  }
  for (const text of [
    'Die Banken erfüllen Basel III',
    'Basel IV belastet die Kapitalquoten',
    'Das Basler Komitee veröffentlicht neue Regeln',
    'Les règles de Bâle III entrent en vigueur',
    'Art Basel Miami Beach öffnet seine Tore',
    'Christian Bale spielt die Hauptrolle',
  ]) {
    assert.equal(hasCantonNewsAnchor('BASILEA', text), false, text);
  }
  assert.equal(hasCantonNewsAnchor('ZH', 'Basel: Neue Tramlinie eröffnet'), false, 'Basel non ancora Zurigo');
});

test('«St. Gallen» citta\' e cantone ancorano SG; St. Gallenkirch no', () => {
  assert.equal(hasCantonNewsAnchor('SG', 'Stadt St. Gallen baut ein neues Schulhaus'), true);
  assert.equal(hasCantonNewsAnchor('SG', 'Kanton St. Gallen erhöht den Steuerfuss'), true);
  assert.equal(hasCantonNewsAnchor('SG', 'St.Gallen: Neue Regeln für Velofahrer'), true);
  assert.equal(hasCantonNewsAnchor('SG', 'Sankt Gallen: Neue Regeln für Velofahrer'), true);
  assert.equal(hasCantonNewsAnchor('SG', 'Skiunfall in St. Gallenkirch im Montafon'), false);
  assert.equal(hasCantonNewsAnchor('SG', 'Fest Gallen'), false);
  assert.equal(hasCantonNewsAnchor('APPENZELLO', 'Kanton St. Gallen erhöht den Steuerfuss'), false);
});

test('altri omonimi: Genfer Konvention, Uri Geller, Schwyzerdütsch, Neuenburg am Rhein, Lucerne, Wallis', () => {
  assert.equal(hasCantonNewsAnchor('GE', 'Die Genfer Konvention schützt Flüchtlinge'), false);
  assert.equal(hasCantonNewsAnchor('GE', 'La Convention de Genève est violée'), false);
  assert.equal(hasCantonNewsAnchor('UR', 'Uri Geller verbiegt wieder Löffel'), false);
  assert.equal(hasCantonNewsAnchor('SZ', 'Schwyzerdütsch wird zum Schulfach'), false);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg am Rhein erhält eine neue Brücke'), false);
  assert.equal(hasCantonNewsAnchor('LU', 'Lucerne ist reich an Eiweiss'), true, 'iniziale maiuscola: la citta\' francese/inglese');
  assert.equal(hasCantonNewsAnchor('LU', 'La culture de la lucerne progresse'), false, 'minuscola: la pianta');
  assert.equal(hasCantonNewsAnchor('VS', 'Wallis and Futuna wählt ein neues Parlament'), false);
  assert.equal(hasCantonNewsAnchor('TI', 'Il fiume Ticino esonda a Pavia'), false);
  assert.equal(hasCantonNewsAnchor('TI', 'Il Parco del Ticino ospita nuove specie'), false);
});

test('alias condiviso Unterwalden e feed regionali: nessuna ancora da soli', () => {
  for (const code of ['NW', 'OW']) {
    assert.equal(hasCantonNewsAnchor(code, 'Unterwalden: Ski-Asse starten im Winter'), false, code);
    assert.equal(profileOf(code).anchors('Unterwalden: Ski-Asse starten im Winter', 'https://www.unterwalden24.ch/ski', 'https://www.unterwalden24.ch/feed/'), false, code);
  }
  assert.equal(hasCantonNewsAnchor('OW', 'Wildunfall-Gefahr im Herbst in Ob- und Nidwalden'), true);
  assert.equal(hasCantonNewsAnchor('NW', 'Wildunfall-Gefahr im Herbst in Ob- und Nidwalden'), true);
});

test('nessun cantone ancora il testo di un altro', () => {
  const text = 'Zürcher Parteien wollen Sonnenblumen-Bändel überall im Kanton';
  const hits = CANTON_NEWS_ANCHOR_CODES.filter((code) => hasCantonNewsAnchor(code, text));
  assert.deepEqual(hits, ['ZH']);
  assert.equal(profileOf('GR').anchors(text, 'https://example.invalid/a', 'https://example.invalid/feed'), false);
  assert.deepEqual(
    CANTON_NEWS_ANCHOR_CODES.filter((code) => hasCantonNewsAnchor(code, 'Schaffhauser Polizei meldet neue Informationen aus Thayngen')),
    ['SH'],
  );
});

test('input vuoti o codici ignoti: nessuna ancora, nessuna eccezione', () => {
  assert.equal(findCantonNewsAnchor('ZH', ''), null);
  assert.equal(findCantonNewsAnchor('ZH', null), null);
  assert.equal(findCantonNewsAnchor('XX', 'Zürcher Parteien'), null);
  assert.equal(findCantonNewsAnchor(undefined, 'Zürcher Parteien'), null);
});

test('isInCantonArea condivisa non e\' toccata: continua a non vedere il demonimo tedesco', () => {
  // Alimenta il campo `canton` del registro e gli hub: la nuova ancora vive solo nel gate dello scan.
  assert.equal(isInCantonArea('ZG', 'Zuger Schloss verschmiert'), false);
  assert.equal(profileOf('ZG').isLocalArea('Zuger Schloss verschmiert'), false);
  assert.equal(profileOf('ZG').anchors('Zuger Schloss verschmiert', 'https://example.invalid/a'), true);
});

test('«Freiburg» debole: la guardia tedesca vale sulla stessa finestra del segnale svizzero', () => {
  // Rilievo della review: guardia a ±6 parole, segnale positivo a ±10.
  // «Bundesliga» a 8 parole dalla menzione, «Bulle» a 4: prima ancorava.
  for (const text of [
    'Freiburger Fans feiern in Bulle am Samstag nach dem Spiel Bundesliga',
    'Freiburger Fans feiern in Bulle am Samstag nach Spiel der Bundesliga weiter',
    'Stadt Freiburg Gemeinderat in Murten diskutiert am Dienstag über Parkplätze Baden-Württemberg',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // Stessa distanza ma senza indizio tedesco: il segnale svizzero basta.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans feiern in Bulle am Samstag nach dem Spiel Sieg'), true);
  // Un indizio tedesco OLTRE la finestra larga non conta.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans feiern in Bulle am Samstag nach dem Spiel und dem Fest mit allen Freunden aus Bundesliga'), true);
});

test('«Fribourg-en-Brisgau»: i trattini Unicode (U+2010-U+2015, U+2212) valgono come ASCII', () => {
  // Rilievo della review: `prepare()` non normalizzava i trattini.
  for (const dash of ['-', '‐', '‑', '‒', '–', '—', '―', '−']) {
    const text = `Fribourg${dash}en${dash}Brisgau: nouveau stade`;
    assert.equal(hasCantonNewsAnchor('FR', text), false, JSON.stringify(text));
  }
  // Il cantone resta ancorato quando nominato altrove nello stesso testo.
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg‑en‑Brisgau: nouveau stade. Le canton de Fribourg réagit'), true);
});

test('review RV-3: CHF non prova Friburgo, «Zug» seguito da preposizione resta ancorabile', () => {
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Verein zahlt 5000 CHF für das Stadion'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg plant ein neues Quartier mit 40 Millionen CHF'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg plant ein neues Quartier in Düdingen mit 40 Millionen CHF'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Baar auf Platz eins im Steuervergleich'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug ZG aus dem Steuerranking gestrichen'), true);
  // Senza segnale cantonale specifico: falso negativo accettato (prova positiva).
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug auf Platz eins im Steuervergleich'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug aus dem Steuerranking gestrichen'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'der Zug aus Zürich hatte Verspätung'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug um Zug zum Erfolg'), false);
});

test('review RV-3 (2): strip su tutti i gap, Zuger Zug ferroviario, St. Gallen-Kirch', () => {
  for (const t of ['Art Basel-Miami', 'Art Basel Miami Beach', 'Art Basel-Miami-Beach', 'Art Basel Hong Kong']) {
    assert.equal(hasCantonNewsAnchor('BASILEA', t), false, t);
  }
  assert.equal(hasCantonNewsAnchor('BASILEA', 'Art Basel-Miami: Basler Galerie im Kanton Basel-Stadt zeigt Werke'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Zug entgleist, Fahrplan angepasst'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Regierung senkt die Steuern'), true);
  assert.equal(hasCantonNewsAnchor('SG', 'St. Gallen-Kirch feiert Dorffest'), false);
  assert.equal(hasCantonNewsAnchor('SG', 'St. Gallen erhöht die Steuern'), true);
});

test('review RV-3 (3): trattato di Basilea, «Zug» direzionale, Friburgo con legame locale', () => {
  for (const t of ['Convention de Bâle sur les déchets', 'Les conventions de Bâle et de Stockholm', 'Basler Übereinkommen über Abfälle', 'Basel Convention on waste', 'Convenzione di Basilea sui rifiuti']) {
    assert.equal(hasCantonNewsAnchor('BASILEA', t), false, t);
  }
  assert.equal(hasCantonNewsAnchor('BASILEA', 'Bâle-Ville adopte le budget'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug in Richtung Basel fährt ab'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug aus Zürich kommt verspätet an'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug aus Basel fährt ein'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Cham auf Platz eins im Steuervergleich'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Staatsrat beschliesst das Budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Nachrichten melden Rekord'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Die Freiburger Altstadt lockt Touristen, auch aus der Schweiz'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Altstadt in der Schweiz beliebt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Gemeinden fusionieren, Bern schaut zu'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Vereine in Bulle feiern'), true);
});

test('prova positiva (review 01:50Z): i due controesempi non ancorano, i segnali specifici si', () => {
  // Controesempi della review: nessun segnale cantonale specifico, nessuna ancora.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug auf der Strecke fällt aus; ÖV betroffen'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Unternehmen protestieren gegen Steuerplan im Kanton Aargau'), false);
  assert.equal(hasCantonNewsAnchor('AG', 'Freiburger Unternehmen protestieren gegen Steuerplan im Kanton Aargau'), true);
  // Segnali specifici: ancora.
  assert.equal(hasCantonNewsAnchor('ZG', 'Der Zuger Regierungsrat senkt die Steuern'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg erhöht die Prämienverbilligung'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Staatsrat beschliesst das Budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Unfall in Bulle (FR): Zwei Verletzte'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Unfall in Baar (ZG): Zwei Verletzte'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Einbruch in Cham ZG: Täter flüchtig'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kantonspolizei Zug sucht Zeugen'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug ZG: Neue Ampel am Postplatz'), true);
  // «(FR)» da sola non e' il cantone: la Francia, o un comune estraneo.
  assert.equal(hasCantonNewsAnchor('FR', 'Match in Paris (FR): Lyon gewinnt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Gesperrt: Strasse in Marly (FR)'), false);
});

test('prova positiva: «Kanton» e «canton» generici non bastano, serve il nome di QUEL cantone', () => {
  for (const text of [
    'Freiburger Verein im Kanton Bern feiert Jubiläum',
    'Freiburger Studenten im Kanton protestieren',
    'Zug im Kanton Luzern: Neuer Fahrplan',
    'Zug hat 150 Millionen an alle Gemeinden im Kanton verteilt',
    'Stadt Freiburg im Kanton Aargau erhöht die Gebühren',
  ]) {
    assert.equal(hasCantonNewsAnchor(text.startsWith('Zug') ? 'ZG' : 'FR', text), false, text);
  }
});

test('prova positiva: il segnale deve stare nella STESSA proposizione di «Zug»', () => {
  // Segnale in un'altra proposizione (punto, punto e virgola): non lega «Zug».
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug hat 150 Millionen verteilt. Die Gemeinde Baar baut ein Schulhaus.'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug hat 150 Millionen verteilt; in Baar wird gebaut'), false);
  // Elenco con virgole: stessa proposizione.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug, Baar und Cham verteilen 150 Millionen'), true);
  // Segnale oltre la finestra di 10 parole: no.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug hat zwei drei vier fünf sechs sieben acht neun zehn elf Millionen in Baar'), false);
});

test('prova positiva: un omonimo di un altro paese non e\' il segnale', () => {
  // Guardia di geografia contraddittoria (review 02:43Z): Cham accanto a un riferimento estero non lega «Zug».
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Cham in Bayern: Neue Strasse eröffnet'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Cham in Bayern: Neue Strasse eröffnet'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Baar im Schwarzwald: Neue Strasse eröffnet'), false);
});

test('«Zug» locativo (grammatica): preposizione senza articolo, inizio titolo con «:», apposizione dopo virgola', () => {
  for (const text of [
    'Unfall in Zug: Zwei Verletzte',
    'Neue Ausstellung nach Zug geholt',
    'Konzert aus Zug begeistert das Publikum',
    'Unfall bei Zug: Autofahrer verletzt',
    'Preise ab Zug gesenkt',
    'Neues Angebot für Zug vorgestellt',
    'Neue Stelle um Zug herum geschaffen',
    'Zug: Wohnungen werden teurer',
    'Zug – Wohnungen werden teurer',
    'Einbruch in Villa gemeldet, Zug.',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Articolo, determinativo o aggettivo flesso davanti: il treno, mai la citta'.
  for (const text of [
    'Mann im Zug beschimpft Reisende',
    'Der Zug nach Baar bleibt stehen',
    'Frau steigt in den Zug ein',
    'Fahrgäste warten auf den Zug',
    'Neue Regeln für den Zug',
    'Ein Zug bleibt liegen',
    'Mit dem Zug in die Ferien',
    'Ausflug mit dem Zug nach Cham',
    'Schneller Zug fällt aus',
    'S-Bahn-Zug bleibt liegen',
    'Regeln für schnelle Zug-Verbindungen',
    'Preise für den Zug erhöht',
    'Stau um den Zug',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Contesti ferroviari e moto con destinazione: vietati anche con la preposizione.
  for (const text of [
    'Unfall in Zug: SBB meldet Verspätung',
    'Zug: Zug entgleist, Fahrplan angepasst',
    'Unfall in Zug mit Lokführer',
    'Direktverbindung nach Zug und Zürich neu im Fahrplan',
    'Neue Direktverbindung nach Zug und Zürich HB',
    'Zug fährt nach Luzern ab',
    'Zug um Zug zum Erfolg',
    'Zug auf der Strecke fällt aus; ÖV betroffen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
});

test('«Zug» a inizio frase + verbo istituzionale di un elenco chiuso', () => {
  for (const text of [
    'Zug verteilt 150 Millionen – die Nachfrage liegt bei über einer Milliarde',
    'Zug will 900 Millionen Franken mit einem Zukunftskapital sichern',
    'Zug respektiert Thomas Aeschi – aber liebt ihn nicht',
    'Zug beschliesst ein neues Budget',
    'Zug beschließt ein neues Budget',
    'Zug senkt die Steuern',
    'Zug erhöht die Gebühren',
    'Zug plant ein neues Quartier',
    'Zug lehnt die Vorlage ab',
    'Zug schreibt die Stelle aus',
    'Zug führt eine Abgabe ein',
    'Zug gewinnt den Standortwettbewerb',
    'Zug zahlt mehr an den Finanzausgleich',
    'Zug verzichtet auf eine Steuererhöhung',
    'Zug investiert in Schulen',
    'Zug sucht neue Wege',
    'Zug prüft ein Verbot',
    // Avverbio in mezzo.
    'Zug will auch Wohnungen fördern',
    'Zug plant jetzt neue Wohnungen',
    // Seconda frase.
    'Das Budget steht. Zug beschliesst die Steuersenkung',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Verbi del treno: nessuno e' in elenco.
  for (const text of [
    'Zug fällt aus',
    'Zug hält in Baar',
    'Zug fährt in Richtung Luzern',
    'Zug fährt um 8 Uhr ab',
    'Zug steht still',
    'Zug entgleist',
    'Zug bleibt stehen',
    'Zug kollidiert mit Auto',
    // Lessico ferroviario e blocchi di moto prioritari anche con un verbo istituzionale.
    'Zug verteilt Passagiere auf Ersatzbusse',
    'Zug setzt Ersatzbus ein',
    'Zug plant neuen Fahrplan',
    'Zug sucht Fahrgäste',
    'Zug führt Zugbegleiter ein',
    // Non a inizio frase, con articolo o aggettivo, oppure verbo non in elenco.
    'Der Zug verteilt Werbung',
    'Schneller Zug will Rekord',
    'Zug macht Pause',
    'Neu: der Zug will mehr Platz',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Il verbo dev'essere subito dopo (al piu' un avverbio): «Zug auf der Strecke fällt aus».
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug auf der Strecke fällt aus; ÖV betroffen'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Heute wird Zug im Radio erwähnt und will mehr'), false);
});

test('review 02:43Z (1): «Zug:» e «Zug –» a inizio titolo applicano le guardie ferroviarie al testo dopo il separatore', () => {
  for (const text of [
    'Zug: fällt aus',
    'Zug – fällt aus',
    'Zug: fällt heute aus',
    'Zug: fällt komplett aus',
    'Zug: steht still',
    'Zug – steht seit Stunden still',
    'Zug: entgleist bei der Einfahrt',
    'Zug: verspätet sich',
    'Zug: hält nicht mehr',
    'Zug: verkehrt nur bis Zürich',
    'Zug: fährt später ab',
    'Zug: rollt ohne Lokführer',
    'Zug: bremst abrupt',
    'Zug: kollidiert mit Auto',
    'Zug: Ausfall am Morgen',
    'Zug: Störung im Pendlerverkehr',
    'Zug: Verspätung wegen Weichenstörung',
    'Zug: Weiche defekt',
    'Zug: Gleis gesperrt',
    'Zug: Lokführer fehlen',
    'Zug: Zugbegleiter streiken',
    'Zug: Fahrplan wird angepasst',
    'Zug: Perron wird gesperrt',
    'Zug: Bahnsteig wird umgebaut',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  for (const text of [
    'Zug: Regierungsrat beschliesst neue Steuern',
    'Zug – Regierungsrat beschliesst neue Steuern',
    'Zug: Budget fällt besser aus als erwartet',
    'Zug: Gemeinde hält am Steuerfuss fest',
    'Zug: Der Stadtrat plant neue Wohnungen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
});

test('review 02:43Z (2): geografia contraddittoria nella stessa proposizione invalida un segnale che e\' anche un toponimo estero', () => {
  for (const text of [
    'Zug und Cham in Bayern',
    'Zug und Cham im Landkreis Cham in der Oberpfalz',
    'Zug und Cham in Deutschland',
    'Zug und Cham in Österreich',
    'Zug und Menzingen in Baden-Württemberg',
    'Zug und Cham in Frankreich',
    'Zug und Cham in der Lombardei',
    // La classe: ogni comune del cantone, non solo gli omonimi noti (review 03:26Z).
    'Zug meldet Unfall in Baar in Bayern',
    'Zug und Baar in Deutschland',
    'Zug, Baar und Cham in Bayern',
    'Zug und Steinhausen in Österreich',
    'Zug und Risch in Frankreich',
    'Zug und Walchwil in Italien',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Un segnale NON toponimico (istituzione, club, lago, sigla) resta valido anche con un riferimento estero.
  for (const text of [
    'Zug, Kantonspolizei Zug und Bayern',
    'Zug: EV Zug gewinnt gegen Deutschland',
    'Zug und das Crypto Valley in Österreich',
    'Zug und Zugersee in Bayern',
    'Zug ZG: Delegation in Deutschland',
    'Zug und Cham',
    'Zug und Menzingen',
    'Zug und Cham in der Deutschschweiz',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Il riferimento estero in un'ALTRA proposizione non invalida il segnale.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Cham verteilen Geld; in Bayern ist es anders'), true);
  // Vale anche per Friburgo: «Bösingen» e' anche un comune tedesco.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern in Deutschland'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern in Österreich'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern'), true);
});

test('review 02:43Z (3): avverbi e determinativi in -e/-er/-en non sono aggettivi davanti a «Zug»', () => {
  for (const text of [
    'heute in Zug wird gespart',
    'gestern in Zug eröffnet',
    'morgen in Zug abgestimmt',
    'Es wird heute Zug: Regierungsrat plant, Baar baut',
    'Die Gemeinde baut gerne Zug und Baar aus',
    'Sie wollen alle Zug und Baar sparen',
    'Beide Zug und Baar sparen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Un aggettivo vero davanti a «Zug» lo fa treno anche se il segnale e' vicino.
  for (const text of [
    'Es fährt ein schneller Zug nach Baar',
    'Der vollbesetzte Zug nach Baar',
    'voller Zug in Baar',
    'Ein langsamer Zug und Baar',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
});

test('review 02:43Z (4): guardia e segnale di «Freiburg» si giudicano sulla stessa proposizione', () => {
  // Il segnale svizzero e la guardia tedesca in proposizioni diverse: ciascuna menzione si giudica dalla sua.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern, in der Bundesliga siegt der SC'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern; im Schwarzwald schneit es'), true);
  // Nella stessa proposizione la guardia prevale.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern in Baden-Württemberg'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern die Bundesliga'), false);
  // Il segnale svizzero in un'altra proposizione non basta, come prima.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg baut ein Schulhaus, in Murten wird gefeiert'), false);
});

test('review 03:26Z (1): la guardia di geografia vale per tutti i comuni, non per i segnali non toponimici', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug kracht in Baar in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Baar in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Baar'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Baar ZG in Bayern'), true); // sigla: esente
  assert.equal(hasCantonNewsAnchor('ZG', 'Kantonspolizei Zug: Unfall in Bayern'), true); // istituzione: esente
  // Friburgo: tutti i comuni passano dalla guardia debole.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Murten feiern in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Murten feiern'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bulle FR feiern in Bayern'), true);
});

test('review 03:26Z (2): «Zuger Zug» ha le stesse guardie di «Zug» (lessico ferroviario, verbi di moto, disservizio)', () => {
  for (const text of [
    'Zuger Zug fährt nach Bayern',
    'Zuger Zug kracht in Baar in Bayern',
    'Zug kracht in Baar in Bayern',
    'Zug kracht in Baar',
    'Zuger Zug rollt Richtung Zürich',
    'Zuger Zug entgleist, Fahrplan angepasst',
    'Zuger Zug fällt aus',
    'Zuger Zug: fällt aus',
    'Zuger Zug steht still',
    'Zuger Zug kollidiert mit Auto',
    'Zuger Zug nach Luzern',
    'Der Zuger Zug der SBB',
    'Zuger Zug mit Verspätung',
    'Zuger Zug: Störung bei der Einfahrt',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Il demonimo resta un'ancora quando il «Zug» seguente non e' il treno.
  for (const text of [
    'Zuger Regierungsrat in Bayern zu Besuch',
    'Zuger Zug meldet Unfall in Baar',
    'Der Zuger Zug ist stolz auf sein Steuerparadies',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
});

test('review 03:26Z (3): i segnali toponimici che sono anche parole comuni chiedono una forma locativa', () => {
  // Bulle (poliziotto, toro), Rotkreuz (Croce Rossa), Gruyère (formaggio): senza forma locativa non provano il cantone.
  for (const text of [
    'Freiburger Bulle verurteilt',
    'Der Freiburger Bulle wird verurteilt',
    'Freiburger Polizei: der Bulle verhaftet den Dieb',
    'Freiburger Käse Gruyère gewinnt Preis',
    'Freiburger Bezirk Seebezirk wächst',
    'Freiburger Studenten glane des prix',
    'Zug meldet Rotkreuz Helfer',
    'Zug meldet Rotkreuz-Helfer verletzt',
    'Freiburger une bulle immobilière à Murten gonfle',
  ].filter((t) => !/Murten/.test(t))) {
    assert.equal(hasCantonNewsAnchor('FR', text) || hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Forma locativa (preposizione senza articolo, sigla) o un altro segnale nella stessa proposizione.
  for (const [code, text] of [
    ['FR', 'Freiburger Feuerwehr löscht in Bulle einen brennenden Stall'],
    ['FR', 'Freiburger Feuerwehr löscht à Bulle un stall'],
    ['FR', 'Der Freiburger Bulle von Bulle wird verurteilt'],
    ['FR', 'Freiburger Fans in Bulle FR feiern'],
    ['FR', 'Freiburger Fans in Bulle (FR) feiern'],
    ['FR', 'Freiburger Bulle verurteilt in Murten'],
    ['FR', 'Freiburger Käse aus Gruyère gewinnt Preis'],
    ['FR', 'Freiburger Bauern en Gruyère protestieren'],
    ['ZG', 'Zug meldet Unfall in Rotkreuz'],
    ['ZG', 'Zug meldet Rotkreuz ZG'],
    ['ZG', 'Zug meldet Rotkreuz und Baar'],
    ['ZG', 'Zug meldet Unfall in Baar'],
  ]) {
    assert.equal(hasCantonNewsAnchor(code, text), true, text);
  }
  assert.equal(hasCantonNewsAnchor('FR', 'In Bulle (FR) brennt ein Stall'), true);
});
