/**
 * article-relevance-gate.mjs — il nesso editoriale di un articolo, deciso senza
 * modelli.
 *
 * ## Il difetto
 *
 * Audit GEO del 2026-10-31: `como-napoli-pareggio-2026`,
 * `openjobmetis-trieste-vittoria-kastritis`, `blackout-internet-iran-70-giorni`,
 * `burraco-solidale-buguggiate` e il muro di Big Bend in Texas erano pubblicati,
 * indicizzati e citabili da un sito che parla di frontalieri, Ticino e Svizzera.
 *
 * ## Perche' il corpo non decide
 *
 * Il corpo generato si piega all'angolo che il prompt pretende: l'articolo sul
 * Texas dice «svizzer» 58 volte, quello sull'Iran «frontalier» 10 volte. Contare
 * le parole del corpo premia proprio il riempitivo che il gate deve fermare, e
 * lo stesso vale per l'excerpt («potrebbe avere implicazioni per la Svizzera»).
 * Il segnale affidabile e' cio' di cui l'articolo dichiara di parlare: titolo e
 * id. Per questo la regola forte guarda solo quelli.
 *
 * ## Le due regole, in ordine
 *
 * `fuori-tema`: titolo o id cadono in una famiglia che non ha nesso per
 * definizione (sport, giochi, esteri) e titolo e id non nominano frontalieri,
 * Ticino, Svizzera, confine o lavoro. Una squadra della provincia di Varese non
 * e' un nesso: `openjobmetis-trieste-vittoria-kastritis` resta fuori anche se
 * Varese e' nell'area locale; l'Ambri' Piotta o il FC Lugano restano dentro.
 *
 * `senza-ancore`, solo per la sezione frontaliere: nessun nesso in titolo, id ed
 * excerpt, nessun luogo dell'area locale, e nemmeno una parola forte nel corpo.
 * Qui il corpo serve solo a salvare: un titolo muto con un corpo che parla di
 * Svizzera resta dentro. Le sezioni svizzera e cantonali non la applicano: sono
 * svizzere per costruzione, e un titolo su Herisau o su Sulzer non ha bisogno di
 * dire «Svizzera».
 *
 * ## Precisione prima del richiamo
 *
 * Un falso positivo toglie dall'indice una pagina buona; un falso negativo
 * lascia una pagina debole dov'era. La decisione del proprietario del 2026-09-25
 * (`local-news.mjs`) resta in piedi per Ticino e per la cronaca e la cultura
 * delle province di confine: questa regola restringe solo sport e giochi delle
 * province italiane, come chiesto dall'audit del 2026-10-31.
 *
 * Ticino e' un'eccezione dichiarata (decisione del proprietario del
 * 2026-12-05): canton-ti ammette lo sport locale del Ticino, quindi per quella
 * sezione un titolo di sport che il matcher di ammissione riconosce come sport
 * del Ticino (`isTicinoLocalNews`: la squadra o l'atleta e' del Ticino, non la
 * sola sede) non e' `fuori-tema` anche se non ha un'ancora SWITZERLAND forte (un
 * comune minore). Lo stesso criterio dell'ammissione, non uno piu' largo:
 * «Novara batte Monza a Tenero» e' sport estraneo giocato in Ticino e resta
 * fuori. Vale per `TICINO_LOCAL_NEWS_SECTIONS` e per il solo Ticino: lo sport
 * delle province italiane e degli altri cantoni resta fuori come prima.
 *
 * Modulo puro: niente I/O. Il generatore passa il matcher cantonale gia'
 * caricato prima della pubblicazione. Lo usano il generatore e
 * `scripts/audit-article-relevance.mjs` per il ledger degli articoli esistenti.
 */
import { normalizeText } from './profession-taxonomy.mjs';
import {
  hasPoliticalSignal, isInLocalNewsArea, isTicinoLocalNews, isTicinoLocalNewsSection, newsSentences, restrictTextToTicino, describesMatch, sportEventTerm, ticinoSentenceLocalProof,
} from './local-news.mjs';

