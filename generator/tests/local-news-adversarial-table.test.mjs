/**
 * local-news-adversarial-table.test.mjs — UNA tabella avversaria per la cronaca locale di canton-ti.
 *
 * Perche' esiste: dal giro 6 al giro 10 della PR #106 ogni review ha trovato 3 o 4 casi nuovi della
 * stessa famiglia, e alcuni nascevano dalla correzione del giro prima. Correggere caso per caso non
 * converge: qui ogni CLASSE ha righe nelle due direzioni (locale si, locale no) e ogni riga gira sul
 * percorso VERO usato dal generatore, non su una funzione sola:
 *   - ammissione: `localAdmits` del profilo canton-ti (che chiama `isTicinoLocalNews`) su titolo + lead
 *     uniti come fa lo scan (`joinNewsParts`);
 *   - filtro prima della spesa: `isOffTopicHeadline(titolo, { section, lead })`, la chiamata di
 *     `create-article.mjs` (filterByAnchor);
 *   - gate finale: `classifyArticleRelevance({ section, title, excerpt })`, la chiamata di
 *     `assertArticleRelevance`.
 * Una notizia si PUBBLICA se e solo se e' ammessa, il filtro non la scarta e il gate finale la lascia
 * passare. Una riga dice cosa si aspetta da ciascuno: `admit` (ammissione), `sport` (almeno una frase
 * letta come sport), `reject` (il filtro o il gate finale la scartano come fuori tema).
 *
 * Gli esempi sono INVENTATI (nessun titolo, atleta o club di una persona reale fuori dalle squadre
 * pubbliche dell'elenco chiuso). Il test non legge `content/`: non va registrato in
 * `scripts/ci/content-gates-main.mjs`.
 *
 * Run with `node --test generator/tests/local-news-adversarial-table.test.mjs`.
 */
import '../../host/cantonSectionsBootstrap.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildCantonProfile } from '../scripts/lib/canton-section-profile.mjs';
import { isInCantonArea } from '../scripts/lib/canton-classifier.mjs';
import { classifyArticleRelevance, isOffTopicHeadline } from '../scripts/lib/article-relevance-gate.mjs';
import { isTicinoLocalNews, joinNewsParts, newsSentences, sportEventTerm } from '../scripts/lib/local-news.mjs';

const SECTION = 'canton-ti';
const PROFILE = buildCantonProfile(SECTION, { nationalTopicalKeywords: ['lavor', 'fisc'], nationalAdmissionKeywords: ['lavor', 'fisc'] });

/** Il percorso vero, una notizia (titolo + lead della fonte) alla volta. */
function pipeline(title, lead = '') {
  const joined = joinNewsParts(title, lead);
  const admit = PROFILE.localAdmits(joined);
  const offTopic = isOffTopicHeadline(title, { section: SECTION, lead, isInCantonArea });
  const final = classifyArticleRelevance({ section: SECTION, title, excerpt: lead, isInCantonArea });
  const sport = newsSentences(title, lead).some((item) => sportEventTerm(item.text) !== null);
  return { admit, offTopic, finalRelevant: final.relevant, reject: offTopic || !final.relevant, sport, published: admit && !offTopic && final.relevant };
}

