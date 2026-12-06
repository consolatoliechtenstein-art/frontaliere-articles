/**
 * Il nesso editoriale e' deciso da titolo e id, perche' il corpo generato si piega
 * all'angolo che il prompt pretende. Gli esempi dell'audit GEO del 2026-10-31 sono
 * i casi reali: se uno passa, il gate non serve a niente.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertArticleRelevance,
  classifyArticleRelevance,
  isOffTopicHeadline,
  SPORT_FAMILY_TERMS,
} from '../scripts/lib/article-relevance-gate.mjs';
import { isInCantonArea } from '../scripts/lib/canton-classifier.mjs';
import { isInTicinoNewsArea } from '../scripts/lib/local-news.mjs';
import { AUDITED_ARTICLE_SECTIONS } from '../../scripts/audit-article-relevance.mjs';

const FILLER_FRONTALIERI = 'I frontalieri del Ticino e la Svizzera seguono il tema. '.repeat(10);

for (const [id, title, family] of [
  ['como-napoli-pareggio-2026', 'Como-Napoli 0-0: Nico Paz brilla, ma Douvikas e Diao non concretizzano', 'sport'],
  ['openjobmetis-trieste-vittoria-kastritis', 'Varese batte Trieste: analisi e dichiarazioni', 'sport'],
  ['sport-a-varese', 'Sport a Varese: risultati e classifiche', 'sport'],
  ['blackout-internet-iran-70-giorni', 'Blackout internet in Iran: 70 giorni di disconnessione', 'esteri'],
  ['burraco-solidale-buguggiate', 'Burraco benefico a Buguggiate: 140 partecipanti per ABAD ETS', 'giochi'],
  ['sospensione-lavori-muro-anti-migranti-big-bend-texas', 'Texas, sospesi i lavori per il muro anti-migranti a Big Bend', 'esteri'],
]) {
  test(`fuori tema anche con il corpo imbottito di parole giuste: ${id}`, () => {
    const verdict = classifyArticleRelevance({ section: 'frontaliere', id, title, body: FILLER_FRONTALIERI });
    assert.equal(verdict.relevant, false);
    assert.equal(verdict.rule, 'fuori-tema');
    assert.equal(verdict.family, family);
  });
}

for (const [id, title, section] of [
  ['lavoro-mortale-giornalisti-messico', 'Il lavoro mortale dei giornalisti in Messico', 'frontaliere'],
  ['disinformazione-russa-francia', 'Disinformazione russa colpisce in Francia', 'svizzera'],
]) {
  test(`il deny-list esteri precede il nexus generico o la sezione: ${id}`, () => {
    const verdict = classifyArticleRelevance({ section, id, title });
    assert.equal(verdict.relevant, false);
    assert.equal(verdict.rule, 'fuori-tema');
    assert.equal(verdict.family, 'esteri');
  });
}

for (const [id, title] of [
  ['nathan-borradori-ambri-2030', 'Nathan Borradori, rinnovo con l\'Ambrì Piotta fino al 2030'],
  ['fc-lugano-pareggio', 'Il Lugano pareggia a Basilea'],
  ['cassis-aragchi-colloquio-iran', 'Cassis sente Araghchi: colloquio sull\'Iran'],
  ['maratona-bilaterali-iii-consiglio', 'Maratona sui Bilaterali III in Consiglio'],
  ['ferrovia-retica-taiwan', 'La Ferrovia retica a Taiwan'],
  ['varese-lavoratori-nero-2026', 'Varese, oltre 50 lavoratori in nero scoperti'],
  ['frontalieri-trump-dazi', 'Dazi di Trump: cosa cambia per i frontalieri'],
]) {
  test(`il nesso dichiarato salva anche una parola da famiglia fuori tema: ${id}`, () => {
    assert.deepEqual(classifyArticleRelevance({ section: 'frontaliere', id, title }), { relevant: true });
  });
}

test('cronaca e cultura delle province di confine restano: la decisione del 2026-09-25 regge', () => {
  for (const [id, title] of [
    ['arresto-rapina-mediaworld-varese', 'Varese, ruba al MediaWorld e spintona la guardia: arrestato'],
    ['saronno-supermercato-evacuati', 'Fumo e odore di bruciato a Saronno'],
    ['film-the-sea-varese-gaza-2026', 'A Varese il film The Sea su Gaza'],
  ]) {
    assert.deepEqual(classifyArticleRelevance({ section: 'frontaliere', id, title }), { relevant: true }, id);
  }
});

test('senza ancore: nessun nesso nel titolo e nessuna parola forte nel corpo', () => {
  const article = {
    section: 'frontaliere',
    id: 'real-madrid-caos-rissa-tchouameni-valverde',
    title: 'Real Madrid, caos e rissa fra Tchouameni e Valverde',
    excerpt: 'Spogliatoio in tensione',
    body: 'Lo spogliatoio del club spagnolo e\' in tensione.',
  };
  assert.equal(classifyArticleRelevance(article).rule, 'senza-ancore');
  assert.equal(classifyArticleRelevance({ ...article, body: 'La Svizzera osserva.' }).relevant, true);
});

test('senza ancore vale solo per la sezione frontaliere: svizzera e cantoni lo sono per costruzione', () => {
  const article = { id: 'rbh-herisau-piu-risorse', title: 'RBH, a Herisau piu\' risorse' };
  assert.equal(classifyArticleRelevance({ ...article, section: 'canton-appenzello' }).relevant, true);
  assert.equal(classifyArticleRelevance({ ...article, section: 'svizzera' }).relevant, true);
});

test('un nesso generico cantonale usa l\'ancora locale della sezione', () => {
  assert.deepEqual(
    classifyArticleRelevance({
      section: 'canton-ar',
      id: 'lavoro-herisau',
      title: 'Lavoro a Herisau',
      excerpt: 'Herisau aggiorna il mercato del lavoro locale.',
      body: 'Le misure riguardano Herisau.',
      isInCantonArea,
    }),
    { relevant: true },
  );
  assert.deepEqual(
    classifyArticleRelevance({
      section: 'canton-ar',
      id: 'lavoro-italia',
      title: 'Lavoro in Italia',
      excerpt: 'Misure per il lavoro italiano.',
      body: 'Il provvedimento riguarda l\'Italia.',
      isInCantonArea,
    }),
    { relevant: false, rule: 'senza-ancore' },
  );
});

test('una famiglia fuori tema vale in ogni sezione: il Texas stava nella sezione svizzera', () => {
  const verdict = classifyArticleRelevance({
    section: 'svizzera',
    id: 'sospensione-lavori-muro-anti-migranti-big-bend-texas',
    title: 'Texas, sospesi i lavori per il muro anti-migranti a Big Bend',
  });
  assert.equal(verdict.rule, 'fuori-tema');
});

test('un nexus generico non sostituisce un anchor svizzero o di confine', () => {
  assert.deepEqual(
    classifyArticleRelevance({ section: 'svizzera', id: 'lavoro-in-italia', title: 'Lavoro e fisco in Italia' }),
    { relevant: false, rule: 'senza-ancore' },
  );
  assert.deepEqual(
    classifyArticleRelevance({ section: 'svizzera', id: 'lavoro-in-ticino', title: 'Lavoro e fisco in Ticino' }),
    { relevant: true },
  );
});

test('il rifiuto in generazione e\' un rifiuto del topic-gate: il ranker prosegue', () => {
  assert.throws(
    () => assertArticleRelevance({
      id: 'como-roma-serie-a-orario',
      content: { it: { title: 'Como-Roma di Serie A: l\'orario', excerpt: '', body1: FILLER_FRONTALIERI } },
    }, 'frontaliere'),
    (error) => error.topicGateAbort === true && /topic-gate abort/.test(error.message) && /fuori-tema/.test(error.message),
  );
  assert.doesNotThrow(() => assertArticleRelevance({
    id: 'frontalieri-ticino-2026',
    content: { it: { title: 'Frontalieri in Ticino nel 2026', excerpt: '', body1: 'Testo.' } },
  }, 'frontaliere'));
});

test('filtro prima della spesa: decide solo sulla headline, senza guardare la sezione', () => {
  assert.equal(isOffTopicHeadline('Serie A, il Como pareggia a Napoli'), true);
  assert.equal(isOffTopicHeadline('Sport a Varese'), true);
  assert.equal(isOffTopicHeadline('Sport a Lugano'), false);
  assert.equal(isOffTopicHeadline('Partita IVA per frontalieri: cosa cambia'), false);
  assert.equal(isOffTopicHeadline('Consiglio federale: nuove regole sul lavoro'), false);
  assert.equal(isOffTopicHeadline('Lavoro'), false);
  assert.equal(isOffTopicHeadline('Tasse'), false);
});

test('l audit del ledger usa solo le sezioni supportate: i cantoni restano indexable', () => {
  assert.deepEqual(
    AUDITED_ARTICLE_SECTIONS.map(({ section }) => section),
    ['frontaliere', 'svizzera'],
  );
  assert.equal(AUDITED_ARTICLE_SECTIONS.some(({ kind }) => kind === 'canton'), false);
});

// Owner decision of 2026-12-05: canton-ti ammette lo sport locale del Ticino.
test('canton-ti: lo sport di un club del Ticino senza ancora forte non e\' fuori tema', () => {
  const title = 'Basket, la SAV Vacallo vince il derby con la Sam Massagno';
  const verdictFor = (section) => classifyArticleRelevance({ section, id: 'derby-vacallo-massagno', title, isInCantonArea });
  assert.equal(verdictFor('canton-ti').relevant, true);
  // Le altre sezioni, cantoni compresi, giudicano come prima.
  for (const section of ['frontaliere', 'svizzera', 'canton-zh', 'canton-gr']) {
    const verdict = verdictFor(section);
    assert.equal(verdict.relevant, false, section);
    assert.equal(verdict.rule, 'fuori-tema', section);
    assert.equal(verdict.family, 'sport', section);
  }
  // Il filtro prima della spesa lo sa solo se gli si dice la sezione.
  assert.equal(isOffTopicHeadline(title), true);
  assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), false);
  assert.equal(isOffTopicHeadline(title, { section: 'canton-zh', isInCantonArea }), true);
});

test('canton-ti: lo sport fuori dal Ticino e delle province italiane resta fuori tema', () => {
  for (const title of [
    'Serie A, il Como pareggia a Napoli',
    'Calcio, il Verbania batte il Domodossola nel derby',
    'Basket, Varese batte Trieste: analisi e dichiarazioni',
  ]) {
    const verdict = classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title, isInCantonArea });
    assert.equal(verdict.relevant, false, title);
    assert.equal(verdict.rule, 'fuori-tema', title);
    assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), true, title);
  }
});

test('canton-ti: giochi ed esteri restano fuori tema anche con la cronaca locale ammessa', () => {
  const burraco = classifyArticleRelevance({ section: 'canton-ti', id: 'burraco', title: 'Burraco benefico a Mendrisio', isInCantonArea });
  // «Mendrisio» e' un'ancora forte: il deny-list non si applica, come per tutte le sezioni.
  assert.equal(burraco.relevant, true);
  const iran = classifyArticleRelevance({ section: 'canton-ti', id: 'blackout-iran', title: 'Blackout internet in Iran: 70 giorni di disconnessione', isInCantonArea });
  assert.equal(iran.relevant, false);
  assert.equal(iran.family, 'esteri');
});

// Revisione della PR #106 del corpus: il gate finale usa lo stesso criterio
// dell'ammissione (isTicinoLocalNews), non «un luogo del Ticino nel titolo».
test('canton-ti: «Novara batte Monza a Tenero» e\' sport estraneo giocato in Ticino, fuori tema', () => {
  const title = 'Tennis: Novara batte Monza a Tenero';
  const verdict = classifyArticleRelevance({ section: 'canton-ti', id: 'tennis-novara-monza', title, isInCantonArea });
  assert.equal(verdict.relevant, false);
  assert.equal(verdict.rule, 'fuori-tema');
  assert.equal(verdict.family, 'sport');
  assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), true);
  assert.equal(isInTicinoNewsArea(title), true, 'presupposto: la sede e\' del Ticino, ed e\' proprio il punto');
  assert.throws(
    () => assertArticleRelevance({ id: 'tennis-novara-monza', content: { it: { title, excerpt: '', body1: 'Testo.' } } }, 'canton-ti', { isInCantonArea }),
    (error) => error.topicGateAbort === true && /fuori-tema/.test(error.message),
  );
});

test('canton-ti: squadra o atleta del Ticino passano, per gli altri cantoni nulla cambia', () => {
  for (const title of [
    "Hockey: l'Ambrì batte il Lugano alla Valascia",
    'Tennis: il ticinese Rossi vince a Tenero',
    'Basket, la SAV Vacallo vince il derby con la Sam Massagno',
  ]) {
    assert.equal(classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title, isInCantonArea }).relevant, true, title);
    assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), false, title);
  }
  // Il giudizio degli altri cantoni sullo stesso titolo e' quello di prima, con o senza il matcher.
  for (const section of ['canton-zh', 'canton-gr', 'svizzera']) {
    for (const [title, relevant] of [
      ['Tennis: Novara batte Monza a Tenero', false],
      ['Basket, la SAV Vacallo vince il derby con la Sam Massagno', false],
      ["Hockey: l'Ambrì batte il Lugano alla Valascia", true],
    ]) {
      assert.equal(classifyArticleRelevance({ section, id: 'sport', title, isInCantonArea }).relevant, relevant, `${section}: ${title}`);
    }
  }
});

// Prova positiva (review 01:44Z): per canton-ti il vincolo sport si applica PRIMA
// dell'eccezione per ancora forte. Lugano e' un'ancora forte, ma non fa del soggetto
// della gara una squadra ticinese.
test('canton-ti: l\'ancora forte non salta il vincolo sport (Novara batte Monza a Lugano)', () => {
  for (const title of ['Novara batte Monza a Lugano', 'Calcio: il Como batte il Varese a Chiasso', 'Tennis, la finale a Lugano con tanti ticinesi tra il pubblico']) {
    const verdict = classifyArticleRelevance({ section: 'canton-ti', id: 'sport-estraneo', title, isInCantonArea });
    assert.equal(verdict.relevant, false, title);
    assert.equal(verdict.rule, 'fuori-tema', title);
    assert.equal(verdict.family, 'sport', title);
    assert.equal(isOffTopicHeadline(title, { section: 'canton-ti', isInCantonArea }), true, title);
  }
  for (const title of ["L'HC Lugano batte lo Zurigo", "Calcio: l'AC Bellinzona batte il Chiasso", 'Tennis: la ticinese Lara Rossi vince a Sankt Moritz']) {
    assert.equal(classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title, isInCantonArea }).relevant, true, title);
  }
  // Le altre sezioni: l'ancora forte salta il rifiuto come prima.
  assert.equal(classifyArticleRelevance({ section: 'svizzera', id: 'sport', title: 'Novara batte Monza a Lugano', isInCantonArea }).relevant, true);
  assert.equal(classifyArticleRelevance({ section: 'canton-zh', id: 'sport', title: 'Novara batte Monza a Lugano', isInCantonArea }).relevant, true);
});

// Revisione PR #106 (02:45Z): il gate finale riceve titolo + excerpt (il lead) dell'articolo
// generato e legge il soggetto ticinese sullo stesso testo dell'ammissione.
test('canton-ti: gate finale su titolo + excerpt: il club nel lead basta, il solo luogo no', () => {
  const article = (title, excerpt) => ({ id: 'sport', content: { it: { title, excerpt, body1: 'Testo.' } } });
  const run = (title, excerpt) => () => assertArticleRelevance(article(title, excerpt), 'canton-ti', { isInCantonArea });
  assert.doesNotThrow(run('Hockey: derby deciso ai rigori', "L'HC Lugano batte lo Zurigo"));
  assert.throws(run('Hockey: derby deciso ai rigori', 'Una serata di festa per il pubblico'), /fuori-tema/);
  assert.throws(run('Hockey: derby deciso ai rigori', 'Novara batte Monza a Lugano'), /fuori-tema/);
  assert.throws(run('Tennis: finale a Tenero', 'Novara batte Monza a Lugano'), /fuori-tema/);
  // Altre sezioni: il lead non salva lo sport.
  assert.throws(() => assertArticleRelevance(article('Hockey: derby deciso ai rigori', "L'HC Lugano batte lo Zurigo"), 'canton-zh', { isInCantonArea }), /fuori-tema/);
});

// Revisione PR #106 (03:24Z): il gate finale di canton-ti legge il testo ristretto, non quello grezzo.
test('canton-ti: gate finale, «Ticino» di un toponimo italiano o del fiume non da\' il nesso', () => {
  const verdict = (title, excerpt = '') => classifyArticleRelevance({ section: 'canton-ti', id: 'lavoro', title, excerpt, isInCantonArea });
  assert.equal(verdict('Cantiere e lavoro a Marano Ticino').relevant, false);
  assert.equal(verdict('Cantiere e lavoro a Marano Ticino').rule, 'senza-ancore');
  assert.equal(verdict('Piena del fiume Ticino a Pavia: chiuse le strade e il lavoro nei campi').relevant, false);
  // Il Ticino vero, o un'ancora ticinese, dal titolo o dal lead, resta.
  assert.equal(verdict('Lavoro nel Ticino: nuovo cantiere').relevant, true);
  assert.equal(verdict('Cantiere e lavoro', 'Bellinzona, piena del Ticino').relevant, true);
  // Le altre sezioni leggono il testo grezzo.
  assert.equal(classifyArticleRelevance({ section: 'canton-zh', id: 'lavoro', title: 'Cantiere e lavoro a Marano Ticino', isInCantonArea }).relevant, true);
});

// Revisione PR #106 (04:07Z): per canton-ti lo sport lo riconosce una sola funzione
// (`sportEventTerm`), per struttura: l'ancora forte «Lugano» non salva una gara senza club ticinese.
test('canton-ti: gara riconosciuta per struttura, la sede ticinese non e\' partecipazione', () => {
  const verdict = (title, excerpt = '') => classifyArticleRelevance({ section: 'canton-ti', id: 'sport', title, excerpt, isInCantonArea });
  for (const title of ['Novara sconfigge Monza a Lugano', 'Partita a Lugano tra Como e Varese', 'Novara liquida Monza alla Cornèr Arena']) {
    const result = verdict(title);
    assert.equal(result.relevant, false, title);
    assert.equal(result.rule, 'fuori-tema', title);
    assert.equal(result.family, 'sport', title);
  }
  for (const title of ['Il Lugano sconfigge il Ginevra 3-1', 'Derby: Ambrì travolge il Lugano']) assert.equal(verdict(title).relevant, true, title);
  // Il lead con il club ticinese salva il titolo, come in ammissione.
  assert.equal(verdict('Gara decisa ai rigori', "L'HC Lugano batte lo Zurigo").relevant, true);
  assert.equal(verdict('Gara decisa ai rigori', 'Novara sconfigge Monza a Lugano').relevant, false);
  // Cronaca ticinese che nomina una partita non e' sport.
  assert.equal(verdict('Incidente a Lugano dopo il derby Novara-Monza').relevant, true);
  // Le altre sezioni non leggono la nuova struttura: «Novara sconfigge Monza a Lugano» passa come prima.
  assert.equal(classifyArticleRelevance({ section: 'canton-zh', id: 'sport', title: 'Novara sconfigge Monza a Lugano', isInCantonArea }).relevant, true);
});

// Review PR #106 (05:32Z), rilievo 2: lo sport e la prova ticinese stanno nella STESSA frase.
test('canton-ti: la prova di partecipazione sta nella stessa frase dell\'indizio sportivo', () => {
  const verdict = (title, excerpt = '') => classifyArticleRelevance({ section: 'canton-ti', id: 'notizia', title, excerpt, isInCantonArea });
  // Titolo sport estraneo + lead su altro in Ticino: fuori tema, l'ancora di un'altra frase non salva.
  const foreign = verdict('Novara batte Monza', 'Incidente a Lugano');
  assert.equal(foreign.relevant, false);
  assert.equal(foreign.rule, 'fuori-tema');
  assert.equal(foreign.family, 'sport');
  assert.equal(verdict('Novara batte Monza; incidente a Lugano').relevant, false);
  assert.equal(verdict('Novara batte Monza', 'Rapina a Chiasso. Due arresti').relevant, false);
  // Titolo con il club ticinese, lead qualunque: resta.
  assert.equal(verdict('Il Lugano batte il Ginevra', 'Incidente a Zurigo').relevant, true);
  assert.equal(verdict('Il Lugano batte il Ginevra', 'Il Novara batte il Monza').relevant, true);
  // Il lead con la prova nella propria frase sportiva salva il titolo senza squadre.
  assert.equal(verdict('Gara decisa ai rigori', "L'HC Lugano batte lo Zurigo").relevant, true);
  // Il lead si divide anche su « – » e « - ».
  assert.equal(verdict('Novara batte Monza', 'Calcio – incidente a Lugano').relevant, false);
  // Cronaca ticinese nel titolo, partita altrui solo come contesto nel lead: resta.
  assert.equal(verdict('Incidente a Lugano', 'Dopo il derby Novara-Monza').relevant, true);
});

// Rilievo 3: il riconoscimento dello sport e' l'UNIONE dell'elenco di sempre e del matcher strutturale.
test('canton-ti: «Pareggi nel weekend a Lugano» e\' sport e senza club ticinese e\' fuori tema', () => {
  const verdict = (title, excerpt = '') => classifyArticleRelevance({ section: 'canton-ti', id: 'notizia', title, excerpt, isInCantonArea });
  const result = verdict('Pareggi nel weekend a Lugano');
  assert.equal(result.relevant, false);
  assert.equal(result.rule, 'fuori-tema');
  assert.equal(result.family, 'sport');
  assert.equal(verdict('Pareggi nel weekend per il Lugano', 'Il Lugano pareggia a Zurigo').relevant, true);
});

test('canton-ti: nessun termine di SPORT_FAMILY_RE del filtro precedente va perso', () => {
  assert.ok(SPORT_FAMILY_TERMS.length > 30);
  for (const term of SPORT_FAMILY_TERMS) {
    const title = `Notizia ${term.trim()} oggi a Novara e Monza`;
    const result = classifyArticleRelevance({ section: 'canton-ti', id: 'notizia', title, isInCantonArea });
    assert.equal(result.relevant, false, `${term}: ${title}`);
    assert.equal(result.family, 'sport', term);
  }
  const word = classifyArticleRelevance({ section: 'canton-ti', id: 'notizia', title: 'Lo sport a Novara', isInCantonArea });
  assert.equal(word.family, 'sport');
});

// Rilievo 1 sul gate: il voto «3-1» e' politica locale, il punteggio con un club e' sport.
test('canton-ti: «Gran Consiglio approva 3-1 la mozione» non e\' sport, «Il Lugano vince 3-1» si', () => {
  const verdict = (title) => classifyArticleRelevance({ section: 'canton-ti', id: 'notizia', title, isInCantonArea });
  assert.equal(verdict('Gran Consiglio approva 3-1 la mozione').relevant, true);
  const sport = verdict('Il Novara vince 3-1');
  assert.equal(sport.relevant, false);
  assert.equal(sport.family, 'sport');
  assert.equal(verdict('Il Lugano vince 3-1').relevant, true);
});

// Review PR #106 (06:23Z), rilievo 2: nessuno schema strutturale basta da solo, un segnale politico lo blocca.
test('canton-ti: «Lugano batte Zurigo ai voti sul preventivo» e\' cronaca del Ticino, non sport estraneo', () => {
  const verdict = (title, excerpt = '') => classifyArticleRelevance({ section: 'canton-ti', id: 'x', title, excerpt, isInCantonArea });
  for (const title of ['Lugano batte Zurigo ai voti sul preventivo', 'Il Lugano batte lo Zurigo ai voti sul preventivo', 'Lugano supera Zurigo sul preventivo']) {
    assert.equal(verdict(title).relevant, true, title);
  }
  // Lo schema con un indizio sportivo indipendente resta sport, e del Ticino se vi partecipa un club ticinese.
  assert.equal(verdict("L'HC Lugano batte il Zurigo 3-1").relevant, true);
  assert.equal(verdict('Il Lugano batte lo Zurigo in Super League').relevant, true);
  assert.equal(verdict('Novara sconfigge Monza a Lugano').relevant, false);
  // Il segnale politico blocca anche i termini-schema della famiglia sport (nessun termine perso senza segnale).
  assert.equal(verdict('Pareggi nel weekend a Lugano').relevant, false);
  assert.equal(verdict('Novara batte Monza', 'Voto sul preventivo a Lugano').relevant, false);
});

test('canton-ti: l\'ancora geografica del cantone legge il testo grezzo e lo restringe da se\'', () => {
  const verdict = (title, body) => classifyArticleRelevance({ section: 'canton-ti', id: 'x', title, excerpt: '', body, isInCantonArea });
  // Titolo con un nesso generico: serve un'ancora nel corpo. «Marano Ticino» e il fiume non sono del cantone.
  assert.equal(verdict('Lavoro e salari in aumento', 'Assunzioni a Marano Ticino e lungo il fiume Ticino a Pavia').relevant, false);
  assert.equal(verdict('Lavoro e salari in aumento', 'Assunzioni a Bellinzona e nel Mendrisiotto').relevant, true);
});

// Revisione PR #106 (10:15Z, giro 3): il titolo qualifica la notizia, il lead puo' rafforzarlo e mai riqualificarlo.
test('canton-ti: il lead con una partita ticinese non riqualifica un titolo che da solo e fuori tema', () => {
  const read = (title, lead) => ({
    filter: isOffTopicHeadline(title, { section: 'canton-ti', lead, isInCantonArea }),
    final: classifyArticleRelevance({ section: 'canton-ti', title, excerpt: lead, isInCantonArea }),
  });
  // Titolo escluso (esteri) senza un nesso proprio: il lead non lo salva, ne' al filtro ne' al gate finale.
  for (const title of ['Attacco in Ucraina', 'Nuovo attacco in Ucraina']) {
    for (const lead of ['HC Lugano batte Zurigo', 'Il Lugano pareggia a Basilea', "L'Ambri batte il Davos"]) {
      const got = read(title, lead);
      assert.equal(got.filter, true, `${title} + ${lead}`);
      assert.deepEqual([got.final.relevant, got.final.rule, got.final.family], [false, 'fuori-tema', 'esteri'], `${title} + ${lead}`);
    }
  }
  // Il titolo con la partita del Lugano passa con qualunque lead, anche estero.
  for (const lead of ['', 'Attacco in Ucraina', 'Novara batte Monza']) {
    assert.equal(read('HC Lugano batte Zurigo', lead).filter, false, `lead: ${lead}`);
    assert.equal(read('HC Lugano batte Zurigo', lead).final.relevant, true, `lead: ${lead}`);
  }
  // Un nesso proprio del titolo (cronaca ticinese) resta valido con una famiglia esclusa nel titolo.
  assert.equal(read('Guerra in Ucraina, incidente a Lugano', '').final.relevant, true);
  // Un titolo di sport senza prova puo essere provato dal lead (rafforza), ma non da una partita estranea.
  assert.equal(read('Derby a Lugano', 'HC Lugano batte Zurigo').final.relevant, true);
  assert.equal(read('Derby a Lugano', 'Novara batte Monza').final.relevant, false);
  // Le altre sezioni non cambiano.
  assert.equal(isOffTopicHeadline('Attacco in Ucraina', { section: 'canton-zh', lead: 'HC Lugano batte Zurigo', isInCantonArea }), true);
});

// Revisione PR #106 (10:43Z, giro 4): la regola unificata fra titolo e lead per lo sport.
test('canton-ti: un titolo che descrive una partita decide da solo, uno ambiguo e completato dal lead se questo e ticinese', () => {
  const read = (title, lead) => ({
    filter: isOffTopicHeadline(title, { section: 'canton-ti', lead, isInCantonArea }),
    final: classifyArticleRelevance({ section: 'canton-ti', title, excerpt: lead, isInCantonArea }).relevant,
  });
  // Il titolo nomina le squadre (estranee): la partita del lead e un'altra partita e non prova nulla.
  for (const [title, lead] of [
    ['Novara batte Monza', 'HC Lugano batte Zurigo'], ['Novara contro Monza', 'HC Lugano batte Zurigo'],
    ['Novara-Monza 3-1', 'Il Lugano pareggia a Basilea'], ['Novara batte Monza', "L'Ambri batte il Davos"],
  ]) {
    assert.deepEqual([read(title, lead).filter, read(title, lead).final], [true, false], `${title} + ${lead}`);
  }
  // Il titolo con la partita ticinese passa con qualunque lead.
  for (const lead of ['', 'Novara batte Monza', 'Attacco in Ucraina']) {
    assert.deepEqual([read('HC Lugano batte Zurigo', lead).filter, read('HC Lugano batte Zurigo', lead).final], [false, true], lead);
  }
  // Il titolo ambiguo (nessuna squadra) lo decide il lead: ticinese si, straniero no.
  for (const title of ['Derby al fotofinish', 'Vittoria al fotofinish', 'Derby a Lugano']) {
    assert.equal(read(title, 'HC Lugano batte Zurigo').final, true, title);
    assert.equal(read(title, 'Novara batte Monza').final, false, title);
  }
});