/** Radici a inizio parola sul testo di `normalizeText` (minuscolo, senza accenti). */
const wordStartRe = (stems) => new RegExp(`(?:^| )(?:${stems.join('|')})`);
const wholeWordRe = (words) => new RegExp(`(?:^| )(?:${words.join('|')})(?: |$)`);

const CROSS_BORDER = [
  'frontalier', 'transfrontalier', 'grenzgaenger', 'grenzganger', 'cross border',
  'confin', 'frontiera', 'frontiere', 'dogan', 'valic', 'permess', 'ristorn',
];
const SWITZERLAND = [
  'svizzer', 'svizzera', 'elvetic', 'suisse', 'schweiz', 'swiss', 'switzerland',
  'confederazion', 'consiglio federale', 'consiglier federal', 'cantonal', 'cantone', 'canton ',
  'ticin', 'tessin', 'lugan', 'bellinzon', 'locarn', 'mendrisi', 'chiasso', 'biasca',
  'ascona', 'gaggiolo', 'stabio', 'gandria', 'brogeda', 'leventina', 'blenio', 'vallemaggia',
  'ambri', 'gottardo', 'zurig', 'ginevr', 'basilea', 'berna', 'bernes', 'grigion', 'vallese',
  'losanna', 'lucerna', 'san gallo', 'turgovia', 'argovia', 'friburgo', 'neuchatel', 'giura',
  'sciaffusa', 'soletta', 'svitto', 'turgov', 'uri ', 'obvaldo', 'nidvaldo', 'glarona', 'zugo',
  'appenzello', 'thun', 'grasshopper', 'young boys', 'viganello', 'trevano', 'moesa', 'mesolcina',
  'calanca', 'bregaglia', 'poschiavo', 'retica', 'rhb', 'bilateral', 'cassis', 'parmelin',
  'keller sutter', 'rosti', 'swatch', 'nestle', 'novartis', 'roche', 'migros', 'swisscom', 'sulzer',
];
const SWISS_WORDS = [
  'ch', 'avs', 'lamal', 'suva', 'lpp', 'seco', 'ust', 'ffs', 'sbb', 'tilo', 'bns', 'snb',
  'chf', 'comco', 'usi', 'supsi', 'udc', 'plr', 'ocst', 'unia', 'a2', 'a9', 'a13', 'ubs', 'abb',
];
const WORK = [
  'lavoro', 'lavorator', 'lavoratric', 'lavorare', 'occupazion', 'disoccup', 'stipend', 'salari',
  'impieg', 'assunzion', 'assum', 'licenzi', 'pension', 'previdenz', 'fisco', 'fiscal',
  'tassa ', 'tasse', 'impost', 'irpef', 'sindacat',
];
const STRONG_NEXUS_RE = wordStartRe([...CROSS_BORDER, ...SWITZERLAND]);
const GENERIC_NEXUS_RE = wordStartRe(WORK);
const NEXUS_WORDS_RE = wholeWordRe(SWISS_WORDS);
const BODY_ANCHOR_RE = wordStartRe([...CROSS_BORDER, ...SWITZERLAND]);
/**
 * Le province di confine per nome. `isInLocalNewsArea` copre solo i comuni di
 * confine dell'indice, e Gallarate o Saronno ne restano fuori pur stando nella
 * stessa area della decisione del 2026-09-25.
 */
const BORDER_PROVINCE_RE = wordStartRe([
  'varese', 'varesin', 'varesott', 'gallarat', 'busto', 'saronn', 'malpensa', 'sacro monte',
  'como ', 'comasc', 'lario', 'verban', 'domodossol', 'ossola',
]);

/**
 * Le famiglie senza nesso. Solo termini che in un titolo non hanno un secondo
 * senso economico: niente «partita» nuda (partita IVA), niente «tappa» o «giro»,
 * niente «cina» da sola quando e' un mercato e non un estero puro. `russ*` resta
 * invece esplicito per coprire i titoli geopolitici russi senza un'ancora locale.
 */