// [classe, titolo, lead, admit, sport, reject]
//   admit  — l'ammissione di canton-ti la accetta come cronaca/sport/cultura del Ticino
//   sport  — almeno una frase e' sport (null = non si misura: l'esito dipende solo dall'ammissione)
//   reject — il filtro prima della spesa o il gate finale la scartano come fuori tema
const T = true;
const F = false;
const N = null;
/** @type {[string, string, string, boolean, boolean|null, boolean][]} */
const ROWS = [
  // ── maiuscole: la forma TUTTA MAIUSCOLA e Iniziali Maiuscole valgono come quella normale ──────────────
  ['maiuscole', 'INCIDENTE A CASSINETTA SUL TICINO', '', F, F, F],
  ['maiuscole', 'Incidente a Cassinetta sul Ticino', '', F, F, F],
  ['maiuscole', 'INCIDENTE A BOFFALORA SOPRA TICINO', '', F, F, F],
  ['maiuscole', 'CANTIERE A MARANO TICINO', '', F, F, F],
  ['maiuscole', 'Piena Del Ticino A Pavia', '', F, F, F],
  ['maiuscole', 'INCIDENTE A LUGANO, TRE FERITI', '', T, F, F],
  ['maiuscole', 'INCIDENTE A TENERO, DUE FERITI', '', T, F, F],
  ['maiuscole', 'CONCERTO PRESSO TENERO', '', T, F, F],
  ['maiuscole', 'INCIDENTE A COMO, DUE FERITI', '', F, F, F],
  ['maiuscole', 'INCENDIO A LOCARNO: SALVATI DUE GATTI', '', T, F, F],
  ['maiuscole', 'FURTO IN UN NEGOZIO DI VARESE', '', F, F, F],
  ['maiuscole', 'HOCKEY: ZURIGO BATTE DAVOS 3-1', '', F, T, T],
  ['maiuscole', 'HOCKEY: ZURIGO BATTE DAVOS', 'ALLA CORNÈR ARENA DI LUGANO', F, T, T],
  ['maiuscole', 'HOCKEY: DERBY DECISO AI RIGORI', 'LUGANO – AMBRÌ 3-1', T, T, F],
  ['maiuscole', 'Rapina In Gioielleria A Chiasso', '', T, F, F],
  ['maiuscole', 'NOVARA BATTE MONZA A LUGANO', '', F, T, T],
  ['maiuscole', "HC LUGANO BATTE LO ZURIGO 3-1", '', T, T, F],
  ['maiuscole', 'AC BELLINZONA BATTE IL CHIASSO', '', T, T, F],
  ['maiuscole', 'RAPINA A MAGENTA SUL TICINO', '', F, F, F],
  ['maiuscole', 'INCIDENTE SUL TICINO A VIGEVANO', '', F, F, F],
  ['maiuscole', 'FIUME TICINO: INCIDENTE A BELLINZONA', '', T, F, F],
  ['maiuscole', 'Incidente A Cassinetta Sul Ticino', '', F, F, F],
  ['maiuscole', 'IL GOVERNO DEL TICINO PRESENTA UN PIANO PER LA PIENA', '', F, F, F],
  ['maiuscole', 'IL LUGANO CHIUDE LA STAGIONE AL TERZO POSTO', '', T, N, F],
  ['maiuscole', "L'AMBRÌ BATTE IL DAVOS", '', T, T, F],
  ['maiuscole', 'TENNIS: NOVARA BATTE MONZA A TENERO', '', F, T, T],
  ['maiuscole', 'LA TICINESE LARA ROSSI VINCE A SANKT MORITZ', '', T, N, F],
  ['maiuscole', 'Tennis: Novara Batte Monza A Tenero', '', F, T, T],
  ['maiuscole', 'Hockey: L\'HC Lugano Batte Lo Zurigo', '', T, T, F],
  // ── trattini e separatori: un incontro «A – B» e' una frase, una clausola dopo il trattino no ───────────
  ['trattini', 'Hockey: derby deciso ai rigori', 'Lugano – Ambrì 3-1', T, T, F],
  ['trattini', 'Hockey: derby deciso ai rigori', 'Lugano — Ambrì 3:1', T, T, F],
  ['trattini', 'Hockey: derby deciso ai rigori', 'Lugano - Ambrì 3-1', T, T, F],
  ['trattini', 'Hockey: derby deciso ai rigori', 'HC Lugano – Zurigo 3-1', T, T, F],
  ['trattini', 'Hockey: derby deciso ai rigori', 'Novara – Monza 3-1', F, T, T],
  ['trattini', 'Hockey: derby deciso ai rigori', 'Davos – Kloten 2-1 dopo i supplementari', F, T, T],
  ['trattini', 'Incidente a Lugano – la polizia cerca testimoni', '', T, F, F],
  ['trattini', 'Incidente a Como – la polizia cerca testimoni', '', F, F, F],
  ['trattini', 'Concerto', 'Concerto a Locarno – ingresso libero', T, F, F],
  ['trattini', 'Concerto', 'Serata a Locarno – ingresso libero', F, F, F],
  ['trattini', 'Il Lugano vince', 'Zurigo – Lugano 1-3 – la cronaca', T, T, F],
  ['trattini', 'Furto a Chiasso - laRegione', '', T, F, F],
  ['trattini', 'Furto a Como - laRegione', '', F, F, F],
  ['trattini', 'Incidente a Como – Radio Ticino', '', F, F, F],
  ['trattini', 'Novara batte Monza, Serie B – la cronaca', '', F, T, T],
  ['trattini', 'Il Lugano batte il Basilea – Super League', '', T, T, F],
  ['trattini', 'Hockey', 'Lugano | Ambrì 3-1', T, T, F],
  // ── punteggi e risultati: il punteggio e' sport solo con un altro indizio nella STESSA frase ──────────
  ['punteggi', 'Il Lugano vince 3-1', '', T, T, F],
  ['punteggi', 'FC Lugano 2-1 sul Basilea', '', T, T, F],
  ['punteggi', 'Ambrì-Davos 2-3', '', T, T, F],
  ['punteggi', 'Novara-Monza 3-1', '', F, T, T],
  ['punteggi', 'Hockey, Zurigo-Davos 4-2 a Lugano', '', F, T, T],
  ['punteggi', 'Il Gran Consiglio approva 3-1 la mozione', '', F, F, F],
  ['punteggi', 'Votazione a Bellinzona: il sì passa 3-1', '', F, F, F],
  ['punteggi', 'Incidente a Lugano: 3-1 il rapporto tra feriti e illesi', '', T, F, F],
  ['punteggi', 'Concerto a Locarno dalle 20-22', '', T, F, F],
  ['punteggi', 'Rapina a Lugano, bottino di 3-4 mila franchi', '', T, F, F],
  ['punteggi', 'Esito 3-1', 'Incidente a Chiasso', T, F, F],
  // ── sport estraneo con un luogo ticinese (titolo o lead): la sede non e' partecipazione ───────────────
  ['sport-estraneo', 'Tennis: Novara batte Monza', 'Si gioca a Tenero', F, T, T],
  ['sport-estraneo', 'Novara batte Monza', 'Incidente a Lugano', T, T, T],
  ['sport-estraneo', 'Calcio: Inter-Milan 2-2', 'Amichevole a Lugano', F, T, T],
  ['sport-estraneo', 'Ciclismo: tappa vinta da un francese', 'Arrivo a Bellinzona', F, T, T],
  ['sport-estraneo', 'Basket: Milano batte Varese', 'Il match si è giocato a Lugano', F, T, T],
  ['sport-estraneo', 'Federer vince a Tenero davanti ai tifosi ticinesi', '', F, N, F],
  ['sport-estraneo', 'Hockey: la finale si gioca a Lugano, con molti ticinesi tra il pubblico', '', F, T, T],
  ['sport-estraneo', 'Novara sconfigge Monza a Lugano', '', F, T, T],
  ['sport-estraneo', 'Il tennista ticinese vince a Parigi, poi si allena a Tenero', '', F, N, T],
  ['sport-estraneo', 'Calcio: il Basilea batte lo Young Boys a Lugano', '', F, T, T],
  ['sport-estraneo', 'Pareggi nel weekend a Lugano', '', F, N, T],
  ['sport-estraneo', "Hockey: il pubblico dell'HC Lugano celebra la vittoria del Novara", '', F, T, T],
  ['sport-estraneo', 'Hockey: derby deciso ai rigori', "L'HC Lugano batte lo Zurigo", T, T, F],
  ['sport-estraneo', 'Hockey: HC Lugano batte il Berna', 'Alla Cornèr Arena di Lugano', T, T, F],
  ['sport-estraneo', 'Calcio', 'Amichevole a Lugano: FC Lugano – Como 1-1', T, T, F],
  // giro 11: la prova di una frase SPORTIVA e' la partecipazione di un club o atleta ticinese nella STESSA clausola
  ['sport-estraneo', 'Novara batte Monza a Lugano dopo un incidente a Lugano', '', T, T, T],
  ['sport-estraneo', 'Novara batte Monza a Lugano dopo un incidente a Lugano', 'Due feriti', T, T, T],
  ['sport-estraneo', 'HC Lugano protesta: Novara batte Monza', '', F, T, T],
  ['sport-estraneo', 'HC Lugano protesta, Novara batte Monza', '', F, T, T],
  ['sport-estraneo', 'Novara batte Monza 3-1 a Lugano dopo un incidente a Lugano', '', T, T, T],
  ['sport-estraneo', 'Incidente a Lugano durante Novara-Monza 3-1', '', T, T, T],
  // il punto e virgola e' una frase nuova: «HC Lugano protesta» e' cronaca di un club ticinese, la partita estranea e' un'altra frase
  ['sport-estraneo', 'HC Lugano protesta; Novara batte Monza 3-1', '', T, T, F],
  ['sport-estraneo', 'Hockey: HC Lugano protesta, il Davos batte il Kloten', '', F, T, T],
  ['sport-estraneo', 'Il pubblico protesta: Novara batte il Lugano', '', T, T, F],
  ['sport-estraneo', 'HC Lugano e Novara battono Monza', '', T, T, F],
  ['sport-estraneo', 'Il Lugano ha battuto il Novara', '', T, N, F],
  ['sport-estraneo', 'Sconfitto dal Lugano il Novara', '', T, N, F],
  ['sport-estraneo', 'Hockey: il Lugano non batte piu il Davos', '', T, T, F],
  // giro 11b: la prova si decide PER CLAUSOLA. Stessa clausola: l'incidente non garantisce la partita estranea.
  // Un'altra clausola di cronaca ticinese autonoma: la partita estranea e' solo contesto.
  ['sport-estraneo', 'Incidente a Lugano, mentre Novara batte Monza', '', T, T, F],
  ['sport-estraneo', 'Incidente a Lugano: Novara batte Monza', '', T, T, F],
  ['sport-estraneo', 'Novara batte Monza, incidente a Lugano', '', T, T, F],
  ['sport-estraneo', 'Incidente a Como, mentre Novara batte Monza', '', F, T, T],
  ['sport-estraneo', 'Incidente a Chiasso - Novara batte Monza', '', T, T, F],
  ['sport-estraneo', 'Rapina a Como, mentre Novara batte Monza a Lugano', '', F, T, T],
  // giro 3: il titolo qualifica la notizia; il lead rafforza, non riqualifica un titolo escluso
  ['sport-estraneo', 'Attacco in Ucraina', 'HC Lugano batte Zurigo', T, N, T],
  ['sport-estraneo', 'HC Lugano batte Zurigo', 'Attacco in Ucraina', T, T, F],
  ['sport-estraneo', 'Derby a Lugano', 'HC Lugano batte Zurigo', T, T, F],
  ['sport-estraneo', 'Derby a Lugano', 'Novara batte Monza', F, T, T],
  // giro 4 (l'ammissione legge titolo e lead uniti e li lascia passare: li ferma il filtro prima della spesa e il gate finale):
  // un titolo che descrive una partita decide da solo; uno ambiguo e' completato dal lead se la partita del lead e' ticinese
  ['sport-estraneo', 'Novara batte Monza', 'HC Lugano batte Zurigo', T, T, T],
  ['sport-estraneo', 'Novara contro Monza', 'HC Lugano batte Zurigo', T, N, T],
  ['sport-estraneo', 'Novara-Monza 3-1', 'Il Lugano pareggia a Basilea', T, T, T],
  ['sport-estraneo', 'HC Lugano batte Zurigo', 'Novara batte Monza', T, T, F],
  ['sport-estraneo', 'Derby al fotofinish', 'HC Lugano batte Zurigo', T, T, F],
  ['sport-estraneo', 'Vittoria al fotofinish', 'HC Lugano batte Zurigo', T, N, F],
  // ── politica e voti: nessuno schema strutturale basta da solo a dire sport ─────────────────────────────
  ['politica', 'Lugano batte Zurigo ai voti sul preventivo', '', F, F, F],
  ['politica', 'Il Lugano batte lo Zurigo ai voti sul preventivo', '', F, F, F],
  ['politica', 'Elezioni a Lugano, il PLR batte la Lega', '', F, F, F],
  ['politica', 'Il Municipio di Lugano vince il ricorso 3-1', '', F, F, F],
  ['politica', 'Bellinzona sconfigge Locarno nel referendum', '', F, F, F],
  ['politica', 'Incidente a Lugano durante il comizio per il referendum', '', T, F, F],
  ['politica', 'Il Lugano batte lo Zurigo in Super League', '', T, T, F],
  // ── fiume Ticino e toponimi italiani «sul Ticino» ──────────────────────────────────────────────────────
  ['fiume', 'Piena del Ticino a Pavia', '', F, F, F],
  ['fiume', 'Fiume Ticino: incidente a Pavia', '', F, F, F],
  ['fiume', 'Incidente sul Ticino a Sesto Calende', '', F, F, F],
  ['fiume', 'Rapina a Carbonara al Ticino', '', F, F, F],
  ['fiume', 'Furto a Vigevano, sul Ticino', '', F, F, F],
  ['fiume', 'Fiume Ticino: incidente a Bellinzona', '', T, F, F],
  ['fiume', 'Incidente nel Ticino: strada chiusa a Locarno', '', T, F, F],
  ['fiume', 'Rapina a Locarno, arrestati due uomini', '', T, F, F],
  ['fiume', 'Incidente a Gaggiolo', '', F, F, F],
  ['fiume', 'Incidente al valico di Gaggiolo, lato svizzero: due feriti', '', T, F, F],
  // giro 11: un demonimo («ticinesi») non e' un'istituzione, e «TICINO» vale «Ticino»
  ['fiume', 'Piena del Ticino a Pavia, allerta', '', F, F, F],
  ['fiume', 'Piena del Ticino a Pavia: i ticinesi sul fiume', '', F, F, F],
  ['fiume', 'Incidente a Cassinetta sul TICINO, due feriti', '', F, F, F],
  ['fiume', 'Incidente a Cassinetta sul Ticino, due feriti', '', F, F, F],
  ['fiume', 'incidente a cassinetta sul ticino, due feriti', '', F, F, F],
  ['fiume', 'Incidente a Marano TICINO, due feriti', '', F, F, F],
  ['fiume', 'Rapina a Carbonara al TICINO', '', F, F, F],
  ['fiume', 'Incidente nel Ticino: strada chiusa a Locarno, allerta per i ticinesi', '', T, F, F],
  // giro 11b: la sigla (TI) vale in ogni capitalizzazione, anche dopo la normalizzazione delle maiuscole
  ['fiume', 'INCIDENTE A PONTE TRESA (TI), DUE FERITI', '', T, F, F],
  ['fiume', 'Incidente a Ponte Tresa (TI), due feriti', '', T, F, F],
  ['fiume', 'Incidente a Ponte Tresa, due feriti', '', F, F, F],
  ['fiume', 'INCIDENTE A PONTE TRESA, DUE FERITI', '', F, F, F],
  // ── istituzioni ───────────────────────────────────────────────────────────────────────────────────────
  ['istituzioni', 'Il governo del Ticino presenta un piano per la piena', '', F, F, F],
  ['istituzioni', 'Ospedale Civico di Lugano: furto in reparto', '', T, F, F],
  ['istituzioni', "Il Ticino e la Lombardia firmano l'accordo sui frontalieri", '', F, F, F],
  ['istituzioni', 'Polizia cantonale: incidente a Lugano', '', T, F, F],
  // ── club e atleti ticinesi ────────────────────────────────────────────────────────────────────────────
  ['club', "L'HC Ambrì-Piotta batte il Davos", '', T, T, F],
  ['club', 'La ticinese Lara Rossi vince a Sankt Moritz', '', T, N, F],
  ['club', 'Lara Rossi ticinese vince il titolo a Zurigo', '', T, N, F],
  ['club', 'AC Bellinzona – FC Chiasso 2-2', '', T, T, F],
  ['club', 'Il Lugano pareggia a Basilea', '', T, T, F],
  ['club', 'Il Basilea batte lo Young Boys a Lugano', '', F, T, T],
  ['club', "Il pubblico dell'HC Lugano celebra la vittoria del Novara", '', F, T, T],
  ['club', 'Il Lugano chiude la stagione al terzo posto', '', T, N, F],
  // ── hit misti nella stessa frase: la prova di partecipazione si conta SEMPRE se c'e' un evento sportivo ──
  ['misti', 'AC Bellinzona batte il Chiasso dopo un incidente', '', T, T, F],
  ['misti', 'Incidente a Lugano dopo la partita Novara-Monza', '', T, T, F],
  ['misti', 'Rissa a Lugano dopo il derby Varese-Como', '', T, T, F],
  ['misti', 'Il Lugano batte lo Zurigo; incidente a Locarno', '', T, T, F],
  ['misti', 'Novara batte Monza; incidente a Lugano', '', T, T, T],
  ['misti', 'Incidente a Chiasso. Novara batte Monza', '', T, T, T],
  ['misti', 'Incidente a Gaggiolo e rissa a Lugano', '', F, F, F],
  // ── apposizioni a fine titolo (testata, rubrica, lega) ─────────────────────────────────────────────────
  ['apposizioni', 'Furto a Milano, Corriere del Ticino', '', F, F, F],
  ['apposizioni', 'Incidente a Lugano, Corriere del Ticino', '', T, F, F],
  ['apposizioni', 'Rapina a Chiasso - Tio', '', T, F, F],
];

