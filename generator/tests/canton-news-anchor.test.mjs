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
import fs from 'node:fs';

import {
  CANTON_NEWS_ANCHOR_CODES,
  ambiguousToponymAnchor,
  findCantonNewsAnchor,
  hasCantonNewsAnchor,
  joinHeadlineAndLead,
  maskForeignToponymMentions,
  validateAnchorConfig,
} from '../scripts/lib/canton-news-anchor.mjs';
import { ARTICLE_SECTION_CORE_ALL } from '../../engine/shared/articleSectionCore.mjs';
import { CANTON_DISPLAY_NAMES, buildCantonProfile, cantonSectionIds } from '../scripts/lib/canton-section-profile.mjs';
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
  // Con la sigla attaccata («Zug (ZG)») ancorano; la sola co-presenza di «Baar» nella stessa proposizione NO (giro 8).
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Baar verteilen 150 Millionen – die Nachfrage liegt bei über einer Milliarde'), false);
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
    BASILEA: ['Basler'], APPENZELLO: ['Appenzeller'], VS: ['Walliser', 'valaisan'], FR: ['fribourgeois'],
    GE: ['genevois'], VD: ['vaudois'], NE: ['neuchâtelois'], JU: ['jurassien'],
  };
  for (const [code, demonyms] of Object.entries(cases)) {
    for (const d of demonyms) {
      const found = findCantonNewsAnchor(code, `Der ${d} Verein in Bulle entscheidet`);
      assert.equal(found?.kind, 'demonym', `${code}: ${d}`);
    }
  }
  // «Freiburger» nudo e' anche Friburgo in Brisgovia: non e' un demonimo semplice, serve un legame positivo.
  assert.equal(findCantonNewsAnchor('FR', 'Der Freiburger Verein in Bulle entscheidet'), null);
  assert.equal(findCantonNewsAnchor('FR', 'Der Freiburger Staatsrat entscheidet')?.kind, 'ambiguous-attached');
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
    // «Stadt X» scioglie l'omonimia solo con un secondo segnale dello STESSO cantone nella stessa proposizione.
    ['ZG', 'Stadt Zug und Baar bauen ein neues Schulhaus'],
    ['ZG', 'Der Mann wohnt im Kanton Zug und arbeitet in Luzern'],
    ['FR', 'Kanton Freiburg erhöht die Prämienverbilligung'],
    ['FR', 'Stadt Freiburg plant ein neues Quartier in Bulle (FR)'],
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
  assert.equal(findCantonNewsAnchor('ZG', 'Kanton Zug erhöht den Steuerfuss')?.kind, 'ambiguous-attached');
  // «Stadt Zug» / «Stadt Freiburg» da soli: nessun legame positivo.
  for (const [code, text] of [
    ['ZG', 'Stadt Zug baut ein neues Schulhaus'],
    ['FR', 'Stadt Freiburg plant ein neues Quartier'],
    ['FR', 'Freiburg im Breisgau: Stadt Freiburg investiert'],
  ]) assert.equal(hasCantonNewsAnchor(code, text), false, `${code}: ${text}`);
  // Una forma cantonale ESPLICITA («Kanton X», «canton de X») non e' ambigua: e' SEMPRE l'ancora del suo cantone, in qualunque contesto
  // (marcatori esteri e ferroviari della stessa frase compresi); il treno o l'occorrenza nuda senza «Kanton» no.
  for (const [code, text] of [
    ['ZG', 'Kanton Zug erhöht die Steuern, Bayern lacht'],
    ['ZG', 'Der Zug entgleist im Kanton Zug'],
    ['FR', 'Le canton de Fribourg et la France signent'],
    ['FR', 'Kanton Freiburg setzt auf Deutschland'],
    ['NE', 'Kanton Neuenburg senkt die Steuern, Deutschland auch'],
    ['NE', 'Le canton de Neuchâtel signe avec l\'Allemagne'],
  ]) assert.equal(hasCantonNewsAnchor(code, text), true, `${code}: ${text}`);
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

test('review R1: un locativo senza articolo prevale sui verbi omografi del treno', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'In Zug hält die Polizei einen Mann an'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'In Zug steht die Polizei vor einer schwierigen Frage'), true);
  // L'articolo continua a identificare il treno.
  assert.equal(hasCantonNewsAnchor('ZG', 'Im Zug hält die Polizei einen Mann an'), false);
});

test('review R1: Bayerns e Baden-Wuerttemberg sono marcatori geografici esteri', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Cham steigt in Bayerns Bezirksliga ab'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Cham steigt in BAYERNs Bezirksliga ab'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Cham steigt in der Bezirksliga ab'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Le club fribourgeois joue en Baden-Wuerttemberg'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Le club fribourgeois joue en Baden-Württembergs'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Le club fribourgeois se déplace à Bulle'), true);
});

test('review R1: Zugersee è un nome autonomo del cantone ZG', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'Fischer auf dem Zugersee'), true);
  assert.equal(profileOf('ZG').anchors('Fischer auf dem Zugersee', 'https://example.invalid/a', 'https://example.invalid/feed'), true);
});