export const SPORT_FAMILY_TERMS = [
  'serie a ', 'serie b ', 'serie c ', 'champions', 'europa league', 'conference league',
  'pareggi', 'playoff', 'play off', 'playout', 'basket', 'pallacanestro', 'pallavolo', 'volley',
  'calcio ', 'calciator', 'gol ', 'derby', 'campionat', 'allenator', 'tennis', 'ciclism',
  'giro d italia', 'tour de france', 'motogp', 'formula 1', 'maratona', 'atletica', 'nuoto',
  'rugby', 'ginnastica', 'kastritis', 'partita con', 'partita contro', 'partita di', 'la partita',
  'una partita', 'vince la partita', 'batte ', 'sconfitta contro', 'vittoria contro', 'vittoria su',
  'nazionale italiana', 'azzurri', 'scudetto', 'coppa italia',
];
const SPORT_FAMILY_RE = new RegExp(
  `${wordStartRe(SPORT_FAMILY_TERMS).source}|${wholeWordRe(['sport']).source}`,
);

export const OFF_TOPIC_FAMILIES = Object.freeze({
  sport: SPORT_FAMILY_RE,
  giochi: wordStartRe(['burraco', 'tombola', 'briscola', 'scopone', 'bingo']),
  esteri: wordStartRe([
    'iran', 'teheran', 'hormuz', 'israel', 'gaza', 'hamas', 'hezbollah', 'libano', 'siria',
    'ucraina', 'kiev', 'putin', 'zelensky', 'trump', 'casa bianca', 'texas', 'stati uniti',
    'messico', 'venezuela', 'russ', 'corea del nord', 'pyongyang', 'taiwan', 'yemen', 'houthi', 'tajani',
  ]),
});

/** Testo su cui si misura il nesso dichiarato: id e titolo, normalizzati. */
function declaredText({ id = '', title = '' }) {
  return ` ${normalizeText(`${id} ${title}`)} `;
}

function hasStrongNexus(text) {
  return STRONG_NEXUS_RE.test(text) || NEXUS_WORDS_RE.test(text);
}

function hasGenericNexus(text) {
  return GENERIC_NEXUS_RE.test(text);
}

/**
 * L'ancora geografica del cantone. Riceve il testo GREZZO: per canton-ti lo restringe da se'
 * (`restrictTextToTicino`), cosi' nessun chiamante puo' dimenticare la restrizione ne' applicarla due volte.
 */
function hasCantonLocalAnchor(section, text, isInCantonArea) {
  if (typeof section !== 'string' || !section.startsWith('canton-')
    || typeof isInCantonArea !== 'function') return false;
  const canton = section.slice('canton-'.length).replaceAll('-', '').toUpperCase();
  return isInCantonArea(canton, isTicinoLocalNewsSection(section) ? restrictTextToTicino(String(text ?? '')) : text);
}

/**
 * Per canton-ti (`ticino` vero) il riconoscimento dello sport e' l'UNIONE di
 * `SPORT_FAMILY_RE` (tutti i termini di sempre) e di `sportEventTerm`
 * (local-news.mjs: punteggio con un altro indizio, schema «Squadra VERBO Squadra»,
 * sostantivo, lega, disciplina), letta frase per frase: vedi `ticinoSportReading`.
 */
function offTopicFamily(text, { ticino = false, sportTerm = null } = {}) {
  for (const [family, re] of Object.entries(OFF_TOPIC_FAMILIES)) {
    if (family === 'sport' && ticino) {
      if (sportTerm) return { family, term: sportTerm };
      continue;
    }
    const match = re.exec(text);
    if (match) return { family, term: match[0].trim() };
  }
  return null;
}

/**
 * I termini di `SPORT_FAMILY_TERMS` che sono essi stessi uno SCHEMA («Nome batte Nome», «vittoria su»,
 * «partita di»…) e non un indizio sportivo indipendente: con un segnale politico o amministrativo nella
 * stessa frase («Lugano batte Zurigo ai voti sul preventivo») non bastano. Tutti gli altri termini
 * (discipline, lega, «campionat», «derby»…) restano indizi indipendenti.
 */
