/**
 * local-news.test.mjs — what the frontaliere section admits as local news.
 *
 * Owner decision of 2026-09-25: «Fai passare anche queste notizie: cronaca
 * nera, sport, cultura e incidenti stradali», in Ticino and in the provinces
 * of Varese, Como and VCO. The reviews of PR #1871 asked for the place to be
 * decided from a complete geographic source, filtered by canton and province
 * (the anchor gate of the scan also accepts Zurich, Bern and the border comuni
 * of Sondrio and Lecco), and for the kind to be matched on word boundaries.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LOCAL_NEWS_PROVINCES,
  TICINO_LOCAL_NEWS_SECTIONS,
  countLocalNewsHits,
  countTicinoLocalNewsHits,
  hasPoliticalSignal,
  hasLocalNewsSignal,
  isInLocalNewsArea,
  isInTicinoNewsArea,
  isLocalNews,
  isTicinoLocalNews,
  isTicinoLocalNewsSection,
  isSportEvent,
  joinNewsParts,
  newsSentences,
  restrictTextToTicino,
  sportEventTerm,
  subjectParticipates,
  tellsMatch,
  ticinoSentenceLocalProof,
  ticinoSportParticipation,
} from '../scripts/lib/local-news.mjs';

test('local news in Ticino and in the provinces of Varese, Como and VCO', () => {
  for (const text of [
    'Rapina in gioielleria a Chiasso, due arresti',
    'Incidente stradale a Lugano, nessun ferito grave',
    "Hockey, l'HC Lugano vince il derby con l'Ambrì",
    'Ecco i vincitori del Locarno Film Festival 2026',
    'Incidente a Porto Ceresio, strada chiusa per due ore',
    'Furto a Domodossola, fermato un uomo',
    'Mostra al museo di Varese fino a marzo',
    'Scontro fra due auto a Cantello: un incidente senza feriti',
  ]) {
    assert.equal(isLocalNews(text), true, `non riconosciuta come cronaca locale: ${text}`);
  }
});

test('the same kinds of news elsewhere are not local', () => {
  for (const text of [
    'Festival a Zurigo, migliaia di visitatori',
    'Arresto a Sondrio per spaccio',
    'Concerto a Lecco sabato sera',
    'Omicidio a Milano, fermato il sospettato',
    'Festa a Tirano, concerto in piazza',
  ]) {
    assert.equal(isLocalNews(text), false, `presa per cronaca locale: ${text}`);
  }
});

test('every Ticino comune and locality counts, from the BFS list', () => {
  // Localities that are not comuni of their own (aliases of the BFS list).
  assert.equal(isInLocalNewsArea('Furto in un negozio di Pregassona'), true);
  assert.equal(isInLocalNewsArea('Incendio in un capannone a Giubiasco'), true);
  // Two-part names: the whole and each part.
  assert.equal(isInLocalNewsArea('Sagra di Tenero-Contra'), true);
});

test('Ticino comuni that are also ordinary words count only after a locative', () => {
  assert.equal(isLocalNews('Incidente a Paradiso, strada chiusa'), true);
  assert.equal(isLocalNews('Concerto di Tenero in piazza'), true);
  assert.equal(isLocalNews('Rissa a Vaglio, due feriti'), true);
  assert.equal(isInLocalNewsArea('Tenero incontro al festival di Berna'), false);
  assert.equal(isInLocalNewsArea('Paradiso fiscale e omicidio a Roma'), false);
  assert.equal(isInLocalNewsArea('Al vaglio degli inquirenti un omicidio a Roma'), false);
  assert.equal(isLocalNews('Furto a Vira, fermato un uomo'), true);
  assert.equal(isInLocalNewsArea('Il governo vira sul salario minimo'), false);
  // Followed by another capitalised word, it is a different place.
  assert.equal(isInLocalNewsArea('Rapina a Sessa Aurunca'), false);
  assert.equal(isInLocalNewsArea('Incidente a Torricella Peligna'), false);
});

test('localities named by a common noun count only in their full form', () => {
  assert.equal(isInLocalNewsArea('Concerto a Locarno Monti'), true);
  assert.equal(isInLocalNewsArea('Sagra di paese in un borgo dei monti'), false);
});

test('places outside the area that contain a Ticino name do not count', () => {
  assert.equal(isInLocalNewsArea('Incidente a Castel San Pietro Terme'), false);
  assert.equal(isInLocalNewsArea('Incidente a Castel San Pietro'), true);
});

test('names that span the border of the area do not place a text', () => {
  // Lago Maggiore also touches Novara, the Lario Lecco, the Gottardo Uri,
  // San Bernardino is in Graubünden.
  for (const text of [
    'Incidente in galleria sul Gottardo, coda di 5 km',
    'Festival ad Arona sul Lago Maggiore',
    'Incidente sul Lario, chiusa la statale',
    'Incidente al San Bernardino, passo chiuso',
    'Rapina a Berna, fermati due uomini',
  ]) {
    assert.equal(isLocalNews(text), false, `presa per cronaca locale: ${text}`);
  }
});

test('border comuni count only in the three provinces of the area', () => {
  assert.deepEqual([...LOCAL_NEWS_PROVINCES], ['VA', 'CO', 'VB']);
  assert.equal(isInLocalNewsArea('Festa a Cernobbio'), true); // CO
  assert.equal(isInLocalNewsArea('Festa a Tirano'), false); // SO
});

test('kind and place are both needed, and the hit count is zero outside the area', () => {
  assert.equal(hasLocalNewsSignal('Il Gran Consiglio approva il preventivo a Bellinzona'), false);
  assert.equal(isLocalNews('Il Gran Consiglio approva il preventivo a Bellinzona'), false);
  assert.equal(countLocalNewsHits('Incidente e poi un altro incidente a Zurigo'), 0);
  assert.equal(countLocalNewsHits('Incidente e poi un altro incidente a Lugano'), 2);
});

test('a stem fires only at the start of a word', () => {
  for (const text of [
    'Trasporti pubblici: nuovi orari TILO',
    'I dati dimostrano una crescita',
    'Nuovo sportello per i frontalieri a Chiasso',
    'Concertazione sociale sul salario minimo a Lugano',
    'Una società multiculturale e plurilingue',
  ]) {
    assert.equal(hasLocalNewsSignal(text), false, `segnale dentro una parola: ${text}`);
  }
  assert.equal(hasLocalNewsSignal('Arrestato a Mendrisio'), true);
  assert.equal(hasLocalNewsSignal('Due squadre sportive a Lugano'), true);
});

test('ordinary economic words are not signals', () => {
  // investito (invested), rassegna stampa, esposizione al rischio, mostra (verb).
  for (const text of [
    "L'azienda ha investito 10 milioni a Lugano",
    'Rassegna stampa del Ticino',
    "Esposizione al rischio di cambio per chi lavora a Chiasso",
    "Il sondaggio mostra che i salari a Lugano crescono",
  ]) {
    assert.equal(isLocalNews(text), false, `presa per cronaca locale: ${text}`);
  }
});

test('kind and place must describe the same event', () => {
  // Third review of PR #1871: two independent scans of the whole text let an
  // arrest in Milan through on an incidental mention of Ticino.
  for (const text of [
    'Arresto a Milano, ricercato anche in Ticino',
    'Arresto a Milano. Il Ticino rafforza i controlli alla frontiera.',
    'La polizia ticinese ha arrestato un uomo a Milano',
    'Omicidio a Milano https://www.rsi.ch/news/ticino/omicidio-lugano-123',
    'Cronaca: omicidio a Milano',
  ]) {
    assert.equal(isLocalNews(text), false, `presa per cronaca locale: ${text}`);
  }
  assert.equal(countLocalNewsHits('Rapina a Lugano. Rapina a Milano.'), 1);
});

test('the place of the event: after a preposition, as a dateline, or the area in the same sentence', () => {
  for (const text of [
    'Lugano, rapina in banca',
    'Chiasso: due arresti per spaccio',
    'Incidente sulla A2 a Bellinzona', // a road is not a place
    'Concerto di Natale a Lugano', // nor is a feast day
    'Il Festival del film di Locarno apre con un record',
    'Rapina nel Luganese, due arresti', // after a preposition the adjective is a region
  ]) {
    assert.equal(isLocalNews(text), true, `non riconosciuta come cronaca locale: ${text}`);
  }
});

test('sport is placed by the club, not by the venue', () => {
  assert.equal(isLocalNews('Calcio, il Lugano pareggia a Basilea'), true);
  assert.equal(isLocalNews("Hockey: l'Ambrì vince a Zurigo"), true);
  assert.equal(isLocalNews('Calcio: il Basilea batte lo Young Boys a Berna'), false);
  // A demonym is a person, not a club.
  assert.equal(isLocalNews('Il tennista ticinese vince a Parigi'), false);
});

test('a demonym or a river does not place the event', () => {
  // Fourth review of PR #1871: with no place in the sentence, «ticinese» or
  // the river Ticino used to be enough.
  for (const text of [
    'Un ticinese arrestato',
    'La polizia ticinese ha arrestato due uomini',
    'Incidente sul fiume Ticino',
    'Incidente sul Ticino a Pavia',
  ]) {
    assert.equal(isLocalNews(text), false, `presa per cronaca locale: ${text}`);
  }
  assert.equal(isLocalNews('Incidente in Ticino, due feriti'), true);
});

test('the place of the event decides over the organiser or the owner', () => {
  // Fifth review of PR #1871: the nearest place was the organiser's.
  assert.equal(isLocalNews('Festival del Comune di Lugano a Zurigo'), false);
  assert.equal(isLocalNews('Arrestato un uomo fuggito da Chiasso a Milano'), false);
  // With no place of the event, the genitive place is where it happens.
  assert.equal(isLocalNews('Il Festival del film di Locarno apre con un record'), true);
  assert.equal(isLocalNews('Rapina in una gioielleria di Lugano, due arresti'), true);
  // A multi-word place with an article inside it.
  assert.equal(isLocalNews('Concerto al Palazzo dei Congressi di Lugano'), true);
});

test('the word «sport» counts, «sportello» does not', () => {
  assert.equal(hasLocalNewsSignal('Sport a Lugano'), true);
  assert.equal(isLocalNews('Sport a Lugano: il Lugano chiude la stagione'), true);
  assert.equal(hasLocalNewsSignal('Nuovo sportello a Chiasso'), false);
});

test('sport is placed by the club, not by the venue alone', () => {
  // Sixth review of PR #1871: a match between two outside clubs played in
  // Lugano is not Ticino sport.
  assert.equal(isLocalNews('Calcio: il Basilea batte lo Young Boys a Lugano'), false);
  assert.equal(isLocalNews('Sport a Lugano: il Lugano chiude la stagione'), true);
  assert.equal(isLocalNews('La maratona di Lugano attira mille corridori'), true);
});

test('ambiguous Ticino names take the same prepositions as the event matcher', () => {
  // Sixth review of PR #1871: «presso Tenero» was not a place.
  assert.equal(isLocalNews('Concerto presso Tenero'), true);
  assert.equal(isLocalNews('A Paradiso rapina in banca'), true);
  // «Riviera» alone is the coast far more often than the comune.
  assert.equal(isLocalNews('Incendio nella Riviera ligure'), false);
  assert.equal(isLocalNews('Incendio a Lodrino, evacuate due case'), true);
});

// Owner decision of 2026-12-05: canton-ti publishes the same kinds of local
// news, but ONLY for Ticino. The frontaliere section keeps its wider area.

test('Ticino only: the same kinds of news in the canton, in every region and comune', () => {
  for (const text of [
    'Rapina in gioielleria a Chiasso, due arresti',
    'Incidente stradale a Lugano, nessun ferito grave',
    "Hockey, l'HC Lugano vince il derby con l'Ambrì",
    'Ecco i vincitori del Locarno Film Festival 2026',
    'Incidente a Morcote, strada chiusa per due ore',
    'Furto in un negozio di Pregassona, fermato un uomo',
    'Rapina nel Mendrisiotto, un arresto',
    'Concerto a Tenero sabato sera',
  ]) {
    assert.equal(isTicinoLocalNews(text), true, `non e' cronaca locale del Ticino: ${text}`);
    assert.ok(countTicinoLocalNewsHits(text) >= 1, `nessun hit: ${text}`);
  }
});

test('Ticino only: the provinces of Varese, Como and VCO, local for frontaliere, are not', () => {
  for (const text of [
    'Furto a Domodossola, fermato un uomo',
    'Mostra al museo di Varese fino a marzo',
    'Scontro fra due auto a Cantello: un incidente senza feriti',
    'Incidente a Como: ferito un motociclista',
    'Rapina nel Varesotto, due arresti',
  ]) {
    assert.equal(isLocalNews(text), true, `presupposto: frontaliere la ammette: ${text}`);
    assert.equal(isTicinoLocalNews(text), false, `non e' Ticino: ${text}`);
    assert.equal(countTicinoLocalNewsHits(text), 0, text);
  }
  assert.equal(isInLocalNewsArea('Rapina a Varese'), true);
  assert.equal(isInTicinoNewsArea('Rapina a Varese'), false);
  assert.equal(isInTicinoNewsArea('Rapina a Lugano'), true);
});

test('Ticino only: kind and place still have to belong to the same event', () => {
  // The same reading as isLocalNews, with the area narrowed.
  assert.equal(isTicinoLocalNews('Arresto a Milano, ricercato anche in Ticino'), false);
  assert.equal(isTicinoLocalNews('Concerto a Zurigo, migliaia di visitatori'), false);
  assert.equal(isTicinoLocalNews('Calcio: il Basilea batte lo Young Boys a Lugano'), false);
  assert.equal(isTicinoLocalNews('Sport a Lugano: il Lugano batte il Basilea'), true);
  // Il club soggetto della frase conta anche senza un verbo di gara; una menzione senza partecipazione no.
  assert.equal(isTicinoLocalNews('Sport a Lugano: il Lugano chiude la stagione'), true, 'il club e\' il soggetto grammaticale');
  assert.equal(isTicinoLocalNews('Nuovo sportello a Chiasso'), false);
});

test('the frontaliere reading is untouched by the Ticino one', () => {
  assert.deepEqual([...LOCAL_NEWS_PROVINCES], ['VA', 'CO', 'VB']);
  assert.equal(isLocalNews('Incidente a Como: ferito un motociclista'), true);
  assert.equal(countLocalNewsHits('Rapina a Lugano, arrestati due uomini'), countTicinoLocalNewsHits('Rapina a Lugano, arrestati due uomini'));
});

test('only canton-ti publishes Ticino local news: the other 23 cantons keep D6/D12', () => {
  assert.deepEqual([...TICINO_LOCAL_NEWS_SECTIONS], ['canton-ti']);
  assert.equal(isTicinoLocalNewsSection('canton-ti'), true);
  for (const section of ['canton-zh', 'canton-gr', 'canton-vs', 'frontaliere', 'svizzera', undefined, '']) {
    assert.equal(isTicinoLocalNewsSection(section), false, String(section));
  }
});

// Revisione della PR #106 del corpus: «incidente a Gaggiolo» non puo' far passare
// la cronaca di Cantello (VA) nel profilo canton-ti. Stessa regola per ogni
// toponimo di confine che il Ticino condivide con l'Italia.
test('Ticino only: a border name shared with Italy is not Ticino on its own', () => {
  for (const text of [
    'Incidente a Gaggiolo, due feriti',
    'Incidente a Gaggiolo, intervenuti i carabinieri di Cantello',
    'Rapina a Ponte Tresa, due arresti',
    'Rapina a Lavena Ponte Tresa, un arresto',
    'Arresto al valico di Brogeda',
    'Incidente a Porto Ceresio, strada chiusa per due ore',
    'Incidente a Ponte Chiasso, un ferito',
    'Furto a Brissago-Valtravaglia, due denunce',
    'Furto a Cannobio, un arresto',
    'Gara delle Tre Valli Varesine di ciclismo',
    'Rapina nel Parco del Ticino, un arresto',
  ]) {
    assert.equal(isTicinoLocalNews(text), false, `Ticino per errore: ${text}`);
    assert.equal(countTicinoLocalNewsHits(text), 0, text);
  }
  // Il loro nome da solo non e' un luogo ticinese.
  for (const text of ['Gaggiolo', 'a Gaggiolo', 'valico di Brogeda', 'a Ponte Tresa', 'lago Ceresio', 'Ponte Chiasso', 'Brissago-Valtravaglia']) {
    assert.equal(isInTicinoNewsArea(text), false, text);
  }
});

test('Ticino only: the same names count when the sentence anchors them to Ticino', () => {
  for (const text of [
    'Incidente a Gaggiolo, nel Mendrisiotto, due feriti',
    'Incidente a Stabio, al valico del Gaggiolo',
    'Incidente a Ponte Tresa (TI), un ferito',
    'Rapina a Ponte Tresa svizzera, due arresti',
    'Incidente al valico di Gaggiolo, lato svizzero: due feriti',
    'Coda al valico di Gaggiolo verso il Ticino per un incidente',
    'Incidente a Gaggiolo (Stabio), due feriti',
    'Sequestro alla dogana di Brogeda, Chiasso: un arresto',
  ]) {
    assert.equal(isTicinoLocalNews(text), true, `non riconosciuta: ${text}`);
  }
  // Le comuni svizzere dei due lati restano Ticino: Chiasso, Stabio, Brissago.
  assert.equal(isTicinoLocalNews('Incidente a Chiasso, un ferito'), true);
  assert.equal(isTicinoLocalNews('Furto a Brissago, un arresto'), true);
  // Un contesto italiano accanto al nome non lo porta in Ticino.
  assert.equal(isTicinoLocalNews('Incidente a Gaggiolo, i carabinieri di Cantello e di Varese'), false);
  // Prova positiva (review 01:44Z): un altro luogo o un'altra ancora ticinese ALTROVE nella frase non basta.
  for (const text of [
    'Incidente a Gaggiolo, il sindaco di Lugano commenta',
    'Incidente a Ponte Tresa, il sindaco di Lugano commenta',
    'Incidente a Gaggiolo, a Lugano un comunicato',
    'Incidente a Gaggiolo: è intervenuta la polizia cantonale ticinese',
    'Rapina a Ponte Tresa, fuga verso Lugano',
    'Incidente a Ponte Tresa, i soccorsi arrivano dal Mendrisiotto',
  ]) {
    assert.equal(isTicinoLocalNews(text), false, `Ticino per errore: ${text}`);
  }
  // Il caso della review: Lugano altrove nella frase non qualifica Gaggiolo. Il secondo evento
  // (rissa a Lugano) perde il pareggio di distanza con Gaggiolo: falso negativo noto e accettato.
  assert.equal(isTicinoLocalNews('Incidente a Gaggiolo e rissa a Lugano'), false);
  // Qui la rapina e' davvero di Lugano: conta lei (1 hit), l'incidente di Ponte Tresa no.
  assert.equal(countTicinoLocalNewsHits('Incidente a Ponte Tresa e rapina a Lugano'), 1);
  assert.equal(countTicinoLocalNewsHits('Incidente a Gaggiolo (TI) e rissa a Lugano'), 2);
  // Il comune ticinese deve essere adiacente al nome, non dall'altra parte del crossing.
  assert.equal(isTicinoLocalNews('Incidente a Cantello, al valico del Gaggiolo'), false);
  assert.equal(isTicinoLocalNews('Incidente a Stabio, al valico del Gaggiolo'), true);
});

test('the frontaliere reading still takes the border names, the provinces being its area', () => {
  for (const text of [
    'Incidente a Gaggiolo, due feriti',
    'Rapina a Porto Ceresio, due arresti',
    'Furto a Brissago-Valtravaglia, due denunce',
    'Arresto al valico di Brogeda',
  ]) {
    assert.equal(isLocalNews(text), true, text);
  }
});

// Revisione della PR #106 del corpus: la sede non e' sport del Ticino.
test('Ticino only: sport is the club or the athlete of Ticino, never the venue alone', () => {
  // Estranei giocati in Ticino: fuori, come sulla sezione frontaliere.
  for (const text of [
    'Tennis: Novara batte Monza a Tenero',
    'Calcio: il Basilea batte lo Young Boys a Lugano',
    'Tennis: Rossi vince il torneo a Tenero',
  ]) {
    assert.equal(isTicinoLocalNews(text), false, `sport estraneo giocato in Ticino: ${text}`);
    assert.equal(isLocalNews(text), false, `presupposto: lo stesso per la sezione frontaliere: ${text}`);
  }
  // La squadra o l'atleta e' ticinese.
  for (const text of [
    "Hockey: l'Ambrì batte il Lugano alla Valascia",
    'Tennis: il ticinese Rossi vince a Tenero',
    "Hockey, l'HC Lugano batte l'Ambrì Piotta nel derby",
    'Il Lugano pareggia a Basilea nel campionato di calcio',
    'Basket, la SAV Vacallo vince il derby con la Sam Massagno',
  ]) {
    assert.equal(isTicinoLocalNews(text), true, `sport ticinese non riconosciuto: ${text}`);
  }
  // Il luogo della gara non conta: l'atleta nominato come ticinese vale ovunque.
  assert.equal(isTicinoLocalNews('Tennis: il ticinese Rossi vince a Parigi'), true);
  assert.equal(isTicinoLocalNews('Tennis: la ticinese Lara Rossi vince a Sankt Moritz'), true);
  assert.equal(isTicinoLocalNews('Tennis: Lara Rossi ticinese vince a Zurigo'), true);
  assert.equal(isTicinoLocalNews('Tennis: Lara Rossi del Ticino vince a Zurigo'), true);
  // Il demonimo conta se lega l'atleta o la squadra, non il pubblico; la sede da sola non basta.
  assert.equal(isTicinoLocalNews('Federer vince a Tenero davanti ai tifosi ticinesi'), false);
  assert.equal(isTicinoLocalNews('Tennis: la finale si gioca a Lugano, con molti ticinesi tra il pubblico'), false);
  assert.equal(isTicinoLocalNews('Tennis: la finale si gioca a Lugano davanti a molti ticinesi'), false);
  assert.equal(isTicinoLocalNews('Calcio: Novara batte Monza a Lugano'), false);
  assert.equal(isTicinoLocalNews('Il tennista ticinese vince a Zurigo'), false);
  assert.equal(isTicinoLocalNews("L'HC Lugano batte lo Zurigo alla Cornèr Arena"), true);
  // Comuni italiani che hanno «Ticino» nel nome non sono il cantone.
  for (const text of ['Incidente a Boffalora sopra Ticino', 'Incidente a Bernate Ticino', 'Rapina a Marano Ticino']) {
    assert.equal(isTicinoLocalNews(text), false, text);
  }
  // Il luogo e' quello piu' vicino alla parola sportiva, non uno qualsiasi della frase.
  assert.equal(isTicinoLocalNews('Il tennista ticinese vince a Parigi, poi si allena a Tenero'), false);
  // «Il tennista ticinese» senza nome non basta, neanche a Lugano: falso negativo accettato.
  assert.equal(isTicinoLocalNews('Il tennista ticinese vince a Lugano davanti al pubblico di casa'), false);
  assert.equal(isTicinoLocalNews('La squadra ticinese gioca a Zurigo; la squadra rientra ad Ambrì'), false);
  assert.equal(isTicinoLocalNews('Gioca a Zurigo; la squadra rientra ad Ambrì'), false);
  assert.equal(isTicinoLocalNews('Tennis: il ticinese Rossi vince'), true);
  // E la lettura della sezione frontaliere non guadagna la regola dell'atleta.
  assert.equal(isLocalNews('Tennis: il ticinese Rossi vince a Tenero'), false);
});

// Prova positiva (review 01:44Z): lo sport del Ticino e' il SOGGETTO della gara, un club di
// un elenco chiuso o un atleta nominato come ticinese; il luogo non conta.
test('Ticino only: sport is a club of the closed list or a named Ticino athlete, wherever it plays', () => {
  for (const text of [
    "L'HC Lugano batte lo Zurigo",
    "Hockey: l'Ambrì-Piotta perde a Zugo",
    "Calcio: l'AC Bellinzona batte il Chiasso a Zurigo",
    'Calcio: il FC Chiasso pareggia a Winterthur',
    'Calcio: il FC Locarno vince a Sion',
    'Basket: i Lugano Tigers vincono a Ginevra',
    'Basket: la SAV Vacallo perde a Friburgo',
    'Tennis: la ticinese Lara Rossi vince a Sankt Moritz',
    'Il Lugano pareggia a Basilea nel campionato di calcio',
  ]) {
    assert.equal(isTicinoLocalNews(text), true, `sport ticinese non riconosciuto: ${text}`);
  }
  for (const text of [
    'Calcio: Novara batte Monza a Lugano',
    'Calcio: il Basilea batte lo Young Boys a Lugano',
    'Tennis: la finale si gioca a Lugano, con molti ticinesi tra il pubblico',
    'Hockey: lo Zurigo batte il Berna a Ambrì',
    'Calcio: il Como batte il Varese a Chiasso',
  ]) {
    assert.equal(isTicinoLocalNews(text), false, `sport estraneo: ${text}`);
  }
  // La sezione frontaliere non guadagna la regola: la sua lettura e' quella di prima.
  assert.equal(isLocalNews('Tennis: la ticinese Lara Rossi vince a Sankt Moritz'), false);
  assert.equal(isLocalNews('Il Lugano pareggia a Basilea nel campionato di calcio'), true);
});

// Revisione PR #106 (02:45Z e 03:24Z): un solo passaggio di restrizione del testo per canton-ti.
test('restrictTextToTicino: omonimi di confine senza segno chiuso, «Ticino» dei toponimi italiani e del fiume', () => {
  const r = (text) => restrictTextToTicino(text);
  // Omonimi di confine (02:45Z).
  assert.equal(r('Incidente a Ponte Tresa, disagi al valico').includes('Tresa'), false);
  assert.equal(r('Incidente a Ponte Tresa (TI), disagi al valico'), 'Incidente a Ponte Tresa (TI), disagi al valico');
  assert.equal(r('Ponte Tresa svizzera, code in dogana'), 'Ponte Tresa svizzera, code in dogana');
  assert.equal(r('Disagi a Gaggiolo, nel Mendrisiotto').includes('Gaggiolo'), true);
  assert.equal(r('Incidente a Gaggiolo e rissa a Lugano').includes('Gaggiolo'), false);
  assert.equal(r('Incidente a Lavena Ponte Tresa').includes('Tresa'), false);
  // «Ticino» dentro un toponimo italiano (lista chiusa e pattern generale).
  for (const text of ['Cantiere a Marano Ticino', 'Cantiere a Bernate Ticino', 'Lavori a Boffalora sopra Ticino',
    'Lavori a Castelletto sopra Ticino', 'Lavori a Carbonara al Ticino', 'Lavori a Pombia Ticino', 'Lavori a Cassinetta sul Ticino']) {
    assert.equal(/ticino/i.test(r(text)), false, text);
  }
  // Il fiume, il parco e la valle lombardi, la riva e l'argine.
  for (const text of ['Piena del fiume Ticino a Pavia', 'Escursione nel Parco del Ticino', 'Sulla riva del Ticino a Vigevano', "Lungo l'argine del Ticino a Pavia"]) {
    assert.equal(/ticino/i.test(r(text)), false, text);
  }
  // Il Ticino vero resta leggibile, anche vicino a una parola maiuscola o a una funzione.
  for (const text of ['Bellinzona, piena del Ticino', 'Nel Ticino scatta l\'allerta', 'Il Ticino vota domenica', 'Il Canton Ticino approva il preventivo',
    'Radio Ticino e il Corriere del Ticino', 'Rapina a Lugano, polizia cantonale ticinese', 'Cantone Ticino: nuova legge']) {
    assert.equal(r(text), text, text);
  }
  assert.equal(r(''), '');
  assert.equal(r('Rissa a Lugano'), 'Rissa a Lugano');
  assert.equal(joinNewsParts('Titolo', undefined, ' ', 'Lead'), 'Titolo\nLead');
  // Gli URL non si toccano e gli scostamenti restano.
  const withUrl = 'Cantiere a Marano Ticino https://example.test/marano-ticino';
  assert.equal(r(withUrl).length, withUrl.length);
  assert.equal(r(withUrl).endsWith('https://example.test/marano-ticino'), true);
});

// Revisione PR #106 (03:24Z): un club o un atleta e' il soggetto solo se PARTECIPA all'evento.
test('Ticino sport: il club conta solo se partecipa alla gara (verbo, punteggio o sfida, genitivo di esito)', () => {
  const cases = [
    ["Il pubblico dell'HC Lugano celebra la vittoria del Novara", false],
    ["Tifosi dell'FC Lugano in trasferta a Basilea", false],
    ["Hockey, la pista dell'HC Lugano ospita il derby", false],
    ["Calcio: il pubblico dell'FC Lugano batte i tamburi", false],
    ["Hockey: i sostenitori dell'HC Ambrì-Piotta vincono il premio fedeltà", false],
    ["Vittoria dell'HC Lugano contro lo Zurigo", true],
    ["Sconfitta dell'HC Ambrì-Piotta a Davos", true],
    ["L'Ambrì affronta il Davos", true],
    ["Hockey: HC Lugano–Zurigo 3-2", true],
    ['Hockey: Lugano-Ambrì', true],
    ["Hockey: Zurigo contro l'HC Lugano", true],
    ['Hockey: HC Lugano vs Zurigo', true],
    ['Hockey: lo Zurigo supera il Lugano', true],
    // Un atleta nominato come ticinese: stessa regola.
    ['Tennis: la ticinese Lara Rossi vince a Sankt Moritz', true],
    ['Tennis: il ticinese Rossi affronta Federer a Parigi', true],
    ['Tennis: i tifosi della ticinese Lara Rossi esultano a Lugano', false],
    ['Tennis: il pubblico del ticinese Rossi applaude a Tenero', false],
    ['Tennis: Lara Rossi, ticinese, ha un nuovo sponsor', true], // l'atleta e' il soggetto (d)
    ['Tennis: il nuovo sponsor della ticinese Lara Rossi arriva da Zurigo', false],
    // (d) il club e' il soggetto grammaticale della frase.
    ['Il Lugano chiude la stagione al terzo posto', true],
    ["L'HC Ambrì-Piotta annuncia il nuovo allenatore", true],
    ['Hockey: il Lugano ha già chiuso la stagione', true],
    ["Hockey: l'HC Lugano ufficialmente annuncia l'ingaggio di un portiere", true],
    ["Hockey: il pubblico dell'HC Lugano celebra la vittoria del Novara", false],
    ['Hockey: tifosi del Lugano chiudono la stagione', false],
    ["Hockey: la pista dell'HC Lugano chiude la stagione", false],
    ['Hockey: lo Zurigo vince alla Cornèr Arena di Lugano', false],
    ['Il Lugano di Croci-Torti, a Basilea', false],
    // «il Locarno» o «il Chiasso» senza una frase di squadra sono la città o il festival, non il club.
    ['Il Locarno presenta il programma', false],
    ['Il Chiasso chiude il bilancio', false],
  ];
  for (const [text, ticino] of cases) assert.equal(isTicinoLocalNews(text), ticino, text);
});

// Review PR #106 (04:07Z), classe 1: il riconoscimento dello sport e' UNO, per struttura.
test('isSportEvent: punteggio, schema Squadra VERBO Squadra, sostantivo, lega o disciplina; la sede non e\' partecipazione', () => {
  // Struttura, non un verbo solo: ogni verbo di esito dell'elenco chiuso, flesso.
  for (const verb of ['batte', 'sconfigge', 'supera', 'travolge', 'piega', 'regola', 'espugna', 'elimina', 'pareggia con',
    'perde con', 'cede a', 'vince su', 'impatta con', 'rimonta', 'domina', 'schianta', 'liquida', 'sconfiggono', 'battono']) {
    assert.equal(isSportEvent(`Novara ${verb} Monza a Lugano`), true, verb);
  }
  assert.equal(isSportEvent('Il Basilea è stato sconfitto dal Novara'), true);
  // Punteggio, sostantivo, lega, disciplina.
  // Un punteggio da solo non basta: serve un altro indizio sportivo nella stessa frase.
  assert.equal(isSportEvent('Esito 3-1 al termine'), false);
  assert.equal(isSportEvent('Il Lugano vince 3-1'), true);
  assert.equal(isSportEvent('Partita a Lugano tra Como e Varese'), true);
  assert.equal(isSportEvent('Gara di Coppa Svizzera a Locarno'), true);
  assert.equal(isSportEvent('NLA: la serata alla Cornèr Arena'), true);
  assert.equal(isSportEvent('Hockey a Lugano'), true);
  assert.equal(isSportEvent('Gara tra Como e Varese a Lugano'), true);
  // Non sono sport: orari, date, prezzi, partita IVA, gara d\'appalto, rete elettrica, il governo che supera un voto.
  for (const text of ['Concerto a Lugano dalle 18-20 in piazza', 'Mercatini a Locarno, 10-12 dicembre', 'Apertura alle 10:30',
    'Partita IVA: nuove regole a Lugano', "Gara d'appalto per l'ospedale di Locarno", 'Guasto alla rete elettrica a Bellinzona',
    'Il governo supera il voto in Gran Consiglio', 'Rapina a Chiasso, arrestati due uomini', 'Il Gran Consiglio vota il credito per l\'hockey',
    'Il Canton Ticino ha aiutato a salvare la boxe olimpica', 'Ciclista investito a Lugano']) {
    assert.equal(isSportEvent(text), false, text);
  }
  assert.equal(sportEventTerm(''), null);
  assert.equal(sportEventTerm(undefined), null);
});

test('canton-ti: la sede ticinese non e\' partecipazione, il club o l\'atleta si', () => {
  for (const [text, ticino] of [
    ['Novara sconfigge Monza a Lugano', false],
    ['Il Lugano sconfigge il Ginevra 3-1', true],
    ['Derby: Ambrì travolge il Lugano', true],
    ['Partita a Lugano tra Como e Varese', false],
    ['Novara piega Monza alla Cornèr Arena', false],
    ['Il Lugano liquida il Novara', true],
  ]) {
    assert.equal(isTicinoLocalNews(text), ticino, text);
  }
});

// Review PR #106 (04:07Z), classe 2: un solo predicato di partecipazione per club, club senza articolo e atleta.
test('subjectParticipates: club, club senza articolo e atleta allo stesso modo in ogni ramo', () => {
  assert.equal(subjectParticipates({ club: true }), true);
  assert.equal(subjectParticipates({ bareClub: true }), true);
  assert.equal(subjectParticipates({ athlete: true }), true);
  assert.equal(subjectParticipates({ club: false, bareClub: false, athlete: false }), false);
  assert.equal(subjectParticipates(null), false);
  for (const [text, ticino] of [
    // Senza uno stem lessicale: il ramo conta anche l'atleta.
    ['La ticinese Lara Rossi vince a Sankt Moritz', true],
    ['Il ticinese Marco Neri sconfitto in finale', true],
    ['Tifosi di Lara Rossi a Lugano', false],
    // Con uno stem sportivo: club, club bare e atleta contano allo stesso modo.
    ['Tennis: la ticinese Lara Rossi vince a Sankt Moritz', true],
    ['Calcio: il Lugano vince a Zurigo', true],
    ['Calcio: Ambrì vince a Zurigo', true],
    ['Calcio: Zurigo vince a Basilea', false],
    ["Hockey: l'HC Lugano batte lo Zurigo", true],
  ]) {
    assert.equal(isTicinoLocalNews(text), ticino, text);
  }
});

// Review PR #106 (04:07Z), classe 3: «Ticino» e' il fiume se lo dice il CONTESTO, non una lista di forme.
test('restrictTextToTicino: il fiume si decide sul contesto della proposizione', () => {
  const kept = (text) => /ticino/i.test(restrictTextToTicino(text));
  // Fiume: articolo o preposizione articolata + sostantivo idrico, o luogo italiano del bacino senza luoghi del cantone.
  for (const text of ['Piena del Ticino a Pavia', 'Secca del Ticino, a Sesto Calende', 'Le acque del Ticino a Vigevano', 'Magra del Ticino: allarme a Turbigo',
    'Esondazione del Ticino a Novara', 'Livello del Ticino in calo', 'Il Ticino in secca', 'Ponte sul Ticino chiuso a Abbiategrasso',
    'Il Ticino a Bereguardo: nuova diga', 'Portata del Ticino ai minimi, Lombardia in allerta', 'Fiume Ticino a Cuggiono', 'Il Ticino a Oleggio']) {
    assert.equal(kept(text), false, text);
  }
  // Cantone: nessun contesto idrico, o un luogo del cantone nella stessa proposizione.
  for (const text of ['Il Ticino in piena a Bellinzona: evacuazioni', 'Il Ticino vota sul salario minimo', 'Il Ticino chiede a livello federale più fondi',
    "Il Ticino e la Lombardia firmano l'accordo sui frontalieri", 'Il Consiglio di Stato del Ticino incontra il Piemonte',
    'Fiume Ticino: livello in crescita a Locarno', 'Magadino: piena del Ticino', 'Il Ticino a Pavia per la fiera del turismo, governo in visita',
    'Piena del Ticino a Pavia, e a Gordola evacuazioni']) {
    assert.equal(kept(text), true, text);
  }
  // Il «Ticino» di un'altra proposizione non si oscura per un fiume altrove.
  assert.equal(kept('Piena del Ticino a Pavia. Il Ticino vota sul salario minimo.'), true);
});

// Review PR #106 (05:32Z), rilievo 1: il punteggio e' sport SOLO con un altro indizio sportivo nella stessa frase.
test('sportEventTerm: «3-1» di un voto non e\' sport, il punteggio con squadra, club, verbo di esito o disciplina si', () => {
  for (const text of [
    'Gran Consiglio approva 3-1 la mozione', 'Il Consiglio comunale di Lugano supera 3-1 il voto sul preventivo',
    'La commissione boccia 3-1 il progetto',
  ]) {
    assert.equal(sportEventTerm(text), null, text);
    assert.equal(isSportEvent(text), false, text);
  }
  for (const text of ['Il Lugano vince 3-1', 'Lugano-Ambrì 3-1', 'HC Lugano 3-1 Zurigo', 'Novara-Monza 3-1', 'La squadra chiude 2-0',
    'Hockey: 4-2 al Friborgo', 'Serie A, 2-1 al triplice fischio']) {
    assert.equal(isSportEvent(text), true, text);
  }
  assert.equal(sportEventTerm('Il Lugano vince 3-1'), 'punteggio');
  // Orari, intervalli e prezzi restano fuori anche con un indizio.
  assert.equal(isSportEvent('Il Lugano apre dalle 10-12'), false);
});

// Rilievo 1 (tutte le frasi): il punteggio e l\'indizio devono stare nella STESSA frase.
test('sportEventTerm: l\'indizio sportivo di un\'altra frase non rende sport il punteggio', () => {
  // L'indizio di una frase (il club e il suo verbo) non rende sport il voto della frase accanto.
  assert.equal(sportEventTerm('Il Lugano si presenta alla stampa. La commissione boccia 3-1 il progetto'), null);
  assert.equal(sportEventTerm('Gran Consiglio approva 3-1 la mozione'), null);
  assert.equal(sportEventTerm('Gran Consiglio approva 3-1 la mozione. Il governo ringrazia'), null);
});

test('newsSentences: il titolo si divide su . ! ? ;, il lead anche su « – » e « - », un punteggio «3 - 1» no', () => {
  assert.deepEqual(newsSentences('Novara batte Monza; incidente a Lugano', 'Primo. Secondo – terzo - quarto').map((x) => `${x.from}:${x.text}`), [
    'title:Novara batte Monza;', 'title:incidente a Lugano', 'lead:Primo.', 'lead:Secondo', 'lead:terzo', 'lead:quarto',
  ]);
  assert.deepEqual(newsSentences('', 'Il Lugano vince 3 - 1 a Zurigo').map((x) => x.text), ['Il Lugano vince 3 - 1 a Zurigo']);
  assert.deepEqual(newsSentences('', undefined), []);
});

// Rilievo 4: la protezione istituzionale si calcola una volta, prima di ogni mascheratura.
test('restrictTextToTicino: una menzione istituzionale del Ticino non si maschera mai, il fiume si', () => {
  const kept = (text) => /ticino/i.test(restrictTextToTicino(text));
  for (const text of [
    'Il governo del Ticino presenta un piano per la piena',
    'Il Consiglio di Stato del Ticino approva il piano contro la piena del fiume',
    'Il cantone Ticino finanzia gli argini del Ticino',
    'Il Gran Consiglio vota il credito per la diga sul Ticino a Pavia',
  ]) assert.equal(kept(text), true, text);
  for (const text of ['La piena del Ticino a Pavia', 'Secca del Ticino, a Sesto Calende', 'Livello del Ticino in calo a Vigevano']) {
    assert.equal(kept(text), false, text);
  }
  // Senza istituzione la lettura del fiume resta quella di prima, con o senza luogo del cantone.
  assert.equal(kept('Il Ticino in piena a Bellinzona: evacuazioni'), true);
});

// ── Review PR #106 (06:23Z), rilievo 1: l'invariante vive DENTRO il predicato ─────────────────────────────────

test('isTicinoLocalNews restringe da se\': «Fiume Ticino: incidente a Pavia» non e\' un evento ticinese', () => {
  for (const text of ['Fiume Ticino: incidente a Pavia', 'Incidente a Marano Ticino', 'Piena del Ticino a Pavia, argini sorvegliati']) {
    assert.equal(isTicinoLocalNews(text), false, text);
    assert.equal(countTicinoLocalNewsHits(text), 0, text);
    assert.equal(isInTicinoNewsArea(text), false, text);
  }
  for (const text of ['Fiume Ticino: incidente a Bellinzona', 'Incidente a Lugano, nessun ferito']) {
    assert.equal(isTicinoLocalNews(text), true, text);
  }
  // Ogni campo di testo, anche in un testo a piu' righe (titolo, URL, lead).
  assert.equal(isTicinoLocalNews(joinNewsParts('Fiume Ticino: incidente a Pavia', 'Il lead racconta lo schianto sul ponte')), false);
});

test('restrictTextToTicino e\' idempotente sui casi del test: ripassarlo non cambia il testo', () => {
  for (const text of [
    'Fiume Ticino: incidente a Pavia', 'Incidente a Marano Ticino', 'Il governo del Ticino presenta un piano per la piena',
    'Valico di Gaggiolo verso il Ticino: code', 'Gaggiolo, Ponte Tresa: lavori', 'La piena del Ticino a Pavia. Il Ticino vota sul salario minimo.',
    'Incidente a Lugano', 'Carbonara al Ticino: furto', 'Il Ticino e la Lombardia firmano l\'accordo sui frontalieri',
  ]) {
    const once = restrictTextToTicino(text);
    assert.equal(restrictTextToTicino(once), once, text);
  }
});

test('nessun chiamante passa testo gia\' ristretto ai predicati geografici di canton-ti', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const scripts = path.resolve(here, '../scripts');
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name.endsWith('.mjs')) files.push(path.join(dir, entry.name));
    }
  };
  walk(scripts);
  // Chi importa/usa restrictTextToTicino: il suo modulo, il gate e il profilo, e nessun altro.
  const users = files.filter((file) => /restrictTextToTicino/.test(readFileSync(file, 'utf8'))).map((file) => path.basename(file)).sort();
  assert.deepEqual(users, ['article-relevance-gate.mjs', 'canton-section-profile.mjs', 'local-news.mjs']);
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    // Un predicato che restringe da se' non riceve mai l'uscita di restrictTextToTicino, ne' un testo gia' passato da `scoped`/`restrict`.
    for (const call of src.matchAll(/\b(?:isTicinoLocalNews|countTicinoLocalNewsHits|isInTicinoNewsArea)\(([^)]*(?:\([^)]*\)[^)]*)*)\)/g)) {
      if (/function\s/.test(src.slice(Math.max(0, call.index - 10), call.index))) continue;
      assert.doesNotMatch(call[1], /restrictTextToTicino|\bscoped\(|\brestrict\(|\bread\b|\brestricted/i, `${path.basename(file)}: ${call[0]}`);
    }
  }
  // Il ramo di create-article passa il testo grezzo.
  const create = readFileSync(path.join(scripts, 'create-article.mjs'), 'utf8');
  assert.match(create, /&& isTicinoLocalNews\(text\) && checkFrontaliereDensity\(text\)\.hits === 0;/);
  assert.match(create, /\|\| isCantonLocalNewsWithoutFrontaliereAngle\(pageContent\);/);
});

// ── Rilievo 2: nessuno schema strutturale basta da solo a dire sport ─────────────────────────────────────

test('sport: «Nome verbo Nome» e il punteggio con un segnale politico nella frase non sono sport', () => {
  for (const text of [
    'Lugano batte Zurigo ai voti sul preventivo', 'Il Lugano batte lo Zurigo ai voti sul preventivo',
    'Lugano supera Zurigo sul preventivo', 'Il Municipio di Lugano supera il Gran Consiglio 3-1 nella votazione',
    'Bellinzona sconfigge Locarno nel referendum', 'Chiasso batte Mendrisio in Gran Consiglio sull\'iniziativa',
  ]) {
    assert.equal(sportEventTerm(text), null, text);
    assert.equal(hasPoliticalSignal(text), true, text);
  }
  assert.equal(hasPoliticalSignal('Il Lugano batte lo Zurigo in Super League'), false);
});

test('sport: lo schema «Nome verbo Nome» vale con un indizio indipendente nella stessa frase', () => {
  for (const text of [
    "L'HC Lugano batte il Zurigo 3-1", "L'HC Lugano batte il Zurigo", 'Il Lugano batte lo Zurigo in Super League',
    'Calcio: Zurigo batte Basilea', 'Il Lugano batte lo Zurigo', 'Novara sconfigge Monza', 'Hockey: Bienne batte Zugo',
  ]) {
    assert.notEqual(sportEventTerm(text), null, text);
  }
  // Senza alcun indizio indipendente (ne' disciplina, sostantivo, lega, club) lo schema da solo non basta.
  for (const text of ['Zurigo batte Berna', 'Lucerna supera Ginevra', 'Lugano batte Zurigo per attrattivita\'']) {
    assert.equal(sportEventTerm(text), null, text);
  }
});

test('sport: un segnale politico blocca lo schema, non l\'indizio indipendente', () => {
  // «partita» e' un indizio indipendente: la frase resta sport anche con un termine amministrativo.
  assert.notEqual(sportEventTerm('Partita dell\'HC Lugano rinviata, il Municipio apre la pista'), null);
  assert.equal(sportEventTerm('Il Municipio di Lugano approva il preventivo'), null);
});

test('sport: un verbo di esito accanto al punteggio conta solo con un club, due nomi che non lo sono no', () => {
  assert.equal(sportEventTerm("La Giunta batte l'Opposizione 3-1"), null);
  assert.equal(sportEventTerm('Novara vince 3-1'), 'punteggio');
  assert.equal(sportEventTerm('Il Lugano vince 3-1'), 'punteggio');
});


test('giro 11 / classe sport: la prova di una frase sportiva e la partecipazione, nella STESSA clausola', () => {
  // Il verbo di gara e il club devono stare nella stessa clausola e il club ne e soggetto o complemento.
  for (const text of [
    'HC Lugano protesta: Novara batte Monza', 'HC Lugano protesta, Novara batte Monza', 'Dopo il Lugano, Novara batte Monza',
    'Il Lugano protesta, Novara batte Monza',
  ]) {
    assert.equal(ticinoSportParticipation(text), false, text);
  }
  for (const text of [
    'Il Lugano batte il Novara', 'Il Lugano ha battuto il Novara', 'Sconfitto dal Lugano il Novara', 'HC Lugano e Novara battono Monza',
    'Il pubblico protesta: Novara batte il Lugano', 'Hockey: il Lugano non batte piu il Davos', 'Il Lugano batte a sorpresa il Davos',
  ]) {
    assert.equal(ticinoSportParticipation(text), true, text);
  }
});

test('giro 11 / classe sport: un evento locale di un altro genere nella stessa frase non e la prova', () => {
  // Il gate legge questa funzione per una partita raccontata: l'incidente e del Ticino, la partita no.
  const text = 'Novara batte Monza a Lugano dopo un incidente a Lugano';
  assert.equal(isTicinoLocalNews(text), true);
  assert.equal(tellsMatch(text), true);
  assert.equal(ticinoSportParticipation(text), false);
  const scoredIncident = 'Incidente a Lugano durante Novara-Monza 3-1';
  assert.equal(isTicinoLocalNews(scoredIncident), true);
  assert.equal(sportEventTerm(scoredIncident), 'punteggio');
  assert.equal(tellsMatch(scoredIncident), true);
  assert.equal(ticinoSportParticipation(scoredIncident), false);
  assert.equal(ticinoSentenceLocalProof(scoredIncident), false);
  // Una parola di sport che nomina solo l'occasione resta cronaca: l'incidente e la notizia.
  assert.equal(tellsMatch('Incidente a Lugano dopo la partita Novara-Monza'), false);
  assert.equal(tellsMatch('Il Municipio di Lugano batte il Municipio di Chiasso ai voti sul preventivo'), false);
});

test('giro 11 / classe fiume: un demonimo non e un\'istituzione e non spegne la maschera del fiume', () => {
  for (const text of ['Piena del Ticino a Pavia, allerta per i ticinesi', 'Piena del Ticino a Pavia: il ticinese osserva il fiume']) {
    assert.doesNotMatch(restrictTextToTicino(text), /Ticino/, text);
  }
  // L'istituzione lo protegge ancora, anche con un demonimo accanto.
  for (const text of ['Il governo del Ticino presenta un piano per la piena, ticinesi in allerta', 'Il Consiglio di Stato del Ticino a Pavia']) {
    assert.match(restrictTextToTicino(text), /Ticino/, text);
  }
});

test('giro 11 / classe toponimo: «Ticino» in un toponimo italiano vale in ogni scrittura del token', () => {
  const masked = (text) => restrictTextToTicino(text).replace(/\s+/g, ' ').trim();
  const expected = masked('Incidente a Cassinetta sul Ticino, due feriti');
  assert.doesNotMatch(expected, /ticino/i);
  assert.equal(masked('Incidente a Cassinetta sul TICINO, due feriti'), expected);
  assert.equal(masked('Incidente a Cassinetta sul ticino, due feriti'), expected);
  assert.equal(masked('Incidente a Marano TICINO'), masked('Incidente a Marano Ticino'));
  // Il cantone non cambia, comunque sia scritto.
  for (const text of ['Incidente in Ticino', 'Incidente nel Ticino: strada chiusa a Locarno', 'Cantone Ticino: incidente a Biasca', 'Governo Ticino: incidente a Biasca']) {
    assert.equal(restrictTextToTicino(text), text);
  }
});

test('giro 11b / classe sport per clausola: l\'incidente della stessa clausola non e prova, quello di un\'altra si', () => {
  // Stessa clausola della partita estranea: nessuna prova.
  for (const text of ['Novara batte Monza a Lugano dopo un incidente a Lugano', 'Incidente a Como, mentre Novara batte Monza a Lugano']) {
    assert.equal(ticinoSentenceLocalProof(text), false, text);
  }
  // Un'altra clausola e cronaca ticinese autonoma: la partita estranea e contesto.
  for (const text of ['Incidente a Lugano, mentre Novara batte Monza', 'Incidente a Lugano: Novara batte Monza', 'Novara batte Monza, incidente a Lugano']) {
    assert.equal(ticinoSentenceLocalProof(text), true, text);
  }
  // La partecipazione basta anche con l'altra clausola estranea; senza partita vale la lettura locale di sempre.
  assert.equal(ticinoSentenceLocalProof('Il Lugano batte il Novara, incidente a Como'), true);
  assert.equal(ticinoSentenceLocalProof('Incidente a Lugano dopo la partita Novara-Monza'), true);
  assert.equal(ticinoSentenceLocalProof('Incidente a Como dopo la partita Novara-Monza'), false);
});

test('giro 11b / classe sigla: «(TI)» vale in ogni capitalizzazione, anche dopo il title case delle maiuscole', () => {
  const read = (text) => restrictTextToTicino(text);
  const shouted = read('INCIDENTE A PONTE TRESA (TI)');
  assert.equal(shouted, 'INCIDENTE A PONTE TRESA (TI)', 'il nome qualificato non e mascherato');
  assert.equal(read('Incidente a Ponte Tresa (TI)'), 'Incidente a Ponte Tresa (TI)');
  assert.equal(read('incidente a ponte tresa (ti)'), 'incidente a ponte tresa (ti)');
  assert.equal(read('Incidente a Ponte Tresa (Ti)'), 'Incidente a Ponte Tresa (Ti)');
  // Senza la sigla il nome resta una voce di confine non qualificata, in ogni scrittura.
  for (const text of ['INCIDENTE A PONTE TRESA, DUE FERITI', 'Incidente a Ponte Tresa, due feriti']) assert.doesNotMatch(read(text), /ponte tresa/i, text);
  assert.equal(isTicinoLocalNews('INCIDENTE A PONTE TRESA (TI), DUE FERITI'), true);
  assert.equal(isTicinoLocalNews('Incidente a Ponte Tresa (TI), due feriti'), true);
});

// ── FR106: review PR #106 (head b200c15), Important: il «governo» generico non protegge un «Ticino» fiume ──────

test('FR106: governo / Consiglio di Stato generici lontani dal «Ticino» non lo proteggono dalla lettura fiume', () => {
  const kept = (text) => /ticino/i.test(restrictTextToTicino(text));
  // Negativi: l'istituzione e' generica (italiana, lombarda, comunale) e la piena e' a Pavia.
  for (const text of [
    'Piena del Ticino a Pavia: il governo italiano stanzia fondi',
    'Il governo lombardo promette aiuti dopo la piena del Ticino a Pavia',
    'Il Consiglio di Stato respinge il ricorso su una diga sul Ticino a Pavia',
    'Il governo stanzia fondi. Piena del Ticino a Pavia, argini sorvegliati',
    'IL GOVERNO ITALIANO STANZIA FONDI PER LA PIENA DEL TICINO A PAVIA',
  ]) {
    assert.equal(kept(text), false, text);
    assert.equal(isTicinoLocalNews(text), false, text);
    assert.equal(countTicinoLocalNewsHits(text), 0, text);
  }
  // Positivi: l'istituzione e' attaccata a QUESTO «Ticino».
  for (const text of [
    'Il governo del Ticino presenta un piano per la piena',
    'Il Governo Ticino finanzia gli argini del fiume',
    'Il Consiglio di Stato del Ticino approva il piano contro la piena del fiume',
    'Il governo del cantone Ticino finanzia la diga',
    'Il Gran Consiglio vota il credito per la diga sul Ticino a Pavia',
    'Il cantone finanzia gli argini del Ticino a Pavia',
    'Il Ticino a Pavia per la fiera del turismo, governo in visita',
  ]) assert.equal(kept(text), true, text);
  // Un luogo del cantone nella stessa proposizione resta l'ancora, come prima.
  assert.equal(kept('Il governo italiano segue la piena del Ticino a Bellinzona'), true);
});