test('il lessico ferroviario non scambia «bahnbrechend» o «weiche» per termini ferroviari', () => {
  for (const text of [
    'Kanton Zug beschliesst bahnbrechende Reformen',
    'Kanton Zug beschliesst bahn-brechende Reformen',
    'Kanton Zug: weiche Kriterien gelten künftig',
    'Kanton Zug: bahnbrechende Studie',
    // «Kanton Zug» e' sempre il cantone, qualunque lessico ferroviario ci sia intorno.
    'Kanton Zug baut die Bahn aus',
    'Kanton Zug plant neue Bahnübergänge',
    'Kanton Zug: Bahnhof gesperrt',
    'Kanton Zug verteilt 150 Millionen. Der Fernverkehr der SBB wird ausgebaut.',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Il treno senza «Kanton»: grammatica o lessico ferroviario della STESSA frase.
  for (const text of [
    'Der Zug nach Bern fällt aus',
    'Zug fährt nicht, SBB meldet Störung',
    'Zug: Bahnhof gesperrt',
    'Unfall in Zug: SBB meldet Verspätung',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
});

test('principio di classe: parola intera, non ambigua, vicina all\'occorrenza (lessico ferroviario)', () => {
  // (a) parola intera: la radice «bahn» o «gleis» non prende parole piu' lunghe fuori da un elenco chiuso di composti.
  for (const text of [
    'Unfall in Zug: Gleisdorf feiert',
    'Konzert in Zug: bahnbrechende Show',
    'Konzert in Zug: Sbbaby kommt',
  ]) assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  // (b) non ambigua: parole di uso comune («Schiene», «Passagiere», «Ankunft», «Weiche», «train», «ice») da sole non provano il treno.
  for (const text of [
    'Konzert in Zug: Reformen auf die Schiene gebracht',
    'Konzert in Zug: Passagiere und Reisende gesucht',
    'Konzert in Zug: Ankunft der Künstler am Abend',
    'Konzert in Zug: weiche Kissen für alle',
    'Spielplatz in Zug: Kinder sind en train de jouer',
    'Eishockey in Zug: Ice Hockey League',
    'Fest in Zug: Programm fällt nicht aus',
  ]) assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  // (c) vicina: un marcatore in un'ALTRA frase non giudica l'occorrenza.
  assert.equal(hasCantonNewsAnchor('ZG', 'Konzert in Zug am Samstag. Der SBB-Fahrplan gilt ab Montag.'), true);
  // Le voci intere dell'elenco chiuso valgono nella stessa frase.
  for (const text of [
    'Konzert in Zug: SBB meldet Störung',
    'Konzert in Zug: Bahnhof gesperrt',
    'Konzert in Zug: S-Bahn-Linie unterbrochen',
    'Konzert in Zug: Zugverbindung nach Zürich HB',
    'Konzert in Zug: Gleis 3 gesperrt',
    'Konzert in Zug: neuer Fahrplan',
  ]) assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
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

test('l’apposizione alla fine del titolo sopravvive al lead: titolo e lead uniti con un separatore di frase', () => {
  const headline = 'Neuer Spielplatz eröffnet, Zug';
  const text = joinHeadlineAndLead(headline, 'Die Gemeinde sucht nun Freiwillige');
  assert.equal(text, 'Neuer Spielplatz eröffnet, Zug. Die Gemeinde sucht nun Freiwillige');
  assert.equal(hasCantonNewsAnchor('ZG', text), true);
  assert.equal(profileOf('ZG').anchors(text, '', ''), true);
  // La giunzione vecchia (solo uno spazio) cancella il confine: e' il bug che la funzione unica chiude.
  assert.equal(hasCantonNewsAnchor('ZG', 'Neuer Spielplatz eröffnet, Zug Die Gemeinde sucht nun Freiwillige'), false);
  // Il titolo e' una frase a se': punteggiatura finale gia' presente, lead o titolo vuoti.
  assert.equal(joinHeadlineAndLead('Schon eröffnet!', 'Mehr dazu'), 'Schon eröffnet! Mehr dazu');
  assert.equal(joinHeadlineAndLead('  Titolo  ', ''), 'Titolo');
  assert.equal(joinHeadlineAndLead('', ' Lead '), 'Lead');
  assert.equal(joinHeadlineAndLead(undefined, null), '');

  // L'UNICO chiamante del matcher in produzione unisce titolo e lead con la funzione unica, non con un template.
  const createArticle = fs.readFileSync(new URL('../scripts/create-article.mjs', import.meta.url), 'utf8');
  assert.match(createArticle, /SECTION_PROFILE\.anchors\(\s*(?:\/\/[^\n]*\n\s*)*joinHeadlineAndLead\(h\.headline, h\.lead\),/u);
  assert.equal([...createArticle.matchAll(/SECTION_PROFILE\.anchors\(/gu)].length, 1);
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
  // «später», «kommt», «bleibt» da soli non sono ferroviari: «Zug:» con un segnale di Zugo nella proposizione o una forma istituzionale.
  for (const text of [
    'Zug: Entscheid in Baar kommt später',
    'Zug: Gemeinde Cham entscheidet später über das Budget',
    'Zug: Kantonsrat entscheidet später über das Budget',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Senza un legame positivo gli stessi titoli non ancorano: la co-presenza di «Baar»/«Cham» non basta (giro 8).
  for (const text of [
    'Zug bleibt Steuerparadies',
    'Radarkontrollen Zug am 5. Dezember 2026',
    'Zug und Cham bleiben Steuerparadies',
    'Zug und Baar verteilen 150 Millionen',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // «Zug» a inizio frase + verbo istituzionale di un elenco chiuso (forma di cronaca del cantone).
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug verteilt 150 Millionen'), true);
  // «Zug:» a inizio titolo NON e' una scorciatoia: serve un segnale di Zugo o una forma istituzionale dopo il separatore.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Entscheid kommt später'), false);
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
  // «Verkehr» non e' ferroviario: sono notizie di Zugo (forma locativa o «Zug:» con un segnale di Zugo).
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
  // Il lessico ferroviario e' un marcatore della FRASE: in un'altra frase non conta.
  assert.equal(hasCantonNewsAnchor('ZG', 'Kanton Zug verteilt 150 Millionen. Der Fernverkehr der SBB wird ausgebaut.'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Konzert in Zug. Der Fernverkehr der SBB wird ausgebaut.'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kanton Zug verteilt 150 Millionen. Der Kantonsrat hat entschieden.'), true);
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

/** Come la run: titolo e sommario uniti dalla funzione unica, che tiene il titolo come frase a se'. */
const withLead = (headline, lead) => joinHeadlineAndLead(headline, lead);

test('«Freiburg»: i marcatori esteri valgono nella FRASE della menzione, non nel lead', () => {
  // Principio di classe (c): un marcatore estero nel lead non annulla un'occorrenza del titolo.
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Freiburger Staatsrat erhöht die Prämienverbilligung für Familien',
      'Der Staatsrat hat das Budget verabschiedet. Im Sport gewinnt der Verein in der Bundesliga gegen Bayern München.',
    )),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Freiburger Regierungsrat erhöht die Prämienverbilligung für Familien in Bulle und Murten, die Vorlage kommt im Frühling vors Parlament',
      'Beim Fussball spielt Deutschland eine Rolle, die Bundesliga ist weit weg.',
    )),
    true,
  );
  assert.equal(hasCantonNewsAnchor('FR', withLead('Stadt Freiburg und Murten bauen ein neues Schulhaus für 300 Kinder im Quartier Schönberg', 'Auch die Bundesliga ist ein Thema in Deutschland.')), true);
  // Lo stesso marcatore NELLA frase della menzione annulla l'ancora (titolo e lead sono frasi distinte): qui la menzione e' nel lead.
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Neues Quartier geplant',
      'Der Freiburger Staatsrat reist mit Deutschland und der Bundesliga zum Match.',
    )),
    false,
  );
  assert.equal(
    hasCantonNewsAnchor('FR', withLead(
      'Freiburger Staatsrat erhöht die Prämienverbilligung',
      'Der Freiburger Staatsrat reist mit Deutschland und der Bundesliga zum Match.',
    )),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten bauen ein neues Schulhaus, Deutschland schaut zu'),
    false,
  );
  // Senza marcatori, lo stesso titolo ancora.
  assert.equal(
    hasCantonNewsAnchor('FR', withLead('Freiburger Staatsrat erhöht die Prämienverbilligung für Familien', 'Der Staatsrat hat das Budget verabschiedet.')),
    true,
  );
  assert.equal(hasCantonNewsAnchor('FR', withLead('Stadt Freiburg und Murten bauen ein neues Schulhaus', 'Der Gemeinderat hat das Budget verabschiedet.')), true);
  for (const text of [
    'Freiburger Spieler in der Bundesliga überzeugen',
    'SC Freiburg gewinnt in der Bundesliga',
    'SC Freiburg gewinnt',
    'Die Stadt Freiburg in Baden-Württemberg erhöht die Gebühren',
    'Freiburger Studenten im Schwarzwald unterwegs',
    'Freiburger Spieler in der Bundesliga überzeugen. Die Freiburger Regierung in Bulle hat gestern das Budget verabschiedet',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // «deutsch» e' anche la lingua («Kurse in Deutsch»): non e' un marcatore; «Deutschland» si'.
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg: Kurse in Deutsch und Französisch'), true);
});

test('«Freiburg»: serve un LEGAME positivo non ambiguo; la co-presenza di un comune non basta', () => {
  // Rilievo della review: l'assenza di indizi tedeschi non prova Friburgo svizzera, e un comune nella finestra neppure.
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
    // Co-presenza di un comune o distretto nella stessa proposizione: non e' un legame (giro 8).
    'Freiburger Fussballer überzeugen in Bulle',
    'Freiburger Verein in Düdingen feiert Jubiläum',
    'Freiburger Gemeinden im Sensebezirk fusionieren',
    'Freiburger Bauern in Murten klagen über die Preise',
    'Freiburger Vereine in Bulle feiern',
    // Il tedesco «in Freiburg» e' anche la Germania: la preposizione non e' un legame.
    'Neue Ausstellung in Freiburg eröffnet',
    // Rilievo 2 della review delle 04:01Z.
    'Freiburg im Breisgau: neue Tram; in Bulle Markt',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // Legame positivo: disambiguatore attaccato, «Stadt X» con un secondo segnale, forma istituzionale.
  for (const text of [
    'Freiburger Staatsrat beschliesst das Budget',
    'Freiburger Regierungsrat und Kantonspolizei im Einsatz',
    'Freiburger Unternehmen protestieren gegen Steuerplan im Kanton Freiburg',
    'Stadt Freiburg im Sensebezirk erhöht die Parkgebühren',
    'Stadt Freiburg und Murten erhöhen die Parkgebühren',
    'Unfall in Freiburg FR: Zwei Verletzte',
    'Unfall in Freiburg (FR): Zwei Verletzte',
    'Staatsrat Freiburg genehmigt das Budget',
    'Freiburg: Grosser Rat beschliesst das Budget',
    'Freiburg – Grosser Rat beschliesst das Budget',
    'Freiburg: Staatsrat erhöht die Prämienverbilligung',
    'Fribourg: le Conseil d\'Etat adopte son budget',
    'Fribourg: neues Quartier geplant, Gemeinderat entscheidet',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  }
  // Review 10:26Z (1): il verbo istituzionale a inizio frase non e' un legame per la grafia tedesca «Freiburg» (Brisgovia).
  for (const text of ['Freiburg will die Steuern senken', 'Freiburg plant neue Wohnungen', 'Freiburg beschliesst ein neues Budget']) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  assert.equal(hasCantonNewsAnchor('FR', "Fribourg lance un nouveau quartier"), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg plant neue Wohnungen im Kanton Freiburg'), true);
  // Il legame non scavalca i marcatori esteri, ovunque nel testo.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Spieler in der Bundesliga, ein Schweizer Trainer'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg: Grosser Rat beschliesst das Budget für Baden-Württemberg'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Staatsrat reist nach Deutschland'), false);
  // Il legame deve stare nella stessa proposizione: un comune in un'altra frase non lega.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Regierung erhöht die Gebühren. In Bulle bleibt alles gleich.'), false);
  // Il demonimo francese e' senza omonimi: ancora da solo. «Fribourg» francese: preposizione senza articolo o «Fribourg:» a inizio titolo.
  assert.equal(hasCantonNewsAnchor('FR', 'Les Fribourgeois votent'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg: Neues Quartier geplant'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg plant ein neues Quartier'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Amendes de stationnement à Fribourg: disparités'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Le PS de Fribourg mise sur un trio féminin'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Match du HC Fribourg-Gottéron à Berne'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg-en-Brisgau: nouveau tram'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'À Fribourg-en-Brisgau, le SC Fribourg gagne'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Le tram de Fribourg s\'arrête en Allemagne'), false);
});

test('«Freiburg» debole con fonte a scope FR: l\'ancora vecchia del profilo resta', () => {
  // Il gate composito ancora gia' qualunque testo di una fonte con scope FR o del filtro per cantone.
  const fr = profileOf('FR');
  assert.equal(fr.anchors('Freiburger Regierung erhöht die Gebühren', 'https://example.invalid/a', 'https://example.invalid/feed'), false);
  assert.equal(fr.anchors('Freiburger Regierung erhöht die Gebühren', 'https://example.invalid/a', 'https://example.invalid/feed', 'FR'), true);
});

test('«Freiburg»: una forma cantonale ESPLICITA vale sempre, le occorrenze nude cedono al marcatore estero', () => {
  // «Kanton/canton de + nome» non e' ambigua: nessun marcatore estero la annulla.
  for (const text of [
    'Kanton Freiburg setzt auf Deutschland und die Bundesliga',
    'Le canton de Fribourg accueille un match de Bundesliga',
    'Kanton Freiburg setzt auf Germany und BW',
    'Kanton Freiburg: Allemagne, Südbaden und Schwarzwald im Fokus',
    'Le canton de Fribourg et la France signent',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  }
  // Le occorrenze nude, con un'istituzione o un titolo prefisso, cedono al marcatore estero della frase.
  for (const text of [
    'Freiburger Kantonsrat besucht ein Bundesliga-Spiel in Deutschland',
    'Freiburger Staatsrat reist nach Baden-Württemberg',
    'Fribourg: Deutschland und Baden-Württemberg investieren in den Kanton',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // «Deutschschweiz» e «deutschsprachig» non sono Germania: nessun marcatore.
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg: deutschsprachige Schulen in der Deutschschweiz'), true);
  assert.equal(findCantonNewsAnchor('FR', 'Kanton Freiburg setzt auf die Schweiz')?.kind, 'ambiguous-attached');
});

test('«Zug» nudo: il lessico ferroviario e i Laender esteri sono marcatori della FRASE della menzione', () => {
  // Principio di classe (c): il lessico da treno in un'altra frase (o nel lead) non giudica l'occorrenza del titolo.
  assert.equal(
    hasCantonNewsAnchor('ZG', withLead(
      'Kanton Zug verteilt 150 Millionen Franken an Unternehmen',
      'Die Regierung hat den Beschluss gefasst. Die SBB bauen den Bahnhof und die Gleise um.',
    )),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('ZG', withLead('Konzert in Zug am Samstag', 'Gleichzeitig meldet die SBB Verspätungen auf der Strecke.')),
    true,
  );
  assert.equal(
    hasCantonNewsAnchor('ZG', withLead('Kanton Zug verteilt 150 Millionen Franken an Unternehmen', 'Die Regierung hat den Beschluss gefasst.')),
    true,
  );
  // Nella STESSA frase della menzione il marcatore annulla l'ancora debole.
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Konzert in Zug', 'Gleichzeitig meldet die SBB Verspätungen.')), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Konzert in Zug, gleichzeitig meldet die SBB Verspätungen'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: SBB meldet Störung auf der Strecke'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Neuer SBB-Fahrplan: Das ändert sich in Luzern, Baar und Zug'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'SBB-Fahrplan: Das ändert sich in Zug'), false);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Zug entgleist', 'Die Lok kippt auf die Seite.')), false);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Der Zug nach Basel', 'Die SBB melden eine Verspätung.')), false);
  // Geografia estera nella stessa frase annulla anche un disambiguatore attaccato.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: SBB meldet Störung, in Zug und Baar verteilt der Kanton Geld an Firmen'), false);
  // In un'ALTRA frase il giudizio e' della sua occorrenza: «In Zug und Baar» e' locativo e non ha marcatori.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: SBB meldet Störung. In Zug und Baar verteilt der Kanton Geld an Firmen'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kantonspolizei Zug: Unfall in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kantonspolizei Zug: Unfall in Cham'), true);
  // «deutsch» non e' un marcatore di Zugo (e' solo di Friburgo): «Deutsche Bank» a Zugo e' una notizia di Zugo.
  assert.equal(hasCantonNewsAnchor('ZG', 'Deutsche Bank eröffnet ein Büro in Zug'), true);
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

test('testo vuoto: nessuna ancora, nessuna eccezione; codice ignoto o assente: errore esplicito', () => {
  assert.equal(findCantonNewsAnchor('ZH', ''), null);
  assert.equal(findCantonNewsAnchor('ZH', null), null);
  // Un codice fuori da DEFS non e' «nessuna ancora»: e' un errore del chiamante, e il messaggio lo nomina.
  assert.throws(() => findCantonNewsAnchor('XX', 'Zürcher Parteien'), /codice di gruppo «XX» assente da DEFS/u);
  assert.throws(() => findCantonNewsAnchor(undefined, 'Zürcher Parteien'), /codice di gruppo «» assente da DEFS/u);
  assert.throws(() => findCantonNewsAnchor('', 'Zürcher Parteien'), /assente da DEFS/u);
  assert.throws(() => hasCantonNewsAnchor('XX', 'Zürcher Parteien'), /«XX»/u);
  assert.throws(() => maskForeignToponymMentions('XX', 'Zürcher Parteien'), /«XX»/u);
  // Minuscolo valido resta valido (il codice si normalizza), come prima.
  assert.equal(hasCantonNewsAnchor('zh', 'Zürcher Parteien'), true);
});

test('isInCantonArea condivisa non e\' toccata: continua a non vedere il demonimo tedesco', () => {
  // Alimenta il campo `canton` del registro e gli hub: la nuova ancora vive solo nel gate dello scan.
  assert.equal(isInCantonArea('ZG', 'Zuger Schloss verschmiert'), false);
  assert.equal(profileOf('ZG').isLocalArea('Zuger Schloss verschmiert'), false);
  assert.equal(profileOf('ZG').anchors('Zuger Schloss verschmiert', 'https://example.invalid/a'), true);
});

test('«Freiburg»: il marcatore tedesco vale a qualunque distanza, senza finestra', () => {
  // Giro 8: nessuna finestra di parole. Un indizio tedesco a 8 o a 20 parole dalla menzione annulla l'ancora come uno vicino.
  for (const text of [
    'Freiburger Staatsrat feiert in Bulle am Samstag nach dem Spiel Bundesliga',
    'Freiburger Staatsrat feiert in Bulle am Samstag nach dem Spiel und dem Fest mit allen Freunden aus Bundesliga',
    'Stadt Freiburg Gemeinderat in Murten diskutiert am Dienstag über Parkplätze Baden-Württemberg',
  ]) {
    assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  }
  // Stessa distanza ma senza indizio tedesco: il legame basta.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Staatsrat feiert in Bulle am Samstag nach dem Spiel Sieg'), true);
  // La co-presenza di «Bulle» non e' un legame: «Freiburger Fans» resta senza ancora.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans feiern in Bulle am Samstag nach dem Spiel Sieg'), false);
});

test('«Fribourg-en-Brisgau»: i trattini Unicode (U+2010-U+2015, U+2212) valgono come ASCII', () => {
  // Rilievo della review: `prepare()` non normalizzava i trattini.
  for (const dash of ['-', '‐', '‑', '‒', '–', '—', '―', '−']) {
    const text = `Fribourg${dash}en${dash}Brisgau: nouveau stade`;
    assert.equal(hasCantonNewsAnchor('FR', text), false, JSON.stringify(text));
  }
  // Il marcatore Brisgau vale nella sua frase: «Le canton de Fribourg» in un'altra frase e' il cantone.
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg‑en‑Brisgau: nouveau stade. Le canton de Fribourg réagit'), true);
  // «canton de Fribourg» e' una forma esplicita: vale anche nella stessa frase di «Fribourg-en-Brisgau».
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg‑en‑Brisgau: nouveau stade, le canton de Fribourg réagit'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg‑en‑Brisgau: nouveau stade, Fribourg réagit'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Nouveau stade. Le canton de Fribourg réagit'), true);
});

test('review RV-3: CHF non prova Friburgo, «Zug» seguito da preposizione resta ancorabile', () => {
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Verein zahlt 5000 CHF für das Stadion'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg plant ein neues Quartier mit 40 Millionen CHF'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg plant ein neues Quartier in Düdingen mit 40 Millionen CHF'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Baar auf Platz eins im Steuervergleich'), false);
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
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug und Cham auf Platz eins im Steuervergleich'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Staatsrat beschliesst das Budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Nachrichten melden Rekord'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Die Freiburger Altstadt lockt Touristen, auch aus der Schweiz'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Altstadt in der Schweiz beliebt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Gemeinden fusionieren, Bern schaut zu'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Vereine in Bulle feiern'), false);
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

test('prova positiva: il secondo segnale di «Stadt Zug» deve stare nella STESSA proposizione', () => {
  // Segnale in un'altra proposizione (punto, punto e virgola): non lega «Stadt Zug».
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug hat 150 Millionen verteilt. Die Gemeinde Baar baut ein Schulhaus.'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug hat 150 Millionen verteilt; in Baar wird gebaut'), false);
  // Elenco con virgole: stessa proposizione. Senza «Stadt» la co-presenza di Baar e Cham non basta (giro 8).
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug, Baar und Cham verteilen 150 Millionen'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug, Baar und Cham verteilen 150 Millionen'), false);
  // Segnale oltre la finestra di 10 parole: no.
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug hat zwei drei vier fünf sechs sieben acht neun zehn elf Millionen in Baar'), false);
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
    'Zug: Kantonsrat genehmigt Budget',
    'Zug – Regierungsrat beschliesst neue Steuern',
    'Zug: Wohnungen werden teurer, Cham und Baar sind betroffen',
    'Einbruch in Villa gemeldet, Zug.',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // «Zug:» / «Zug –» a inizio titolo NON e' una scorciatoia (rilievo 1 delle 04:01Z): senza un segnale di Zugo o una forma istituzionale, o con un marcatore ferroviario o estero, no.
  for (const text of [
    'Zug: Wohnungen werden teurer',
    'Zug – Wohnungen werden teurer',
    'Zug: Unfall in Bayern',
    'Zug: Bahnhof gesperrt nach Unfall',
    'Zug: Kantonsrat genehmigt Budget für den Bahnhof',
    'Zug: Kantonsrat genehmigt Budget, Italien zahlt mit',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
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
    // «führt», «setzt», «startet» sono verbi che il treno condivide («Zug führt Zugbegleiter ein», «Zug setzt Ersatzbus ein»): non sono in elenco (regola (b)).
    'Zug führt eine Abgabe ein',
    'Zug startet eine Offensive',
    // Lessico ferroviario e blocchi di moto prioritari anche con un verbo istituzionale.
    'Zug verteilt Passagiere auf Ersatzbusse',
    'Zug setzt Ersatzbus ein',
    'Zug plant neuen Fahrplan',
    'Zug sucht Zugbegleiter',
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

test('review 02:43Z (2): un marcatore estero annulla l\'ancora, qualunque sia il legame (anche non toponimico), ovunque nel testo', () => {
  for (const text of [
    'Stadt Zug und Cham in Bayern',
    'Stadt Zug und Cham im Landkreis Cham in der Oberpfalz',
    'Stadt Zug und Cham in Deutschland',
    'Stadt Zug und Cham in Österreich',
    'Stadt Zug und Menzingen in Baden-Württemberg',
    'Stadt Zug und Cham in Frankreich',
    'Stadt Zug und Cham in der Lombardei',
    // La classe: ogni comune del cantone, non solo gli omonimi noti (review 03:26Z).
    'Stadt Zug, Baar und Cham in Bayern',
    'Stadt Zug und Steinhausen in Österreich',
    'Stadt Zug und Risch in Frankreich',
    'Stadt Zug und Walchwil in Italien',
    // Giro 8: anche i legami che erano esenti (istituzione, club, lago, sigla, «Kanton») e il marcatore in un'altra proposizione.
    'Zug, Kantonspolizei Zug und Bayern',
    'Zug: EV Zug gewinnt gegen Deutschland',
    'Zug und das Crypto Valley in Österreich',
    'Zug ZG: Delegation in Deutschland',
    'Stadt Zug und Cham verteilen Geld, in Bayern ist es anders',
    'Unfall in Baar ZG in Bayern',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  // Senza marcatori estero i legami valgono; «Deutschschweiz» non e' Germania.
  for (const text of [
    'Stadt Zug und Cham verteilen Geld',
    'Stadt Zug und Cham in der Deutschschweiz',
    'Kantonspolizei Zug: Unfall in Cham',
    'Zug ZG: Delegation in der Schweiz',
    'Unfall in Baar ZG',
  ]) {
    assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  }
  // Friburgo: «Bösingen» e' anche un comune tedesco; nessun legame senza «Stadt X», sigla o istituzione.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern in Deutschland'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern in Österreich'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bösingen feiern'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Unfall in Bösingen FR in Deutschland'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Unfall in Bösingen FR'), true);
});

test('review 02:43Z (3): avverbi e determinativi in -e/-er/-en non sono aggettivi davanti a «Zug»', () => {
  for (const text of [
    'heute in Zug wird gespart',
    'gestern in Zug eröffnet',
    'morgen in Zug abgestimmt',
    'Es wird heute Zug ZG: Regierungsrat plant, Baar baut',
    'Die Gemeinde baut gerne Zug ZG aus',
    'Sie wollen alle Zug ZG sparen',
    'Beide Zug (ZG) sparen',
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

test('review 02:43Z (4): «Stadt Freiburg» chiede un secondo segnale NELLA STESSA proposizione e nessun marcatore estero nel testo', () => {
  // I marcatori esteri valgono nella frase (fino a «;» o «.»): la virgola non la chiude, il punto e virgola si'.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern, in der Bundesliga siegt der SC'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern; im Schwarzwald schneit es'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern, in der Stadt scheint die Sonne'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern in Baden-Württemberg'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern die Bundesliga'), false);
  // Il secondo segnale in un'altra proposizione non basta.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg baut ein Schulhaus; in Murten wird gefeiert'), false);
});

test('review 03:26Z (1): i marcatori esteri valgono per ogni comune e per ogni legame', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug kracht in Baar in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug meldet Unfall in Baar in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug meldet Unfall in Baar'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Baar'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Baar ZG in Bayern'), false); // sigla: non e' piu' esente
  assert.equal(hasCantonNewsAnchor('ZG', 'Kantonspolizei Zug: Unfall in Bayern'), false); // istituzione: non e' piu' esente
  // Friburgo: nessun comune lega senza «Stadt X», sigla o istituzione, e un marcatore estero annulla anche la sigla.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Murten feiern'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Murten feiern'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bulle FR feiern in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Fans in Bulle FR feiern'), true);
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
  // Bulle (poliziotto, toro), Rotkreuz (Croce Rossa), Gruyère (formaggio): senza forma locativa non sono un secondo segnale.
  for (const [code, text] of [
    ['FR', 'Stadt Freiburg: Bulle verurteilt'],
    ['FR', 'Stadt Freiburg: La Bulle immobilière fait la une'],
    ['FR', 'Stadt Freiburg: Der Bulle wird verurteilt'],
    ['FR', 'Stadt Freiburg: Polizei: der Bulle verhaftet den Dieb'],
    ['FR', 'Stadt Freiburg: Käse Gruyère gewinnt Preis'],
    ['FR', 'Stadt Freiburg: Bezirk Seebezirk wächst'],
    ['FR', 'Stadt Freiburg glane des prix'],
    ['ZG', 'Stadt Zug meldet Rotkreuz Helfer'],
    ['ZG', 'Stadt Zug meldet Rotkreuz-Helfer verletzt'],
  ]) {
    assert.equal(hasCantonNewsAnchor(code, text), false, text);
  }
  // Forma locativa (preposizione senza articolo, sigla): secondo segnale valido per «Stadt X».
  for (const [code, text] of [
    ['FR', 'Stadt Freiburg: Feuerwehr löscht in Bulle einen brennenden Stall'],
    ['FR', 'Stadt Freiburg: Feuerwehr löscht à Bulle un stall'],
    ['FR', 'Stadt Freiburg: Fans in Bulle FR feiern'],
    ['FR', 'Stadt Freiburg: Fans in Bulle (FR) feiern'],
    ['FR', 'Stadt Freiburg: Käse aus Gruyère gewinnt Preis'],
    ['FR', 'Stadt Freiburg: Bauern en Gruyère protestieren'],
    ['ZG', 'Stadt Zug meldet Unfall in Rotkreuz'],
    ['ZG', 'Stadt Zug meldet Rotkreuz ZG'],
    ['ZG', 'Stadt Zug meldet Unfall in Baar'],
  ]) {
    assert.equal(hasCantonNewsAnchor(code, text), true, text);
  }
  // La co-presenza da sola, senza «Stadt X», sigla o istituzione, non e' un legame.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburger Feuerwehr löscht in Bulle einen brennenden Stall'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug meldet Unfall in Rotkreuz'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'In Bulle (FR) brennt ein Stall'), true);
});

// ── Giro 8: la CLASSE dei toponimi ambigui (review PR #96, 04:01Z) ──────────────

test('review 04:01Z (3): le chiavi di DEFS coincidono con le 24 sezioni cantonali canoniche, un drift fa fallire', () => {
  // Fonte canonica: le sezioni cantonali del core (`cantonSectionIds`), i gruppi URL di `canton-url-slugs.json`
  // e i nomi di `CANTON_DISPLAY_NAMES`. `DEFS` e' una mappa chiusa: un codice nuovo restituirebbe `null` senza errore.
  const SLUGS = JSON.parse(fs.readFileSync(new URL('../data/canton-url-slugs.json', import.meta.url), 'utf8'));
  const canonical = cantonSectionIds().map((id) => ARTICLE_SECTION_CORE_ALL[id].canton).sort();
  assert.equal(canonical.length, 24);
  assert.deepEqual([...CANTON_NEWS_ANCHOR_CODES].sort(), canonical);
  assert.deepEqual(canonical, Object.keys(SLUGS.cantons).sort());
  assert.deepEqual(canonical, Object.keys(CANTON_DISPLAY_NAMES).sort());
  // Ogni sezione canonica e' in mappa: `findCantonNewsAnchor` lancia per un codice fuori mappa.
  for (const id of cantonSectionIds()) {
    const code = ARTICLE_SECTION_CORE_ALL[id].canton;
    assert.ok(CANTON_NEWS_ANCHOR_CODES.includes(code), `${id}: ${code} manca in DEFS`);
  }
});

test('review 04:01Z (1)-(2): «Zug:»/«Zug –» non e\' una scorciatoia, «Freiburg» passa dalla stessa funzione', () => {
  // Rilievo 1: il prefisso passa per la stessa funzione.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Unfall in Bayern'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Kantonsrat genehmigt Budget'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Bahnhof gesperrt nach Unfall'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug – Kantonsrat genehmigt Budget'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug – Unfall in Bayern'), false);
  // «Zug ZG» (sigla) e' il cantone per esteso come «Kanton Zug»: il lessico ferroviario non lo annulla.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug ZG: Bahnhof gesperrt'), true);
  // Rilievo 2: una finestra di 10 parole con un segnale qualunque non basta (ne' per Friburgo ne' per Zugo).
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg im Breisgau: neue Tram; in Bulle Markt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg: Grosser Rat beschliesst das Budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg: Grosser Rat beschliesst das Budget für Baden-Württemberg'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg: le Conseil d\'Etat adopte son budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Fribourg: le Conseil d\'Etat adopte son budget avec l\'Allemagne'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Gemeinde Cham hält am Steuerfuss fest, Kantonsrat tagt'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadt Zug in Baar: neue Tram; in Cham Markt'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug in Cham: neue Tram; in Baar Markt'), false);
});

test('ambiguousToponymAnchor: UNA funzione per Zug, Freiburg/Fribourg e Neuenburg', () => {
  // Disambiguatore attaccato.
  assert.equal(ambiguousToponymAnchor('Kanton Zug senkt die Steuern', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Zug (ZG): Neue Ampel', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('EV Zug gewinnt', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Freiburg senkt die Steuern', 'freiburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Le canton de Fribourg adopte son budget', 'freiburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Freiburg FR: Neue Ampel', 'freiburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Neuenburg senkt die Steuern', 'neuenburg')?.kind, 'attached');
  // «Stadt X» solo con un secondo segnale nella stessa proposizione.
  assert.equal(ambiguousToponymAnchor('Stadt Zug und Baar bauen', 'zug')?.kind, 'city+signal');
  assert.equal(ambiguousToponymAnchor('Stadt Zug baut', 'zug'), null);
  assert.equal(ambiguousToponymAnchor('Stadt Freiburg und Murten bauen', 'freiburg')?.kind, 'city+signal');
  assert.equal(ambiguousToponymAnchor('Stadt Freiburg baut', 'freiburg'), null);
  // Forma locativa / istituzionale.
  assert.equal(ambiguousToponymAnchor('Konzert in Zug', 'zug')?.kind, 'locative');
  assert.equal(ambiguousToponymAnchor('Zug: Kantonsrat genehmigt Budget', 'zug')?.kind, 'title-prefix');
  assert.equal(ambiguousToponymAnchor('Freiburg: Grosser Rat beschliesst das Budget', 'freiburg')?.kind, 'title-prefix');
  assert.equal(ambiguousToponymAnchor('Neuenburg: Grosser Rat genehmigt das Budget', 'neuenburg')?.kind, 'title-prefix');
  // Un marcatore estero della STESSA frase annulla l'ancora; in un'altra frase no. «Kanton Zug» non e' mai annullato dal lessico ferroviario.
  assert.equal(ambiguousToponymAnchor('Kanton Zug senkt die Steuern. Der SBB-Fahrplan gilt ab Montag.', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Zug senkt die Steuern, der SBB-Fahrplan gilt ab Montag', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Konzert in Zug, der SBB-Fahrplan gilt ab Montag', 'zug'), null);
  // «Kanton/canton + nome» e' una forma esplicita: nessun marcatore estero la annulla, nemmeno nella stessa frase.
  assert.equal(ambiguousToponymAnchor('Kanton Zug senkt die Steuern, Bayern auch', 'zug')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Freiburg senkt die Steuern, Deutschland auch', 'freiburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Neuenburg senkt die Steuern, Deutschland auch', 'neuenburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Neuenburg am Rhein: Kanton Neuenburg', 'neuenburg')?.kind, 'attached');
  // Le occorrenze nude e le altre forme attaccate (sigla, istituzione) cedono al marcatore della frase.
  assert.equal(ambiguousToponymAnchor('Zug ZG: Delegation in Deutschland', 'zug'), null);
  assert.equal(ambiguousToponymAnchor('Kantonspolizei Zug: Unfall in Bayern', 'zug'), null);
  assert.equal(ambiguousToponymAnchor('Freiburg: Grosser Rat beschliesst das Budget für Baden-Württemberg', 'freiburg'), null);
  // Il lessico ferroviario non e' un marcatore di Friburgo, «deutsch» non e' un marcatore di Zugo.
  assert.equal(ambiguousToponymAnchor('Kanton Freiburg: Bahnhof gesperrt', 'freiburg')?.kind, 'attached');
  assert.equal(ambiguousToponymAnchor('Kanton Zug: Deutsche Bank eröffnet', 'zug')?.kind, 'attached');
  // Toponimo ignoto, testo vuoto, menzione minuscola: nessuna ancora, nessuna eccezione.
  assert.equal(ambiguousToponymAnchor('Kanton Baden', 'baden'), null);
  assert.equal(ambiguousToponymAnchor('', 'zug'), null);
  assert.equal(ambiguousToponymAnchor(null, 'zug'), null);
  assert.equal(ambiguousToponymAnchor('kanton zug', 'zug'), null);
});

test('giro 8: «Neuenburg» tedesco passa dalla stessa funzione, «Neuchâtel» francese e i demonimi restano forti', () => {
  assert.equal(hasCantonNewsAnchor('NE', 'Kanton Neuenburg erhöht die Steuern'), true);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg: Grosser Rat genehmigt das Budget'), true);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg wählt einen neuen Gemeinderat'), true);
  assert.equal(hasCantonNewsAnchor('NE', 'Eine Reise nach Neuenburg im Herbst'), false);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg: Grosser Rat genehmigt das Budget für Deutschland'), false);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg am Rhein: Brücke eröffnet'), false);
  assert.equal(hasCantonNewsAnchor('NE', 'Le Conseil d\'Etat neuchâtelois adopte le budget'), true);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuchâtel: le Conseil d\'Etat adopte le budget'), true);
});

test('giro 8: Zuger resta ancora; fribourgeois è ambiguo con un marcatore estero', () => {
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Firma investiert in Deutschland'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Regierungsrat reist nach Bayern'), true);
  // R2: «fribourgeois» ha un omonimo estero (SC Freiburg): con un marcatore estero nella frase non e' piu' un'ancora senza un riferimento svizzero esplicito.
  assert.equal(hasCantonNewsAnchor('FR', 'Les Fribourgeois votent en Allemagne'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Les Fribourgeois votent le budget du canton'), true);
});

// ── Giro 9: la guardia dello scan sul percorso legacy e il controllo di configurazione (review PR #96, 05:48Z) ──

test('review 05:48Z (1): «Neuenburg am Rhein» e «Stadt Freiburg im Breisgau» non ancorano nemmeno dal percorso legacy', () => {
  // Il gate composito (`isInCantonArea`) li leggeva come il cantone: «Neuenburg» senza guardia, «Stadt» come contesto.
  const foreign = [
    ['NE', 'Neuenburg am Rhein eröffnet den Weihnachtsmarkt'],
    ['NE', 'Neuenburg am Rhein baut eine neue Rheinbrücke'],
    ['FR', 'Stadt Freiburg i. Br. eröffnet den Weihnachtsmarkt'],
    ['FR', 'Stadt Freiburg investiert in Baden-Württemberg'],
    ['FR', 'Die Stadt Freiburg plant einen Weihnachtsmarkt in Deutschland'],
    ['FR', 'Stadt Freiburg im Breisgau eröffnet den Weihnachtsmarkt'],
    ['FR', 'Fribourg-en-Brisgau: nouveau marché de Noël'],
  ];
  for (const [code, title] of foreign) {
    assert.equal(hasCantonNewsAnchor(code, title), false, `ancora nuova: ${title}`);
    assert.equal(profileOf(code).anchors(title, 'https://example.invalid/a'), false, `anchors(): ${title}`);
  }
  // Il motivo e' il legacy: `isInCantonArea` da solo li accetterebbe (tranne il testo gia' escluso dalla stringa «im Breisgau»).
  assert.equal(isInCantonArea('NE', 'Neuenburg am Rhein eröffnet den Weihnachtsmarkt'), true);
  assert.equal(isInCantonArea('FR', 'Stadt Freiburg i. Br. eröffnet den Weihnachtsmarkt'), true);
  assert.equal(isInCantonArea('FR', 'Stadt Freiburg investiert in Baden-Württemberg'), true);
});

test('review 05:48Z (2): il toponimo del cantone, vero, ancora ancora (anche dal percorso legacy)', () => {
  const swiss = [
    ['NE', 'Neuchâtel/Neuenburg: der Kanton senkt die Steuern'],
    ['NE', 'Neuenburg: Grosser Rat genehmigt das Budget'],
    ['NE', 'Kanton Neuenburg erhöht die Steuern'],
    ['FR', 'Freiburg/Fribourg: Staatsrat senkt die Steuern'],
    ['FR', 'Kanton Freiburg: Grosser Rat beschliesst das Budget'],
    ['FR', 'Stadt Freiburg baut eine Schule im Kanton Freiburg'],
    // «Stadt Freiburg» con un contesto svizzero (secondo segnale o legame del percorso legacy, senza marcatore estero).
    ['FR', 'Stadt Freiburg: Murten und Bulle FR bauen gemeinsam'],
    ['FR', 'Stadt Freiburg in der Schweiz baut eine Schule'],
  ];
  for (const [code, title] of swiss) {
    assert.equal(profileOf(code).anchors(title, 'https://example.invalid/a'), true, title);
  }
});

test('review 05:48Z (3): un toponimo estero e un altro cantone nella stessa frase: passa per l\'altro, non per quello escluso', () => {
  const title = 'Neuenburg am Rhein und der Kanton Bern: neue Buslinie für Einwohner';
  assert.equal(profileOf('BE').anchors(title, 'https://example.invalid/a'), true);
  assert.equal(profileOf('NE').anchors(title, 'https://example.invalid/a'), false);
  assert.equal(profileOf('NE').anchors('Neuenburg am Rhein und das Neuenburger Parlament', 'https://example.invalid/a'), true);
  // Anche una prova indipendente di QUEL gruppo (frontalieri, filtro della fonte) passa: la guardia toglie solo la menzione esclusa.
  assert.equal(profileOf('NE').anchors('Neuenburg am Rhein: Grenzgänger zahlen mehr', 'https://example.invalid/a'), true);
  assert.equal(profileOf('NE').anchors('Neuenburg am Rhein baut eine Brücke', 'https://example.invalid/a', undefined, 'NE'), true);
  assert.equal(profileOf('NE').anchors('Neuenburg am Rhein baut eine Brücke', 'https://example.invalid/a', undefined, 'FR'), false);
});

test('review 05:48Z (4): maskForeignToponymMentions tocca solo le menzioni escluse; senza esclusioni il testo torna identico', () => {
  assert.equal(maskForeignToponymMentions('NE', 'Neuenburg am Rhein eröffnet'), '  eröffnet');
  assert.equal(maskForeignToponymMentions('FR', 'Stadt Freiburg investiert in Baden-Württemberg'), 'Stadt   investiert in Baden-Württemberg');
  assert.equal(maskForeignToponymMentions('ZG', 'Stadt Zug: Zug entgleist, SBB prüft'), 'Stadt  :   entgleist, SBB prüft');
  // Nessun marcatore: identico, nemmeno normalizzato (apostrofo tipografico, trattino lungo).
  for (const [code, text] of [['NE', 'Neuenburg: Grosser Rat – Budget'], ['FR', 'Le Conseil d’Etat fribourgeois'], ['ZH', ''], ['ZH', null]]) {
    assert.equal(maskForeignToponymMentions(code, text), String(text ?? ''));
  }
  // I demonimi senza omonimi non si mascherano.
  assert.match(maskForeignToponymMentions('ZG', 'Zuger Firma investiert in Deutschland'), /Zuger/u);
  // Un comune con la sigla accanto a un marcatore estero e' annullato, come per il matcher (guard).
  assert.doesNotMatch(maskForeignToponymMentions('ZG', 'Cham ZG: Fest in Bayern'), /Cham/u);
});

test('review 05:48Z (5): il classifier condiviso e il profilo senza guardia restano quelli di prima (snapshot)', () => {
  const snapshot = [
    ['NE', 'Neuenburg am Rhein eröffnet den Weihnachtsmarkt', true],
    ['FR', 'Stadt Freiburg i. Br. eröffnet den Weihnachtsmarkt', true],
    ['FR', 'Stadt Freiburg im Breisgau eröffnet den Weihnachtsmarkt', false],
    ['FR', 'Stadt Freiburg investiert in Baden-Württemberg', true],
    ['NE', 'Neuenburg: Grosser Rat genehmigt das Budget', true],
    ['ZG', 'Zuger Schloss verschmiert', false],
  ];
  for (const [code, text, expected] of snapshot) {
    assert.equal(isInCantonArea(code, text), expected, text);
    // `isLocalArea` del profilo e' il classifier senza maschera: la guardia vive solo in `anchors`.
    assert.equal(profileOf(code).isLocalArea(text), expected, text);
  }
});

test('configurazione: ogni chiave ambiguous e ogni guard ha la sua voce, o l\'import lancia nominando la chiave', () => {
  const okSpec = { mention: /x/giu, maskForm: /x/giu, foreign: () => false, link: () => null };
  // La configurazione vera e' coerente (il modulo si importa).
  assert.doesNotThrow(() => validateAnchorConfig({ AA: { ambiguous: ['uno'], guard: 'uno' }, BB: {} }, { uno: okSpec }));
  // Configurazione inventata e incoerente: una chiave `ambiguous` senza voce.
  assert.throws(
    () => validateAnchorConfig({ AA: { ambiguous: ['uno', 'due'] } }, { uno: okSpec }),
    /DEFS\.AA\.ambiguous nomina «due», che non ha una voce in AMBIGUOUS_TOPONYMS/u,
  );
  // Un `guard` senza voce.
  assert.throws(
    () => validateAnchorConfig({ AA: { ambiguous: ['uno'], guard: 'tre' } }, { uno: okSpec }),
    /DEFS\.AA\.guard nomina «tre»/u,
  );
  // Una voce incompleta (manca `foreign`, `link` non e' una funzione, `maskForm` non e' una regex).
  assert.throws(() => validateAnchorConfig({}, { uno: { ...okSpec, foreign: undefined } }), /AMBIGUOUS_TOPONYMS\.uno\.foreign/u);
  assert.throws(() => validateAnchorConfig({}, { uno: { ...okSpec, link: 'x' } }), /AMBIGUOUS_TOPONYMS\.uno\.link/u);
  assert.throws(() => validateAnchorConfig({}, { uno: { ...okSpec, maskForm: 'x' } }), /AMBIGUOUS_TOPONYMS\.uno\.maskForm/u);
});

test('codice di gruppo: i profili dei 24 cantoni passano solo codici noti a findCantonNewsAnchor', () => {
  // Il solo chiamante e' `buildCantonProfile(...).anchors` (canton-section-profile.mjs), con `cantonSectionConfig(section).canton`.
  const ids = cantonSectionIds();
  assert.equal(ids.length, 24);
  for (const id of ids) {
    const profile = buildCantonProfile(id, { nationalTopicalKeywords: [], nationalAdmissionKeywords: [] });
    assert.ok(CANTON_NEWS_ANCHOR_CODES.includes(profile.canton), `${id}: ${profile.canton}`);
    assert.doesNotThrow(() => profile.anchors('Titolo qualunque senza luoghi', 'https://example.invalid/a'), id);
    assert.doesNotThrow(() => profile.anchors('', 'https://example.invalid/a'), id);
  }
});

test('principio di classe (F4-C): locativi veri per i toponimi-parola comune, giudizio per occorrenza, titolo e lead', () => {
  // «Bulle» e gli altri: l'articolo da solo (la/le/les) non e' un locativo; preposizione vera o contesto amministrativo si'.
  for (const [text, expected] of [
    ['Ville de Fribourg: La bulle immobilière menace', false],
    ['Ville de Fribourg: Les Bulle immobiliers menacent', false],
    ['Ville de Fribourg: le Bulle de la semaine', false],
    ['Ville de Fribourg: À Bulle, le marché reste calme', true],
    ['Ville de Fribourg: près de Bulle, un incendie', true],
    ['Ville de Fribourg: au Gruyères, un concert', true],
    ['Ville de Fribourg: le Gruyère se vend bien', false],
    ['Ville de Fribourg: La commune de Bulle adopte son budget', true],
    ['Ville de Fribourg: fromage de Gruyère récompensé', false],
    ['Ville de Fribourg: gratin au Gruyère à la une', false],
    ['Ville de Fribourg: concert en Gruyère samedi', true],
  ]) assert.equal(hasCantonNewsAnchor('FR', text), expected, text);
  // Un marcatore nel lead non annulla l'occorrenza del titolo; nel titolo stesso si'.
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Kanton Zug erhöht die Steuern', 'Die SBB und Bayern schauen zu.')), true);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Konzert in Zug', 'Die SBB melden Verspätungen. Auch in Bayern.')), true);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Konzert in Zug mit SBB-Extrazug', 'Die Gemeinde freut sich.')), false);
  // Le due occorrenze si giudicano ciascuna per conto suo: la prima e' ferroviaria, la seconda e' un locativo senza marcatori.
  assert.equal(hasCantonNewsAnchor('ZG', 'Der Zug nach Bern fällt aus. Konzert in Zug am Samstag'), true);
  // La maschera del percorso legacy e' per occorrenza: il «Neuenburg» tedesco si toglie, il «Kanton Neuenburg» di un'altra frase resta.
  assert.equal(
    maskForeignToponymMentions('NE', 'Neuenburg am Rhein eröffnet. Kanton Neuenburg senkt die Steuern'),
    ' eröffnet. Kanton Neuenburg senkt die Steuern'.replace(/^/u, ' '),
  );
  assert.match(maskForeignToponymMentions('FR', 'Freiburg: Deutschland-Reise. Freiburger Staatsrat tagt'), /Freiburger Staatsrat/u);
  assert.doesNotMatch(maskForeignToponymMentions('FR', 'Freiburg: Deutschland-Reise. Freiburger Staatsrat tagt'), /^Freiburg:/u);
  // La forma cantonale esplicita non si maschera mai: nessun marcatore la rende estera.
  assert.equal(maskForeignToponymMentions('ZG', 'Kanton Zug erhöht die Steuern, Bayern lacht'), 'Kanton Zug erhöht die Steuern, Bayern lacht');
  assert.equal(maskForeignToponymMentions('FR', 'Le canton de Fribourg et la France signent'), 'Le canton de Fribourg et la France signent');
  assert.equal(hasCantonNewsAnchor('FR', 'Il cantone di Friburgo e la Germania firmano'), true, 'forma italiana «cantone + nome»');
  // Parola intera: i marcatori esteri non prendono parole piu' lunghe.
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg: Deutschlandfunk berichtet'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kanton Zug: Tirolerhof eröffnet'), true);
  // Un'istituzione generica (Polizei, Gericht, Budget) non prova da sola Friburgo svizzera dopo «Freiburg:», mentre per «Zug:» basta.
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg: Polizei sucht Zeugen'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg: Kantonspolizei sucht Zeugen'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Polizei sucht Zeugen'), true);
});

test('review 08:52Z: demonimo + parola ferroviaria, flag delle forme case-sensitive, istituzione del lead', () => {
  // «Zuger» attaccato a una parola ferroviaria e' il treno; «Zuger Regierung» resta un'ancora, anche con una «Zugverbindung» altrove.
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Zugfahrt fällt aus'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Zugverbindung gestrichen'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Regierung streicht die Zugverbindung'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Regierung beschliesst Budget'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Der Zuger Zug fährt nicht'), false);
  // Le forme dichiarate case-sensitive restano tali anche nel percorso dei comuni con sigla: «bulle FR» minuscolo non e' Bulle.
  assert.equal(hasCantonNewsAnchor('FR', 'une bulle FR dans la phrase'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Bulle FR: nouvelle école'), true);
  // L'istituzione dopo «Zug:» si cerca nella frase del titolo, non nel lead.
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Zug: Entscheid vertagt', 'Gemeinde in Bayern streitet weiter.')), false);
  assert.equal(hasCantonNewsAnchor('ZG', withLead('Zug: Gemeinde beschliesst Budget', 'Mehr dazu.')), true);
});

test('review 09:28Z: «;» chiude la proposizione dell\'istituzione, codice Paese come suffisso, bahn-brechend', () => {
  // L'istituzione di una seconda proposizione (dopo «;») non da' il legame a «Zug:».
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Neue Velowege; Kantonsrat in Zürich beschliesst'), false);
  assert.equal(hasCantonNewsAnchor('ZG', 'Zug: Kantonsrat beschliesst Budget'), true);
  // Il codice del Paese estero attaccato alla menzione la rende estera; il codice del cantone no.
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg (DE) eröffnet Kantonsspital'), false);
  assert.equal(hasCantonNewsAnchor('NE', 'Neuenburg (NE) eröffnet Kantonsspital'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg (DE): Gemeinderat tagt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Freiburg (FR): Staatsrat tagt'), true);
  // Il «(DE)» di un'altra menzione della frase non annulla quella cantonale esplicita.
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg (DE) und Kanton Freiburg'), true);
  assert.doesNotMatch(maskForeignToponymMentions('NE', 'Neuenburg (DE) eröffnet'), /Neuenburg/u);
  // «bahn-brechend» non e' lessico ferroviario: un legame locativo valido resta tale.
  assert.equal(hasCantonNewsAnchor('ZG', 'Konzert in Zug mit bahn-brechend neuer Musik'), true);
});

test('review 09:56Z: un comune con omonimo estero («Bösingen») non e\' un secondo segnale di Friburgo', () => {
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg in Bösingen: Gemeinderat tagt'), false);
  assert.equal(hasCantonNewsAnchor('FR', 'Stadt Freiburg und Düdingen: Gemeinderat tagt'), true);
  // Con la sigla del cantone «Bösingen FR» resta un comune di Friburgo.
  assert.equal(hasCantonNewsAnchor('FR', 'Neue Schule in Bösingen FR eröffnet'), true);
});

test('review 10:26Z (2): «Zuger Zug hat Verspätung» è il treno; «Zuger Regierung hat…» e il cantone restano ancore', () => {
  for (const text of ['Zuger Zug hat Verspätung', 'Zuger Zug hat 20 Minuten Verspätung', 'Zuger Zug hatte heute Verspätung', 'Der Zuger Zug hat Verspätung']) {
    assert.equal(hasCantonNewsAnchor('ZG', text), false, text);
  }
  assert.equal(hasCantonNewsAnchor('ZG', 'Zuger Regierung hat Verspätung beim Budget'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Kanton Zug hat Verspätung bei der Steuererklärung'), true);
});

test('review 10:26Z (3): le virgolette e le parentesi di chiusura non impediscono il confine di frase', () => {
  // «Bayern» e «Deutschland» sono un'altra frase: non annullano il legame locativo svizzero di «in Zug».
  for (const text of [
    '„Neue Wohnungen in Zug.“ Bayern meldet neue Zahlen',
    'Neue Wohnungen in Zug.“ Bayern meldet neue Zahlen',
    'Bauen in Zug.» Deutschland meldet neue Zahlen',
    'Er sagte: «Wir investieren in Zug.» Deutschland zieht nach',
  ]) assert.equal(hasCantonNewsAnchor('ZG', text), true, text);
  // Nella stessa frase il marcatore estero continua ad annullare.
  assert.equal(hasCantonNewsAnchor('ZG', 'Neue Wohnungen in Zug und Bayern'), false);
});

test('«Gemeinderat»/«Stadtrat» davanti a «Freiburg»/«Neuenburg» non sono un legame cantonale; per Zugo si', () => {
  for (const title of [
    'Gemeinderat Freiburg beschliesst das Budget 2027',
    'Stadtrat Freiburg plant neue Wohnungen',
  ]) assert.equal(hasCantonNewsAnchor('FR', title), false, title);
  assert.equal(hasCantonNewsAnchor('NE', 'Gemeinderat Neuenburg beschliesst das Budget 2027'), false);
  // Organi cantonali e disambiguatori espliciti restano un legame.
  assert.equal(hasCantonNewsAnchor('FR', 'Staatsrat Freiburg beschliesst das Budget 2027'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Gemeinderat Kanton Freiburg beschliesst das Budget 2027'), true);
  assert.equal(hasCantonNewsAnchor('ZG', 'Stadtrat Zug beschliesst das Budget 2027'), true);
});

// ── Review R2 della PR #96 (HEAD 027b58b9): demonimi ambigui e locativi francesi ──

test('R2 (1): «fribourgeois» riferito a una squadra tedesca non ancora FR; il cantone esplicito si', () => {
  for (const text of [
    'Le club fribourgeois SC Freiburg bat Dortmund en Bundesliga',
    'Un joueur fribourgeois du SC Freiburg signe en Allemagne',
    'Le maire fribourgeois de Freiburg im Breisgau inaugure le marché de Noël',
  ]) assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  for (const text of [
    'Le Conseil d\'Etat fribourgeois adopte le budget',
    'Les Fribourgeois votent le budget du canton',
    'Le club fribourgeois du canton de Fribourg bat un adversaire allemand',
    'Un joueur fribourgeois du canton de Fribourg signe en Allemagne',
  ]) assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  for (const text of [
    'Le club fribourgeois du SC Freiburg bat des joueurs suisses en Allemagne',
    'Le club fribourgeois du SC Freiburg affronte une équipe romande',
    'Le club fribourgeois du SC Freiburg se rend à Delémont',
  ]) assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  // Un marcatore estero in un'altra frase non annulla il demonimo.
  assert.equal(hasCantonNewsAnchor('FR', 'Le Conseil d\'Etat fribourgeois adopte le budget. Le SC Freiburg gagne en Bundesliga'), true);
});

test('R2 (2): «jurassien» riferito al Jura francese non ancora JU; Jura svizzero esplicito si', () => {
  for (const text of [
    'Le vin jurassien de Franche-Comté séduit en France',
    'Un agriculteur jurassien du département du Jura, en France, manifeste',
    'Le fromage jurassien de Lons-le-Saunier primé en France',
    'Les Jurassiens du département du Jura, en France, ont rencontré des travailleurs suisses',
    'Le vin jurassien de Franche-Comté est servi avec un fromage de Gruyère',
    'Les Jurassiens du département du Jura, en France, visitent le canton de Fribourg',
  ]) assert.equal(hasCantonNewsAnchor('JU', text), false, text);
  for (const text of [
    'Le Gouvernement jurassien adopte le budget',
    'Le canton du Jura: le Parlement jurassien vote le budget',
    'Un agriculteur jurassien de Delémont manifeste en Suisse',
    'Un producteur jurassien exporte vers la France et l\'Allemagne depuis le canton du Jura',
  ]) assert.equal(hasCantonNewsAnchor('JU', text), true, text);
});

test('R2 (3): «et», «ou», «c\'est» non sono locativi: «Neuchâtel et Fribourg» non prova FR', () => {
  for (const text of [
    'Neuchâtel et Fribourg comparent leurs budgets',
    'Genève ou Fribourg, le choix reste ouvert',
    'C\'est Fribourg qui gagne ce soir',
  ]) assert.equal(hasCantonNewsAnchor('FR', text), false, text);
  // Locativi autentici.
  for (const text of ['Nouvelle route à Fribourg', 'Un projet pour Fribourg', 'Les écoles de Fribourg ferment']) {
    assert.equal(hasCantonNewsAnchor('FR', text), true, text);
  }
  // Riferimenti espliciti a Friburgo svizzera.
  assert.equal(hasCantonNewsAnchor('FR', 'Kanton Freiburg: Staatsrat beschliesst das Budget'), true);
  assert.equal(hasCantonNewsAnchor('FR', 'Neuchâtel et le canton de Fribourg comparent leurs budgets'), true);
});

test('R2: i demonimi esteri vengono mascherati anche nel percorso legacy', () => {
  const fr = 'Le club fribourgeois du SC Freiburg se rend à Delémont';
  const ju = 'Les Jurassiens du département du Jura, en France, visitent le canton de Fribourg';
  assert.doesNotMatch(maskForeignToponymMentions('FR', fr), /fribourgeois/iu);
  assert.doesNotMatch(maskForeignToponymMentions('JU', ju), /jurassien/iu);
  assert.match(maskForeignToponymMentions('FR', 'Le club fribourgeois du canton de Fribourg bat un adversaire allemand'), /fribourgeois/iu);
  assert.match(maskForeignToponymMentions('JU', 'Le Gouvernement jurassien du canton du Jura adopte le budget'), /jurassien/iu);
});

test('R3: Fribourg-Gottéron resta un riferimento svizzero accanto a SC Freiburg', () => {
  const text = 'Fribourg-Gottéron bat SC Freiburg en match amical';
  assert.equal(hasCantonNewsAnchor('FR', text), true);
  const masked = maskForeignToponymMentions('FR', text);
  assert.match(masked, /Fribourg-Gottéron/u);
  assert.doesNotMatch(masked, /SC Freiburg/u);
});