const SCHEMA_ONLY_FAMILY_TERMS = new Set([
  'batte', 'sconfitta contro', 'vittoria contro', 'vittoria su', 'pareggi', 'partita con', 'partita contro',
  'partita di', 'la partita', 'una partita', 'vince la partita',
]);

/** Lo sport di UNA frase di canton-ti: l'unione dell'elenco di sempre e del riconoscimento strutturale. */
function sportTermOfSentence(sentence) {
  const structural = sportEventTerm(sentence);
  if (structural) return structural;
  const political = hasPoliticalSignal(sentence);
  const all = new RegExp(SPORT_FAMILY_RE.source, `${SPORT_FAMILY_RE.flags.replace('g', '')}g`);
  for (const match of ` ${normalizeText(sentence)} `.matchAll(all)) {
    const term = match[0].trim();
    if (political && SCHEMA_ONLY_FAMILY_TERMS.has(term)) continue;
    return term;
  }
  return null;
}

/**
 * canton-ti: lo sport e la prova della partecipazione ticinese (un club o un
 * atleta, `ticinoSentenceLocalProof` per clausola) stanno nella STESSA
 * frase. Il titolo e' diviso su `. ! ? ;`, il lead anche su « – » e « - ».
 * La notizia sportiva e' del Ticino se almeno UNA frase sportiva ha la prova;
 * l'ancora geografica di un'altra frase non salva una frase sportiva estranea.
 * Un titolo che non e' sport ma e' cronaca del Ticino resta tale anche se il
 * lead nomina una partita altrui.
 *
 * @returns {{sport: boolean, local: boolean, term: string|null}}
 */
function ticinoSportReading(title, excerpt) {
  const sentences = newsSentences(title, excerpt).map((item) => ({ ...item, term: sportTermOfSentence(item.text) }));
  const sport = sentences.filter((item) => item.term);
  if (sport.length === 0) return { sport: false, local: false, term: null };
  const titleHasSport = sport.some((item) => item.from === 'title');
  // The proof of a sport sentence is decided PER CLAUSE (`ticinoSentenceLocalProof`): a match told as
  // the event of a clause needs a club or an athlete of Ticino; a local event in the SAME clause is
  // no proof, one in ANOTHER clause is Ticino news of its own and the foreign match is context.
  const proves = (item) => ticinoSentenceLocalProof(item.text);
  // ONE rule for title and lead. A title that DESCRIBES a match (names the sides) is judged on that
  // match alone: a Ticino match told only in the lead («Novara batte Monza» + «HC Lugano batte
  // Zurigo») is another match and proves nothing. A title that only hints at sport («Derby a
  // Lugano», «Vittoria al fotofinish») is completed by the lead, if the lead's match is Ticino's.
  const titleSentences = sentences.filter((item) => item.from === 'title');
  const titleDescribesMatch = titleSentences.some((item) => describesMatch(item.text));
  const local = titleDescribesMatch
    ? titleSentences.filter((item) => item.term || describesMatch(item.text)).some(proves)
    : sport.some(proves) || (!titleHasSport && sentences.some((item) => item.from === 'title' && isTicinoLocalNews(item.text)));
  return { sport: true, local, term: sport[0].term };
}

/**
 * Il titolo, da solo, ha un nesso proprio con il Ticino: un club o un atleta ticinese che partecipa
 * a una partita del titolo, o una notizia locale ticinese del titolo (`ticinoSentenceLocalProof` per
 * ogni frase). Il lead non entra: questa e' la prova che il titolo porta da se'.
 */
function hasOwnTicinoTie(rawTitle) {
  return newsSentences(rawTitle, '').some((item) => ticinoSentenceLocalProof(item.text));
}

/**
 * @param {{section?: string, id?: string, title?: string, excerpt?: string, body?: string,
 *   isInCantonArea?: (canton: string, text: string) => boolean}} article testi italiani e matcher pre-caricato
 * @returns {{relevant: true} | {relevant: false, rule: 'fuori-tema'|'senza-ancore', family?: string, term?: string}}
 */