test('la tabella avversaria ha almeno 60 righe e copre ogni classe, nelle due direzioni', () => {
  assert.ok(ROWS.length >= 60, `righe: ${ROWS.length}`);
  const classes = new Map();
  for (const [cls, , , admit] of ROWS) {
    const seen = classes.get(cls) ?? { yes: 0, no: 0 };
    seen[admit ? 'yes' : 'no'] += 1;
    classes.set(cls, seen);
  }
  for (const cls of ['maiuscole', 'trattini', 'punteggi', 'sport-estraneo', 'politica', 'fiume', 'istituzioni', 'club', 'misti', 'apposizioni']) {
    const seen = classes.get(cls);
    assert.ok(seen, `classe senza righe: ${cls}`);
    assert.ok(seen.yes + seen.no >= 3, `classe con meno di 3 righe: ${cls}`);
  }
  for (const cls of ['maiuscole', 'trattini', 'punteggi', 'sport-estraneo', 'fiume', 'club']) {
    const seen = classes.get(cls);
    assert.ok(seen.yes > 0 && seen.no > 0, `classe a una sola direzione: ${cls}`);
  }
});

test('la tabella avversaria: ogni riga sul percorso vero di ammissione, filtro e gate finale', () => {
  const failures = [];
  for (const [cls, title, lead, admit, sport, reject] of ROWS) {
    const got = pipeline(title, lead);
    const wrong = [];
    if (got.admit !== admit) wrong.push(`admit ${got.admit} invece di ${admit}`);
    if (sport !== null && got.sport !== sport) wrong.push(`sport ${got.sport} invece di ${sport}`);
    if (got.reject !== reject) wrong.push(`reject ${got.reject} (filtro ${got.offTopic}, gate ${!got.finalRelevant}) invece di ${reject}`);
    if (wrong.length > 0) failures.push(`[${cls}] «${title}»${lead ? ` + «${lead}»` : ''}: ${wrong.join('; ')}`);
  }
  assert.deepEqual(failures, [], `${failures.length} righe fallite su ${ROWS.length}:\n${failures.join('\n')}`);
});

test('la tabella avversaria: il predicato di ammissione e quello del profilo dicono la stessa cosa', () => {
  for (const [cls, title, lead] of ROWS) {
    const joined = joinNewsParts(title, lead);
    assert.equal(PROFILE.localAdmits(joined), isTicinoLocalNews(joined), `[${cls}] ${title}`);
  }
});