export function classifyArticleRelevance({ section = 'frontaliere', id: rawId = '', title: rawTitle = '', excerpt: rawExcerpt = '', body: rawBody = '', isInCantonArea }) {
  // canton-ti: ogni punto che decide se una notizia e' del Ticino legge il testo ristretto
  // (restrictTextToTicino: toponimi italiani con «Ticino», fiume, omonimi di confine senza
  // segno chiuso), mai quello grezzo. Per le altre sezioni il testo e' invariato.
  const restrict = isTicinoLocalNewsSection(section) ? (text) => restrictTextToTicino(String(text ?? '')) : (text) => text;
  const id = restrict(rawId);
  const title = restrict(rawTitle);
  const excerpt = restrict(rawExcerpt);
  const body = restrict(rawBody);
  const declared = declaredText({ id, title });

  // Una famiglia «esteri» in un titolo che nomina una provincia di confine e' un
  // presidio o una proiezione a Varese, non una notizia estera: cronaca e cultura
  // locali restano ammesse. Sport e giochi no. Un'ancora generica come «lavoro»
  // non basta a saltare questo deny-list: prima si decide se il titolo e' fuori
  // tema, poi si valuta il nesso forte con Svizzera/confine.
  // canton-ti: lo sport lo riconosce `ticinoSportReading`, frase per frase, e la prova ticinese
  // sta nella stessa frase dell'indizio sportivo.
  const ticinoSection = isTicinoLocalNewsSection(section);
  // `isTicinoLocalNews` restringe da se' il testo: qui arriva quello GREZZO, mai il gia' ristretto.
  const sportReading = ticinoSection ? ticinoSportReading(rawTitle, rawExcerpt) : null;
  const sportTerm = sportReading?.term ?? null;
  const offTopic = offTopicFamily(declared, { ticino: ticinoSection, sportTerm });
  const declaredHasStrongNexus = hasStrongNexus(declared);
  const declaredHasGenericNexus = hasGenericNexus(declared);
  const foreignLocalException = offTopic?.family === 'esteri' && BORDER_PROVINCE_RE.test(declared);
  // canton-ti: il vincolo sport si applica PRIMA dell'eccezione per ancora forte.
  // «Novara batte Monza a Lugano» ha un'ancora forte (Lugano) ma il soggetto della
  // gara non e' ticinese: resta fuori tema. Per il resto delle sezioni nulla cambia.
  const ticinoSport = Boolean(sportReading?.sport);
  const ticinoLocalSport = ticinoSport && sportReading.local;
  // canton-ti: il TITOLO e' la frase che qualifica la notizia. Il lead puo' rafforzarlo, mai
  // riqualificarlo: un titolo che da solo cade in una famiglia esclusa (esteri, ecc., NON lo sport,
  // che il lead puo' provare) e non ha un nesso proprio con il Ticino — la partecipazione di un
  // club o atleta ticinese nel titolo, o un segnale ticinese autonomo nel titolo — resta fuori tema
  // anche se il lead racconta una partita del Lugano («Attacco in Ucraina» + «HC Lugano batte Zurigo»).
  if (ticinoSection) {
    const titleOffTopic = offTopicFamily(declared, { ticino: true, sportTerm: null });
    if (titleOffTopic && !declaredHasStrongNexus
      && !(titleOffTopic.family === 'esteri' && BORDER_PROVINCE_RE.test(declared))
      && !hasOwnTicinoTie(rawTitle)) {
      return { relevant: false, rule: 'fuori-tema', ...titleOffTopic };
    }
  }
  if (ticinoSport && !ticinoLocalSport) {
    return { relevant: false, rule: 'fuori-tema', ...offTopic };
  }
  if (offTopic && !declaredHasStrongNexus && !foreignLocalException && !ticinoLocalSport) {
    return { relevant: false, rule: 'fuori-tema', ...offTopic };
  }

  // Le parole generiche di lavoro/fisco descrivono anche notizie interamente
  // italiane. Nella sezione frontaliere possono contribuire solo insieme a
  // un'ancora forte (o a una provincia di confine), non da sole.
  if (declaredHasStrongNexus || BORDER_PROVINCE_RE.test(declared)) return { relevant: true };

  if (section !== 'frontaliere') {
    // The Swiss/canton sections are Swiss by construction for a neutral title
    // such as «Herisau». A generic work/fiscal term is different: it must not
    // turn an otherwise unanchored foreign topic into a Swiss article. But the
    // body or excerpt can supply the Swiss anchor that the title lacks; a
    // local place can also anchor a generic title to its canton section.
    if (declaredHasGenericNexus) {
      const supportingSource = `${rawTitle} ${rawExcerpt} ${rawBody}`; // grezzo: hasCantonLocalAnchor restringe da se'
      const supportingText = ` ${normalizeText(`${declared} ${excerpt} ${body}`)} `;
      if (hasStrongNexus(supportingText)
        || BODY_ANCHOR_RE.test(supportingText)
        || hasCantonLocalAnchor(section, supportingSource, isInCantonArea)) {
        return { relevant: true };
      }
      return { relevant: false, rule: 'senza-ancore' };
    }
    return { relevant: true };
  }

  const headline = ` ${normalizeText(`${declared} ${excerpt}`)} `;
  if (hasStrongNexus(headline) || BORDER_PROVINCE_RE.test(headline)) return { relevant: true };
  if (isInLocalNewsArea(`${title} ${excerpt}`)) return { relevant: true };
  if (BODY_ANCHOR_RE.test(` ${normalizeText(body)} `)) return { relevant: true };
  return { relevant: false, rule: 'senza-ancore' };
}

/**
 * Il filtro prima della spesa: una headline di una famiglia senza nesso non vale
 * una generazione. Solo `fuori-tema`: `senza-ancore` ha bisogno del corpo.
 *
 * `section` e `isInCantonArea` servono alla sola eccezione del Ticino
 * (`TICINO_LOCAL_NEWS_SECTIONS`): per qualunque altra sezione, o senza
 * argomenti, il filtro e' quello della sezione svizzera, come prima.
 *
 * @param {string} headline
 * @param {{section?: string, lead?: string, isInCantonArea?: (canton: string, text: string) => boolean}} [options]
 *   `lead`: il testo breve della fonte, letto con il titolo per il soggetto dello sport del Ticino
 * @returns {boolean}
 */
export function isOffTopicHeadline(headline, { section, isInCantonArea, lead = '' } = {}) {
  const ticino = isTicinoLocalNewsSection(section);
  const sectionForGate = ticino ? section : 'svizzera';
  // `lead` (testo breve della fonte) conta solo per il soggetto ticinese dello sport.
  return classifyArticleRelevance({
    section: sectionForGate, title: headline, excerpt: ticino ? lead : '', isInCantonArea,
  }).rule === 'fuori-tema';
}

/** Il corpo testuale di un articolo: la concatenazione dei suoi `bodyN`. */
export function articleBodyText(content = {}) {
  return Object.keys(content)
    .filter((key) => /^body\d+$/.test(key))
    .map((key) => content[key])
    .join('\n');
}

/**
 * Da chiamare prima della pubblicazione automatica. Lancia un errore che il
 * ciclo di generazione tratta come un rifiuto del topic-gate: l'articolo non
 * esce e il ranker passa alla notizia successiva.
 *
 * @param {{id?: string, content?: {it?: Record<string, string>}}} data
 * @param {string} section sezione di pubblicazione
 * @param {{isInCantonArea?: (canton: string, text: string) => boolean}} [options] matcher cantonale gia' caricato dal generatore
 */
export function assertArticleRelevance(data, section, { isInCantonArea } = {}) {
  const it = data?.content?.it ?? {};
  const verdict = classifyArticleRelevance({
    section,
    id: data?.id,
    title: it.title,
    excerpt: it.excerpt,
    body: articleBodyText(it),
    isInCantonArea,
  });
  if (verdict.relevant) return verdict;
  const detail = verdict.term ? ` (${verdict.family}: «${verdict.term}»)` : '';
  const error = new Error(`topic-gate abort: articolo senza nesso editoriale, regola ${verdict.rule}${detail}`);
  error.topicGateAbort = true;
  throw error;
}
