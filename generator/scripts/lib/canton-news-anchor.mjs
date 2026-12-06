/**
 * canton-news-anchor.mjs — l'ancora geografica dello SCAN delle notizie
 * cantonali: il titolo (o il sommario) di una notizia nomina davvero il
 * cantone della sezione?
 *
 * ## Perche' esiste
 *
 * `buildCantonProfile(...).anchors` era un gate composito
 * (`hasSourceGroundedLocalEvidence`: marker del filtro per cantone, luoghi e
 * istituzioni del cantone, segnale frontalieri, fonte con scope del cantone),
 * e il suo unico riconoscimento di luoghi nel TESTO era `isInCantonArea`
 * (canton-classifier.mjs), che legge i demonimi in ITALIANO («ticinese»,
 * «zurighese») e scarta per costruzione «Zug», «Bern», «Jura» e «Freiburg»
 * nudi perche' ambigui. Le fonti delle sezioni cantonali
 * sono pero' tedesche e francesi: misurato il 2026-12-04/05 su 24 feed Google
 * News, un titolo che nomina il cantone ("Zuger Schloss", "Luzerner
 * Kantonsrat", "genevois", "neuchâtelois", "Solothurner") veniva scartato dal
 * gate nel 29% dei casi (zg 100%, be 59%, so 50%, ow 44%, gl 42%, sg 34%).
 *
 * `isInCantonArea` NON si tocca: alimenta anche il campo `canton` del registro
 * e gli hub, dove la precisione italiana e' voluta. Questa funzione e'
 * dedicata al gate dello scan e viene sommata (OR) al gate composito
 * esistente, che resta com'e'.
 *
 * ## Cosa riconosce
 *
 *   - il NOME del cantone in tedesco e francese, quando non e' ambiguo
 *     («Aargau», «Luzern», «Genève», «Wallis»);
 *   - i DEMONIMI e gli aggettivi, con le desinenze («Zuger», «Zürcherinnen»,
 *     «St. Galler», «genevoise», «neuchâtelois», «fribourgeois»);
 *   - le forme FORMALI «Kanton X», «Stadt X», «canton de X», «ville de X»
 *     (anche «canton d'Uri», «République et canton du Jura»), che sciolgono
 *     gli omonimi: «Kanton Bern», «Stadt Zug», «canton du Jura».
 *
 * ## Principio di classe delle prove lessicali (review PR #96, giro F4-C)
 *
 * Una prova lessicale (un marcatore estero, un contesto ferroviario, un locativo, una forma
 * istituzionale) vale solo se rispetta TUTTE e tre le regole:
 *   (a) e' una PAROLA INTERA: niente radici aperte che prendono parole piu' lunghe («bahn» non
 *       prende «bahnbrechend», «gleis» non prende «Gleisdorf», «deutschland» non prende «Deutschlandfunk»),
 *       salvo un elenco chiuso di composti veri scritti uno per uno;
 *   (b) e' NON AMBIGUA: nessuna parola di uso comune come unica prova («Weiche», «Schiene»,
 *       «Passagiere», «Ankunft», «Verspaetung», «deutsch» = anche la lingua, «Polizei», «Gericht»,
 *       «Budget», «la» davanti a «Bulle», verbi che il treno condivide come «fuehrt», «startet»);
 *   (c) e' VICINA all'occorrenza che giudica: la stessa frase (`sentenceAround`: fino a `.`, `!`,
 *       `?`, `…`, `;` o a capo), mai il testo intero. Il giudizio e' per OCCORRENZA.
 * Il testo in ingresso conserva il confine fra titolo e lead: `joinHeadlineAndLead` li unisce con
 * un separatore di frase, quindi un marcatore del lead non giudica un'occorrenza del titolo.
 *
 * ## Toponimi ambigui: una sola funzione, `ambiguousToponymAnchor` (precisione prima del richiamo)
 *
 * Un toponimo AMBIGUO (un omonimo estero o una parola comune: «Zug», «Freiburg»/
 * «Freiburger»/«Fribourg», «Neuenburg») vale come ancora SOLO con un LEGAME POSITIVO non
 * ambiguo E senza alcun MARCATORE ESTERO nella frase della menzione. La co-presenza di un
 * segnale nella stessa finestra di parole non basta. Ogni percorso (Zug, Freiburg/Fribourg,
 * Neuenburg) passa dalla stessa funzione; nessun percorso ha una guardia propria o una scorciatoia
 * (nemmeno «Zug:» a inizio titolo).
 *
 *   - LEGAME POSITIVO, elenco chiuso:
 *       · disambiguatore ATTACCATO al nome: «Kanton X», «im Kanton X», «canton de X»,
 *         la sigla («Zug ZG», «Freiburg (FR)»), un'istituzione o un club davanti
 *         («Kantonspolizei Zug», «EV Zug», «Staatsrat Freiburg», «Freiburger
 *         Staatsrat», «Fribourg-Gottéron»);
 *       · «Stadt X» / «ville de X» SOLO con un secondo segnale dello stesso cantone
 *         (un comune, il lago, un club) nella STESSA proposizione;
 *       · forma LOCATIVA/ISTITUZIONALE di un elenco chiuso: «Zug» dopo una preposizione senza
 *         articolo («in/nach/aus/bei/um/ab/für Zug», mai «im/der Zug»), a inizio frase +
 *         verbo istituzionale, in apposizione dopo una virgola; «Zug:»/«Freiburg:»/«Fribourg:»
 *         a inizio titolo solo con un segnale del cantone nella proposizione o una forma
 *         istituzionale subito dopo il separatore («Kantonsrat», «Grosser Rat», «le Conseil
 *         d'Etat»); per la sola grafia francese «Fribourg» anche una preposizione francese
 *         senza articolo («à/de/par Fribourg») e «Fribourg:» a inizio titolo. Per i toponimi che
 *         sono anche parole comuni («Bulle», «Gruyère», «Rotkreuz») servono preposizioni locative
 *         vere (à, de, en, au, in, bei…) o la sigla: l'articolo da solo non basta.
 *   - FORMA CANTONALE ESPLICITA («Kanton/canton/cantone + nome»: «Kanton Zug», «Kanton Freiburg», «canton de
 *     Fribourg», «Kanton Neuenburg»): non e' ambigua, e' SEMPRE l'ancora del suo cantone, e nessun marcatore
 *     (estero o ferroviario, in qualunque frase) la annulla. «Zug ZG» (sigla) resiste solo al lessico ferroviario.
 *   - MARCATORI ESTERI, elenco chiuso di parole intere, delle occorrenze NUDE, nella STESSA FRASE della menzione:
 *       · Zug: il lessico ferroviario (SBB, Bahn, Bahnhof, Gleis, Fahrplan, S-Bahn…) e gli Stati
 *         e Laender esteri (Bayern, Bavière, Österreich, Italien, Deutschland…);
 *       · Freiburg/Fribourg e Neuenburg: Breisgau, Baden-Württemberg, SC Freiburg, Deutschland,
 *         Germany, Allemagne, BW, Südbaden, Schwarzwald, Bundesliga e gli Stati esteri; per
 *         Neuenburg anche «Neuenburg am Rhein».
 *   - I demonimi senza omonimi («Zuger», «fribourgeois», «neuchâtelois», «Zürcher») e i nomi
 *     francesi senza omonimo («Neuchâtel», «Zoug») restano ancore anche accanto a un marcatore.
 *
 * Si accetta qualche falso negativo («Radarkontrollen Zug», «Stadt Zug baut», «Freiburger
 * Fans in Bulle») pur di non far entrare notizie estranee.
 *
 * Gli altri omonimi («Bern», «Jura», «Uri») sono GIA' a prova positiva: valgono solo con
 * «Kanton/Stadt/canton de X» o col demonimo.
 *
 *
 * ## Falsi amici
 *
 *   - «Zug» e' anche il TRENO: oltre al legame positivo, il nome nudo non conta
 *     con articolo davanti («der/im/am Zug»), con verbo o preposizione da treno
 *     dietro («Zug entgleist», «Zug nach Basel»), e il lessico ferroviario della
 *     stessa frase annulla l'ancora debole (non «Kanton Zug», sempre il cantone);
 *   - «Bern»/«Berne» nudi e «Bundesbern» sono la politica federale: contano
 *     solo «Kanton/Stadt Bern», «canton de Berne», «Berner», «bernois»; il
 *     «Berner Sennenhund» e la «Berner Konvention» sono cancellati;
 *   - «Jura» nudo e' il massiccio francese, il verbo («giura») o il Jura
 *     bernese: conta solo «Kanton Jura»/«canton du Jura» o «jurassien»; «arc
 *     jurassien» e «chaîne jurassienne» non sono il cantone;
 *   - «Freiburg» nudo e' anche Friburgo in Brisgovia (Germania): conta solo con un
 *     legame positivo («Kanton Freiburg», «canton de Fribourg», «Freiburger» +
 *     sostantivo istituzionale, «Freiburg:» + forma istituzionale) e nessun
 *     marcatore estero (Breisgau, Baden-Württemberg, Schwarzwald, Bundesliga…) nella
 *     stessa frase; una forma cantonale ESPLICITA («Kanton Freiburg», «canton de Fribourg») non e'
 *     ambigua e nessun marcatore la annulla;
 *   - «Basel» e' la citta' e il cantone, e «Basel-Stadt»/«Basel-Landschaft»
 *     stanno nello stesso gruppo URL (BASILEA); «Basel III», il «Basler
 *     Ausschuss», «Art Basel Miami» e «Neuenburg am Rhein» sono cancellati;
 *   - «St. Gallen» e' citta' e cantone (stesso gruppo); «St. Gallenkirch» e'
 *     in Vorarlberg; «Genfer Konvention» e «Convention de Genève» sono
 *     diritto internazionale; «Uri» nudo e' un nome proprio («Uri Geller»):
 *     conta solo «Kanton Uri», «canton d'Uri», «Urner»; «Lucerne» (la medica)
 *     conta solo con l'iniziale maiuscola.
 *
 * ## Guardia sul percorso legacy dello scan (`maskForeignToponymMentions`)
 *
 * L'ancora nuova e' SOMMATA (OR) al gate composito del profilo, che legge `isInCantonArea`:
 * quello vede «Neuenburg» senza guardia e «Stadt» come contesto cantonale. Quando questa ancora
 * esclude un'occorrenza di un toponimo ambiguo come estera (marcatore estero della sua frase o
 * forma tolta dagli `strip`), l'esclusione vale in TUTTI i percorsi dello scan: il profilo passa
 * al gate legacy il testo SENZA quelle occorrenze. Una prova indipendente (un'altra ancora, un
 * toponimo diverso, il filtro della fonte, i frontalieri) fa ancora passare la notizia.
 * `isInCantonArea` (registro, hub) non cambia.
 *
 * Un alias condiviso come «Unterwalden» (NW e OW) non ancora mai da solo: lo
 * decide il filtro `filterCantonSourceHeadlines` sul feed, non questa
 * funzione.
 *
 * Solo builtin: i test la importano senza `npm ci`.
 */

// ── Mattoni ──────────────────────────────────────────────────────────────────

/** Confine di parola Unicode: `\b` non vede gli accenti («marié»). */
const BEFORE = '(?<![\\p{L}\\p{N}])';
const AFTER = '(?![\\p{L}\\p{N}])';

/** Desinenze del demonimo tedesco: Zuger, Zugerin, Zugerinnen, Zugern, Zugers. */
const DE_END = '(?:in|innen|n|s)?';
/** Desinenze del demonimo francese: genevois, genevoise, genevoises. */
const FR_END = '(?:e)?s?';

/**
 * Prefissi formali che sciolgono l'omonimia fra la citta'/il cantone e altro:
 * «Kanton Bern», «Stadt Zug», «canton de Berne», «ville de Fribourg»,
 * «canton d'Uri», «canton du Jura», «canton of Bern».
 */
const FORMAL_PREFIX = '(?:kantons?|stadt|gemeinde|canton(?:e)?|ville|commune|citt[àa]|city)\\s+'
  + '(?:(?:de\\s+la|de|du|di|of|von|des)\\s+|d[\'’]\\s*|l[\'’]\\s*)?';

/**
 * Separatore fra le parole di un'esclusione: spazio, trattino ASCII, trattini
 * Unicode (U+2010, U+2011 non-breaking, U+2012, U+2013) o niente («Berner
 * Konvention», «Berner-Konvention», «Bernerkonvention»).
 */
const SEP = '[\\s\\u2010\\u2011\\u2012\\u2013-]*';
/** `\\s+`/`\\s*` di un pattern di esclusione diventano SEP: vale per TUTTE le esclusioni. */
const withSep = (source) => source.replace(/\\s[+*]/gu, SEP);

/**
 * SECONDO SEGNALE di Friburgo (svizzera), richiesto a «Stadt Freiburg» perche' valga come
 * legame: un comune o distretto del cantone, il club e le testate locali. Elenco CHIUSO e
 * MAI il nome del cantone stesso (e' la menzione da legare). «Schweiz», «Bundesrat», «CHF»,
 * «Staatsrat»/«Grossrat» da soli valgono per tutto il paese o per altri cantoni. Comuni con un
 * omonimo in un altro cantone o all'estero (Schmitten GR, Broye VD, Marly, Cressier, Bösingen nel Baden-Wuerttemberg) esclusi:
 * «Bösingen» ancora Friburgo solo con la sigla («Bösingen FR», nei comuni con sigla).
 */
const FRIBOURG_SECOND_SIGNAL_RE = new RegExp(
  `${BEFORE}(?:freiburger\\s+nachrichten|sensebezirk|sensler|saanebezirk|greyerz(?:bezirk)?|veveyse|`
  + 'murten|morat|d[uü]dingen|romont|estavayer(?:-le-lac)?|t[aä]fers|kerzers|plaffeien|villars-sur-gl[aâ]ne|'
  + 'givisiez|granges-paccot|ch[aâ]tel-saint-denis|courtepin|w[uü]nnewil|gurmels|ueberstorf|'
  + `gott[eé]ron|hfr|hocheyfrib)${AFTER}`,
  'iu',
);

/**
 * Segnali toponimici di Friburgo che sono ANCHE parole comuni (tedesco, francese):
 * «Bulle» (poliziotto, toro; «bulle» in francese), «Gruyère» (il formaggio),
 * «Seebezirk» (distretto «del lago», generico), «Glâne»/«Glane» (voce del verbo
 * «glaner»). Valgono solo con una preposizione locativa esplicita o la sigla
 * (`commonWordToponymAttested`); l'articolo isolato «la» non e' un locativo.
 */
const FRIBOURG_COMMON_WORD_SIGNAL_RE = new RegExp(`${BEFORE}(?:bulle|gruy[eè]res?|seebezirk|gl[aâ]ne)${AFTER}`, 'iu');

/**
 * Forma locativa esplicita di un toponimo che e' anche una parola comune: preposizione
 * (tedesca o francese) subito davanti senza articolo («in Bulle», «à Bulle», «von
 * Bulle», «en Gruyère», «de la Glâne») o sigla del cantone dopo («Bulle FR», «Bulle
 * (FR)»). Il nome DEVE avere l'iniziale maiuscola: un nome comune tedesco preceduto
 * da un articolo o da un aggettivo («der Bulle», «Freiburger Bulle») non e' mai un
 * toponimo, e il minuscolo francese («une bulle») nemmeno. Un composto («Rotkreuz-
 * Helfer») non e' il comune.
 */
const TOPONYM_LOCATIVE_BEFORE_RE = new RegExp(
  '(?:^|[^\\p{L}\\p{N}-])(?:'
  // preposizioni locative vere, tedesche e francesi («près de» finisce in «de»); mai l'articolo da solo («la», «le», «les», «der»)
  + 'in|bei|nach|aus|von|um|bis|ab|à|de|vers|en|au|dans|(?:de|dans|en)\\s+la|'
  // contesto amministrativo: «commune de Bulle» e «district de la Gruyère» finiscono gia' in «de»/«de la»; qui le forme tedesche
  + '(?:gemeinde|stadt)'
  + ')\\s+$', 'iu');
/** «fromage de Gruyère», «Gruyère AOP»: il formaggio, non il distretto, anche con la preposizione «de». */
const TOPONYM_FOOD_BEFORE_RE = /(?:fromage|k[äa]se|formaggio|cheese|crème|creme|gratin|tarte|fondue)\s+(?:de|du|von|di|d'|au|aux)\s*$/iu;
const TOPONYM_FOOD_AFTER_RE = /^\s*(?:AOP|AOC|DOP|IGP|Käse|-?K[äa]se)(?![\p{L}\p{N}])/u;
const TOPONYM_SIGLA_AFTER_RE = /^\s*(?:\(\s*(?:ZG|FR)\s*\)|(?:ZG|FR)(?![\p{L}\p{N}]))/u;
function commonWordToponymAttested(clause, re) {
  for (const m of clause.matchAll(new RegExp(re.source, 'giu'))) {
    const end = m.index + m[0].length;
    if (!/^\p{Lu}/u.test(m[0]) || clause[end] === '-') continue;
    if (TOPONYM_FOOD_BEFORE_RE.test(clause.slice(0, m.index)) || TOPONYM_FOOD_AFTER_RE.test(clause.slice(end))) continue;
    if (TOPONYM_SIGLA_AFTER_RE.test(clause.slice(end))) return true;
    if (TOPONYM_LOCATIVE_BEFORE_RE.test(clause.slice(0, m.index))) return true;
  }
  return false;
}

/**
 * STATI, LAENDER e regioni ESTERI (elenco chiuso): marcatori che annullano l'ancora di un
 * toponimo AMBIGUO (`ambiguousToponymAnchor`) se compaiono ovunque nel testo, perche' un
 * toponimo puo' avere un omonimo all'estero («Cham» e «Baar» in Baviera, «Menzingen» nel
 * Baden-Wuerttemberg, «Bösingen», «Freiburg» in Brisgovia). Gli aggettivi «deutsch*» sono a
 * parte (solo per Friburgo e Neuenburg: «Deutsche Bank» a Zugo non e' un omonimo estero).
 */
const FOREIGN_GEOGRAPHY_RE = new RegExp(
  `${BEFORE}(?:bayerns?|bayerisch(?:e|en|er|es|em)?|bavi[eè]re|oberpfalz|landkreis|deutschlands?|allemagne|`
  + 'baden-w(?:ue|[uü])rttemberg(?:s)?|[oö]sterreichs?|oesterreichs?|[oö]sterreichisch(?:e|en|er|es|em)?|autriche|'
  + 'vorarlbergs?|(?:s[uü]d|ost|nord)?tirol(?:s|er|erin|erinnen)?|frankreichs?|elsass|alsace|haute-savoie|italiens?|italia|italie|lombardei|lombardia|'
  + `breisgau|brisgau|schwarzwald|s[uü]dbaden)${AFTER}`,
  'iu',
);

/**
 * Definizioni per gruppo URL (le 24 chiavi di `CANTON_DISPLAY_NAMES`).
 *   - `names`: nomi non ambigui, da soli;
 *   - `demonyms`: demonimi/aggettivi con le desinenze;
 *   - `formal`: nomi validi SOLO dopo FORMAL_PREFIX (omonimi);
 *   - `caseSensitive`: come `names` ma con l'iniziale maiuscola obbligatoria;
 *   - `ambiguous`: toponimi AMBIGUI del cantone, giudicati SOLO da
 *     `ambiguousToponymAnchor` (legame positivo e nessun marcatore estero nella frase
 *     della menzione): «Zug», «Freiburg»/«Freiburger»/«Fribourg», «Neuenburg»;
 *   - `guard`: il toponimo ambiguo del cantone, i cui marcatori esteri annullano anche
 *     i comuni con la sigla di `caseSensitive` («Cham ZG» accanto a «Bayern»);
 * Tutti i pattern sono minuscoli e senza flag: i flag li decide `compile`.
 */
const DEFS = Object.freeze({
  AG: {
    names: ['aargau', 'argovie'],
    demonyms: [`aargauer${DE_END}`, `argovien(?:ne)?s?`],
  },
  APPENZELLO: {
    names: ['appenzell(?:erland)?', 'ausserrhoden', 'innerrhoden'],
    demonyms: [`appenzeller${DE_END}`, `appenzellois${FR_END}`],
  },
  BASILEA: {
    names: ['basel(?:-(?:stadt|landschaft|land))?', 'baselland', 'baselbiet', 'bâle(?:-(?:ville|campagne))?'],
    demonyms: [`basler${DE_END}`, `baselbieter${DE_END}`, `baselst[aä]dter${DE_END}`, `bâlois${FR_END}`],
    strip: [
      'basel\\s+(?:iii|iv|ii)',
      'basel\\s+(?:3|4)',
      'bâle\\s+(?:iii|iv|ii)',
      'basler\\s+(?:ausschuss|komitee|abkommen|konvention|[uü]bereinkommen)',
      'basel\\s+(?:committee|convention)',
      'conventions?\\s+de\\s+bâle',
      'convenzione\\s+di\\s+basilea',
      'comit[ée]\\s+de\\s+bâle',
      'art\\s+basel\\s+(?:miami|hong\\s+kong|paris|qatar)',
    ],
  },
  BE: {
    formal: ['bern', 'berne', 'berna'],
    demonyms: [`berner${DE_END}`, `bernois${FR_END}`],
    strip: [
      'berner\\s+sennenhund(?:e|en|es)?',
      'berner\\s+(?:konvention|[uü]bereinkunft)',
      'convention\\s+de\\s+berne',
    ],
  },
  FR: {
    // «Freiburg»/«Freiburger»/«Fribourg» sono ambigui (Friburgo in Brisgovia): li giudica `ambiguousToponymAnchor`.
    ambiguous: ['freiburg'],
    guard: 'freiburg',
    // «Bulle (FR)», «Bulle FR»: comune del cantone con la sigla («FR» da sola e' anche la Francia).
    caseSensitive: ['(?:Bulle|Murten|Morat|Düdingen|Romont|Estavayer-le-Lac|Tafers|Kerzers|Plaffeien|Gruyères|Châtel-Saint-Denis|Givisiez|Courtepin|Wünnewil|Bösingen|Gurmels)\\s*(?:\\(FR\\)|FR)'],
    // «fribourgeois» e' usato anche per SC Freiburg e Friburgo in Brisgovia: vale come demonimo svizzero solo se la SUA frase non e' estera.
    guardedDemonyms: {
      sources: [`fribourgeois${FR_END}`],
      foreign: (sentence) => freiburgForeignMarker(sentence) || FR_SC_FRIBOURG_RE.test(sentence),
      swissReference: (sentence) => FR_SWISS_ESCAPE_RE.test(sentence),
    },
    strip: [
      'freiburg\\s+(?:im|i\\.?)\\s*(?:breisgau|br\\.?)',
      'fribourg-en-brisgau',
      'friburgo\\s+in\\s+brisgovia',
    ],
  },
  GE: {
    names: ['genf', 'gen[eè]ve'],
    demonyms: [`genfer${DE_END}`, `gen[eè]vois${FR_END}`],
    strip: [
      'genfer\\s+(?:konvention(?:en)?|abkommen|fl[uü]chtlingskonvention(?:en)?|protokoll(?:e|en|s)?|gespr[aä]che|verhandlungen|atomgespr[aä]che)',
      'conventions?\\s+de\\s+gen[eè]ve',
      'accords?\\s+de\\s+gen[eè]ve',
    ],
  },
  GL: {
    names: ['glarus', 'glaris'],
    demonyms: [`glarner(?:land)?${DE_END}`, `glaronnais${FR_END}`],
  },
  GR: {
    names: ['graub[uü]nden', 'graubuenden', 'grisons', 'chantun\\s+grischun'],
    demonyms: [`b(?:ü|u|ue)ndner(?:land|isch(?:e|en|er|es|em)?|${DE_END})`, `grison(?:ne)?s?`],
  },
  JU: {
    // «Jura» nudo no: massiccio, verbo, Jura bernese. Solo formale.
    formal: ['jura'],
    demonyms: [`jurassier${DE_END}`],
    // «jurassien» e' anche il Jura francese (Franche-Comté, dipartimento del Jura): vale come demonimo svizzero solo se la SUA frase non e' estera.
    guardedDemonyms: {
      sources: ['jurassien(?:ne)?s?'],
      foreign: (sentence) => JURA_FOREIGN_RE.test(sentence),
      swissReference: (sentence) => JU_SWISS_ESCAPE_RE.test(sentence),
    },
    strip: [
      'arc\\s+jurassien',
      'cha[iî]ne\\s+jurassienne',
      'massif\\s+jurassien',
      'jura\\s+(?:bernois|vaudois|neuch[aâ]telois|fran[cç]ais|souabe|franconien)',
      'berner\\s+jura',
    ],
  },
  LU: {
    names: ['luzern'],
    caseSensitive: ['Lucerne'],
    demonyms: [`luzerner${DE_END}`, `lucernois${FR_END}`],
  },
  NE: {
    // «Neuenburg» nudo e' anche Neuenburg am Rhein (Germania): lo giudica `ambiguousToponymAnchor`.
    names: ['neuch[aâ]tel'],
    ambiguous: ['neuenburg'],
    demonyms: [`neuenburger${DE_END}`, `neuch[aâ]telois${FR_END}`],
    strip: ['neuenburg\\s+am\\s+rhein'],
  },
  NW: {
    names: ['nidwald(?:en)?'],
    demonyms: [`nidwaldner${DE_END}`, `nidwaldien(?:ne)?s?`],
  },
  OW: {
    names: ['obwald(?:en)?'],
    // «Ob- und Nidwalden» nomina anche Obwalden.
    caseSensitive: ['Ob-\\s+(?:und|oder)\\s+Nidwalden'],
    demonyms: [`obwaldner${DE_END}`, `obwaldien(?:ne)?s?`],
  },
  SG: {
    names: ['(?:st\\.?\\s*|sankt\\s+)gallen(?![\\s-]*kirch)', 'saint-gall'],
    demonyms: [`(?:st\\.?\\s*|sankt\\s+)galler${DE_END}`, `saint-gallois${FR_END}`],
  },
  SH: {
    names: ['schaffhausen', 'schaffhouse'],
    demonyms: [`schaffhauser${DE_END}`, `schaffhousois${FR_END}`],
  },
  SO: {
    names: ['solothurn', 'soleure'],
    demonyms: [`solothurner${DE_END}`, `soleurois${FR_END}`],
  },
  SZ: {
    names: ['(?:ausser|inner)?schwyz', 'schwytz'],
    // «Schwyzerdütsch» e' una sola parola: il confine la lascia fuori.
    demonyms: [`schwyzer${DE_END}`, `schwytzois${FR_END}`],
  },
  TG: {
    names: ['thurgau', 'thurgovie'],
    demonyms: [`thurgauer${DE_END}`, `thurgovien(?:ne)?s?`],
  },
  TI: {
    names: ['tessin', 'ticino'],
    demonyms: [`tessiner${DE_END}`, 'ticines[ei]', `tessinois${FR_END}`],
    strip: [
      'parco\\s+(?:lombardo\\s+)?(?:della\\s+valle\\s+)?del\\s+ticino',
      'sopra\\s+ticino',
      'fiume\\s+ticino',
    ],
  },
  UR: {
    // «Uri» nudo e' un nome proprio: solo formale.
    formal: ['uri'],
    names: ['urnerland'],
    demonyms: [`urner${DE_END}`, `uranais${FR_END}`],
  },
  VD: {
    names: ['waadt', 'vaud'],
    demonyms: [`waadtl[aä]nd(?:er${DE_END}|isch(?:e|en|er|es|em)?)`, `vaudois${FR_END}`],
  },
  VS: {
    names: ['(?:ober|unter)?wallis', 'valais'],
    demonyms: [`(?:ober|unter)?walliser${DE_END}`, `valaisan(?:ne)?s?`],
    strip: ['wallis\\s*(?:and|et|und|&)\\s*futuna'],
  },
  ZG: {
    // Il nome nudo «Zug» e' anche il treno: lo giudica `ambiguousToponymAnchor`.
    ambiguous: ['zug'],
    guard: 'zug',
    names: ['zug(?:er)?(?:land|berg)', 'zugersee', 'zoug'],
    // «Baar (ZG)», «Cham ZG»: comune del cantone con la sigla.
    caseSensitive: ['(?:Baar|Cham|Risch|Rotkreuz|Hünenberg|Menzingen|Neuheim|Oberägeri|Unterägeri|Steinhausen|Walchwil)\\s*(?:\\(ZG\\)|ZG)'],
    demonyms: [`zuger${DE_END}`, `zougois${FR_END}`],
  },
  ZH: {
    names: ['z[uü]rich', 'zuerich'],
    demonyms: [`z[uü]rcher${DE_END}`, `zuercher${DE_END}`, `zurichois${FR_END}`],
  },
});

/** I gruppi URL che questa ancora conosce (devono coprire tutte le sezioni cantonali). */
export const CANTON_NEWS_ANCHOR_CODES = Object.freeze(Object.keys(DEFS));

// ── «Zug» nudo ───────────────────────────────────────────────────────────────

/** Parole che, subito PRIMA di «Zug», lo fanno treno o locuzione («im Zug», «am Zug»). */
const ZUG_BLOCK_BEFORE = new Set([
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'kein', 'keinen',
  'im', 'vom', 'zum', 'am', 'beim', 'ins', 'ans', 'per', 'pro', 'jeder', 'jeden', 'jedem', 'dieser',
  'diesem', 'diesen', 'letzter', 'letzten', 'nächster', 'nächsten', 'naechster', 'naechsten', 'erster',
  'ersten', 'zweiter', 'ganzer', 'ganzen', 'welchen', 'welcher', 'um',
]);

/** Parole che, subito DOPO «Zug», lo fanno treno o locuzione («Zug nach», «Zug entgleist»). */
const ZUG_BLOCK_AFTER = new Set([
  'nach', 'von', 'richtung', 'fährt', 'faehrt', 'fuhr', 'steht',
  'hält', 'haelt', 'hielt', 'rast', 'kollidiert', 'prallt', 'entgleist', 'erfasst', 'verspätet',
  'verspaetet', 'fällt', 'faellt', 'fallen', 'der', 'rollt', 'bremst', 'verkehrt', 'kracht',
]);

/**
 * Lessico ferroviario: marcatore estero di «Zug» nudo, valido SOLO nella stessa frase
 * dell'occorrenza (`sentenceAround`), mai sul testo intero. Principio di classe (review PR #96):
 * ogni voce e' (a) una PAROLA INTERA, con al piu' le desinenze scritte nella voce stessa
 * e i composti a trattino («SBB-Fahrplan», «S-Bahn-Linie»); i composti
 * senza trattino sono voci dell'elenco chiuso `ZUG_TRAIN_COMPOUNDS`, mai un prefisso aperto
 * («bahnbrechend», «Gleisdorf» no); (b) NON AMBIGUA: nessuna parola di uso comune come unica
 * prova («Weiche», «Schiene» in «auf die Schiene bringen», «Passagiere», «Fahrgaeste»,
 * «Abfahrt», «Ankunft», «Verspaetung», «Fernverkehr» e «Regionalverkehr» che includono
 * il bus, «train» in «en train de», «voyageurs» no); (c) VICINA all'occorrenza che giudica.
 * Le sigle (SBB, BLS, ICE, TGV, CFF…) valgono solo in maiuscolo («ICE» e non «ice hockey»).
 * «Verkehr» da solo NON e' ferroviario: «Verkehr in Zug», «Zug: Verkehrschaos nach Unfall»
 * sono notizie di Zugo.
 */
const ZUG_TRAIN_WORDS = [
  // rete e infrastruttura («Bahn» da sola e «Lok» sono voci a parte in `ZUG_TRAIN_WORD_RE`)
  '(?:haupt)?bahnh(?:of|ofs|oefe|öfe)', 'bahnsteig(?:e|en|s)?', 'bahngleis(?:e|en)?', 'bahnlinie(?:n)?', 'bahnverkehr(?:s)?',
  'bahn[üu]berg[aä]ng(?:e|en)?', 'eisenbahn(?:en|er|erin|erinnen)?', 'gleis(?:e|en|s)?', 'perron(?:s)?',
  'fahrleitung(?:en)?', 'schienenverkehr(?:s)?', 'weichenst[oö]rung(?:en)?',
  // materiale rotabile e personale
  'lokf[uü]hrer(?:in|innen)?', 'zugf[uü]hrer(?:in|innen)?', 'zugbegleiter(?:in|innen)?', 'lokomotive(?:n)?', 'triebwagen(?:s)?',
  'doppelstockzug', 'doppelstockz[uü]ge', 'wag(?:g)?on(?:s)?', 'intercity(?:s)?', 'interregio(?:s)?', 'eurocity(?:s)?', 'railjet(?:s)?',
  'regio-?express', 'schnellz(?:ug|[uü]ge)', 'regionalz(?:ug|[uü]ge)', 'fernz(?:ug|[uü]ge)', 'nachtz(?:ug|[uü]ge)',
  'g[uü]terz(?:ug|[uü]ge)', 'personenz(?:ug|[uü]ge)', 'pendlerz(?:ug|[uü]ge)', 'sonderz(?:ug|[uü]ge)',
  // servizio ferroviario
  'zugs?verkehr(?:s)?', 'zugs?verbindung(?:en)?', 'zugausf(?:all|[aä]lle)', 'zugfahrt(?:en)?', 'zugreise(?:n)?', 'zugstrecke(?:n)?',
  'zugpersonal', 'zugungl[uü]ck(?:e|s)?', 'zugticket(?:s)?', 'zugbillett(?:e|s)?', 'zugkomposition(?:en)?', 'zugsicherung',
  'zugh[aä]ufigkeit', 'taktfahrplan(?:s)?', 'fahrplan(?:s|e|en)?', 'fahrplanwechsel(?:s)?', 'halbstundentakt(?:s)?', 'viertelstundentakt(?:s)?',
  'stundentakt(?:s)?', 'ersatzbus(?:se|sen)?',
  // francese
  'ferroviaires?', 'd[eé]raillements?', 'gares?',
  // sigle in minuscolo che non hanno omonimi comuni
  's-bahn',
];
/** Sigle ferroviarie: solo MAIUSCOLE («ICE» e non «ice», «SOB» e non «sob»). */
const ZUG_TRAIN_ACRONYMS = ['SBB', 'BLS', 'ZB', 'SOB', 'RHB', 'ICE', 'TGV', 'CFF', 'FFS', 'HB'];
/** Frasi: solo «Halt auf Verlangen». «fällt aus», «steht still», «kommt … an», «20 Minuten später» sono parole comuni (una festa «fällt aus»): non provano il treno. */
const ZUG_TRAIN_PHRASES_RE = new RegExp(`${BEFORE}halt\\s+auf\\s+verlangen${AFTER}`, 'iu');
const ZUG_TRAIN_WORD_RE = new RegExp(
  `${BEFORE}(?:(?:${ZUG_TRAIN_WORDS.join('|')})(?:-\\p{L}+)*|bahn(?!-brechend)(?:-\\p{L}+)*|lok(?:-\\p{L}+)*)${AFTER}`,
  'iu',
);
const ZUG_TRAIN_ACRONYM_RE = new RegExp(`${BEFORE}(?:${ZUG_TRAIN_ACRONYMS.join('|')})(?:-\\p{L}+)*${AFTER}`, 'u');
/** Il lessico ferroviario nella frase `sentence`. */
const zugTrainContext = (sentence) => ZUG_TRAIN_WORD_RE.test(sentence) || ZUG_TRAIN_ACRONYM_RE.test(sentence) || ZUG_TRAIN_PHRASES_RE.test(sentence);

/**
 * Quante parole per lato contano come «contesto della menzione». Titolo e
 * sommario arrivano al gate incollati con uno spazio, quindi la sola frase non
 * separa il titolo dal lead: il tetto in parole si'.
 */
export const LOCAL_WORDS = 6;
/** Finestra piu' larga per il secondo segnale di un legame («Stadt X», «X:») nella stessa proposizione: titolo e lead incollati. */
export const POSITIVE_WORDS = 10;
/** Virgolette e parentesi di CHIUSURA che possono stare fra il terminatore e lo spazio: «In Zug.“ Bayern…». */
const CLOSERS = '["\'»“”’)\\]]*';
const SENTENCE_BREAK_RE = new RegExp(`[.!?…]${CLOSERS}\\s+|\\n`, 'u');
/** Proposizione per il segnale di «Zug»: fine frase e punto e virgola; virgole e due punti NO («Zug, Baar und Cham», «Zug: Baar baut»). */
const ZUG_CLAUSE_BREAK_RE = new RegExp(`[.!?…;]${CLOSERS}\\s+|\\n`, 'u');

/**
 * Il contesto locale di una menzione in `text[start, end)`: la sua frase,
 * limitata a `LOCAL_WORDS` parole per lato. Una parola come «Bundesliga» o
 * «SBB» lontana dalla menzione, o in un'altra frase, non la riguarda.
 */
function localContext(text, start, end, words = LOCAL_WORDS, breakRe = SENTENCE_BREAK_RE) {
  const left = text.slice(0, start).split(breakRe).pop().split(/\s+/u).filter(Boolean).slice(-words);
  const right = text.slice(end).split(breakRe)[0].split(/\s+/u).filter(Boolean).slice(0, words);
  return `${left.join(' ')} ${text.slice(start, end)} ${right.join(' ')}`;
}

const WORD_BEFORE_RE = /([\p{L}\p{N}]+)[\s,;:–—-]*$/u;
// La punteggiatura che apre un secondo segmento del titolo non rende il suo
// primo articolo una parola immediatamente successiva a «Zug».
const WORD_AFTER_RE = /^[\s,;]*([\p{L}\p{N}]+)/u;
/** «Zug mit (5 Minuten) Verspätung»: il ritardo che segue SUBITO e' del treno (la parola «Verspätung» da sola non prova nulla). */
const ZUG_WITH_DELAY_RE = /^[\s,;]*(?:mit|ohne)\s+(?:\d+\s+\p{L}+\s+)?(?:versp[aä]tung|verz[oö]gerung)(?![\p{L}\p{N}])/iu;
/** «Zug hat (20 Minuten) Verspätung»: la costruzione COMPLETA del ritardo ferroviario (verbo + al piu' due parole di misura + «Verspätung»). */
const ZUG_HAS_DELAY_RE = /^[\s,;]*(?:hat|hatte|hatten)\s+(?:(?:heute|gestern|erneut|wieder|schon|bereits|grosse|grossen|starke|erhebliche|\d+\s+\p{L}+)\s+){0,2}(?:versp[aä]tung|verz[oö]gerung)(?![\p{L}\p{N}])/iu;
const ZUG_UM_ZUG_RE = /^[\s,;]*um\s+Zug(?![\p{L}\p{N}-])/iu;
/** Forme direzionali del treno dopo «Zug»: «in Richtung X», «aus X fährt/kommt…». Le altre preposizioni («auf Platz eins») non bloccano. */
const ZUG_DIRECTIONAL_RE = /^[\s,;]*(?:in\s+richtung\s|aus\s+(?:\p{L}+\s+){1,2}(?:f[aä]hrt|fuhr|kommt|kam|rollt|trifft|traf|erreicht|erreichte|verl[aä]sst|verliess|verlie[sß])(?![\p{L}\p{N}]))/iu;
const RUND_UM_ZUG_RE = /(?:^|[^\p{L}\p{N}])rund\s+um[\s,;–—-]*$/iu;

/**
 * Segnale cantonale SPECIFICO di Zugo (elenco CHIUSO), richiesto a «Zug» nudo
 * nella stessa proposizione: un comune del cantone (Zugo ha un solo distretto),
 * il lago e il monte, «EV Zug», «Crypto Valley», un'istituzione IMMEDIATAMENTE
 * davanti («Kantonspolizei Zug») o la sigla «Zug ZG». «Kanton»/«Regierungsrat»/
 * «Kantonsrat» generici NON bastano (valgono per ogni cantone).
 */
const ZUG_SIGNAL_RE = new RegExp(
  `${BEFORE}(?:zugersee|zugerberg|crypto[\\s-]+valley|`
  + '(?:ev|fc)\\s+zug|(?:kantonspolizei|staatsanwaltschaft|kantonalbank|kantonsgericht|obergericht|strafgericht|'
  + `verwaltungsgericht|kantonsspital|regierungsrat|kantonsrat|stadtrat)\\s+zug)${AFTER}`,
  'iu',
);
/**
 * Segnali di COMUNE o DISTRETTO del cantone (tutti toponimi, e molti hanno un omonimo
 * all'estero: «Cham» in Baviera, «Menzingen» nel Baden-Wuerttemberg, «Baar» in Baviera):
 * secondo segnale di «Stadt Zug» e di «Zug:» a inizio titolo (`zugSecondSignal`): da soli non
 * sono un legame, e un marcatore estero (`FOREIGN_GEOGRAPHY_RE`) in qualunque punto del
 * testo annulla l'ancora. Lago, monte, istituzioni e club stanno in `ZUG_SIGNAL_RE`, la
 * sigla in `ZUG_SIGLA_RE`.
 */
const ZUG_COMMUNE_RE = new RegExp(
  `${BEFORE}(?:baar|cham|risch|h[uü]nenberg|huenenberg|menzingen|neuheim|ober[aä]geri|unter[aä]geri|`
  + `oberaegeri|unteraegeri|[aä]gerital|aegerital|steinhausen|walchwil)${AFTER}`,
  'iu',
);
/** Comune che e' anche una parola comune: «Rotkreuz» (la Croce Rossa: «Rotkreuz-Helfer»). Solo in forma locativa. */
const ZUG_COMMON_WORD_COMMUNE_RE = new RegExp(`${BEFORE}rotkreuz${AFTER}`, 'iu');
/** «Zug ZG», «Zug (ZG)»: la sigla del cantone va in maiuscolo, quindi senza flag `i`. */
const ZUG_SIGLA_RE = /(?<![\p{L}\p{N}-])Zug\s*(?:\(\s*ZG\s*\)|ZG(?![\p{L}\p{N}]))/u;

/**
 * Forme locative POSITIVE di «Zug» (la grammatica distingue la citta' dal treno): il
 * treno prende l'articolo o un aggettivo flesso («im/der/den/dem/vom/zum Zug», «ein
 * Zug», «mit dem Zug»); la citta' no. Una preposizione SENZA articolo subito prima
 * («in/nach/aus/bei/um/ab/für Zug»), «Zug» a inizio titolo seguito da «:» o da un
 * trattino, o in apposizione dopo una virgola come luogo di cronaca («…, Zug»)
 * bastano senza altro segnale. Restano vietati: l'articolo o l'aggettivo flesso
 * davanti, i contesti ferroviari e il verbo di moto con destinazione (controlli
 * che precedono questa prova).
 */
const ZUG_LOCATIVE_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:in|nach|aus|bei|um|ab|für|fuer)\s+$/iu;
const ZUG_UM_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])Zug\s+um\s+$/iu;
const ZUG_TITLE_START_RE = /^(?:\s*:|\s+[–—-]\s)/u;
// Il separatore stesso, da saltare per giudicare il testo dopo «Zug:» / «Zug –».
const ZUG_TITLE_SEPARATOR_RE = /^(?:\s*:|\s+[–—-])\s*/u;
/**
 * Dopo «Zug:» o «Zug –» a inizio titolo il testo seguente e' un'altra proposizione: le
 * guardie sul treno valgono anche li'. Verbo di moto o di stato del treno (o un nome di
 * disservizio) come PRIMA parola («Zug: fällt aus», «Zug: entgleist», «Zug – Störung»),
 * o «fällt … aus» a soggetto sottinteso («Zug: fällt heute aus»). «Zug: Budget fällt
 * besser aus» (un soggetto, esito del conto) NON e' un disservizio.
 */
const ZUG_AFTER_SEPARATOR_BLOCK = new Set([
  'fällt', 'faellt', 'steht', 'entgleist', 'verspätet', 'verspaetet', 'hält', 'haelt', 'hielt', 'verkehrt', 'fährt', 'faehrt', 'fuhr',
  'rollt', 'bremst', 'kollidiert', 'prallt', 'rast', 'erfasst', 'ausfall', 'ausfälle', 'ausfaelle', 'störung', 'stoerung', 'störungen',
  'stoerungen', 'verspätung', 'verspaetung', 'verspätungen', 'verspaetungen', 'gleis', 'gleise', 'lokführer', 'lokfuehrer',
  'zugbegleiter', 'zugbegleiterin', 'fahrplan', 'perron', 'bahnsteig',
]);
const ZUG_AFTER_SEPARATOR_FALLS_OUT_RE = /^\s*(?:(?:heute|morgen|gestern|erneut|schon|wieder|komplett|ganz|ersatzlos|teilweise)\s+)?f[aä]llt\s+(?:\p{L}+\s+){0,3}aus(?![\p{L}\p{N}])/iu;
function zugTrainAfterSeparator(rest) {
  const first = WORD_AFTER_RE.exec(rest)?.[1]?.toLowerCase();
  if (first && ZUG_AFTER_SEPARATOR_BLOCK.has(first)) return true;
  return ZUG_AFTER_SEPARATOR_FALLS_OUT_RE.test(rest);
}
const ZUG_APPOSITION_RE = /^\s*(?:$|[.;!?:–—]|-\s)/u;
/** Parola minuscola che finisce come un aggettivo flesso («schneller Zug»): non e' la citta'. */
const ZUG_ADJECTIVE_RE = /^\p{Ll}{2,}(?:e|er|en|em|es)$/u;
/** Avverbi di tempo e di luogo e determinativi che finiscono in -e/-er/-en/-es ma non qualificano «Zug» («heute Zug», «gestern in Zug»). */
const ZUG_ADVERB_NOT_ADJECTIVE = new Set([
  'heute', 'gestern', 'morgen', 'vorgestern', 'übermorgen', 'uebermorgen', 'gerne', 'gern', 'alle', 'beide', 'diese', 'jene',
  'seine', 'ihre', 'unsere', 'eure', 'meine', 'deine', 'immer', 'wieder', 'weiter', 'später', 'spaeter', 'früher', 'frueher',
  'schon', 'bereits', 'dort', 'hier', 'oben', 'unten', 'vorne', 'hinten', 'innen', 'aussen', 'draussen', 'drinnen', 'nie',
  'oft', 'selten', 'kürzlich', 'kuerzlich', 'neulich', 'bisher', 'sonst', 'eben', 'sogar', 'etwa', 'ebenso', 'ausserdem',
  'anschliessend', 'danach', 'davor', 'darüber', 'daruber', 'dabei', 'wegen', 'ausserhalb', 'innerhalb',
]);
/** Articolo o determinativo prima dell'aggettivo: «ein schneller Zug», «der letzte Zug». */
const ZUG_DETERMINER_RE = /(?:^|[^\p{L}\p{N}-])(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|kein|keine|keinen|jeder|jeden|jedem|dieser|diesem|diesen|dieses|mit|im|vom|zum|am|beim|auf|bei|per|für|fuer|durch)\s+\p{Ll}+$/u;
/** Aggettivi che qualificano un treno anche senza articolo («voller Zug», «schneller Zug»). */
const ZUG_KNOWN_ADJECTIVE_RE = /^(?:schnell|langsam|voll|leer|lang|kurz|alt|neu|gross|klein|fr[uü]h|sp[aä]t|letzt|erst|n[aä]chst|zweit|dritt|halb|ganz|rot|gelb|blau|gr[uü]n|wei[sß]|schwarz|fahrend|haltend|verspätet|versp[aä]tet|vollbesetzt|überf[uü]llt|[uü]berf[uü]llt)(?:e|er|en|em|es)$/u;
function zugAdjectiveBefore(before) {
  const adjacent = /(\p{L}+)\s*$/u.exec(before)?.[1];
  if (!adjacent || !ZUG_ADJECTIVE_RE.test(adjacent)) return false;
  if (ZUG_NOT_ADJECTIVE.has(adjacent) || ZUG_BLOCK_BEFORE.has(adjacent) || ZUG_ADVERB_NOT_ADJECTIVE.has(adjacent)) return false;
  return ZUG_KNOWN_ADJECTIVE_RE.test(adjacent) || ZUG_DETERMINER_RE.test(before);
}
/** Preposizioni in -e/-er/-en che NON sono aggettivi. */
const ZUG_NOT_ADJECTIVE = new Set([
  'ohne', 'gegen', 'wegen', 'neben', 'über', 'ueber', 'unter', 'hinter', 'ausser', 'außer', 'trotzdem',
  'innerhalb', 'ausserhalb', 'oberhalb', 'unterhalb', 'diesseits', 'jenseits', 'sowie', 'entlang',
]);

/**
 * «Zug» a inizio frase (senza «:») seguito subito, al piu' con un avverbio in
 * mezzo, da un verbo ISTITUZIONALE alla terza persona singolare di un ELENCO
 * CHIUSO («Zug verteilt 150 Millionen», «Zug will 900 Millionen sichern»): il
 * soggetto e' il cantone o la citta', non il treno. Nessun verbo di moto o di
 * stato del treno («fällt aus», «hält», «fährt», «steht», «entgleist») e nessun verbo
 * che il treno condivide («startet», «führt», «setzt sich in Bewegung») e' in elenco
 * (regola (b) del principio di classe); il lessico ferroviario e i blocchi di moto
 * restano prioritari.
 */
const ZUG_INSTITUTIONAL_VERBS = [
  'will', 'plant', 'verteilt', 'beschliesst', 'beschließt', 'erhöht', 'senkt', 'investiert', 'respektiert',
  'fordert', 'zahlt', 'budgetiert', 'prüft', 'lehnt', 'genehmigt', 'bewilligt', 'schreibt', 'wählt',
  'unterstützt', 'verzichtet', 'verlangt', 'lanciert', 'sucht', 'gewinnt',
];
const ZUG_ADVERBS = ['auch', 'nun', 'jetzt', 'bald', 'erneut', 'weiterhin', 'heute', 'neu', 'dennoch', 'ebenfalls', 'künftig', 'kuenftig', 'zudem', 'gleichzeitig'];
const ZUG_INSTITUTIONAL_VERB_RE = new RegExp(
  `^\\s+(?:(?:${ZUG_ADVERBS.join('|')})\\s+)?(?:${ZUG_INSTITUTIONAL_VERBS.join('|')})(?![\\p{L}\\p{N}-])`, 'iu',
);

/**
 * La GRAMMATICA del treno per «Zug» (usata da `zugLink` e dalla rimozione di «Zuger
 * Zug»): articolo o aggettivo davanti, parola da treno subito dopo (verbi di moto e
 * di stato: «fährt», «entgleist», «fällt aus»), forma direzionale, «Zug um Zug», testo
 * dopo «Zug:»/«Zug –». `true` = e' il treno (o una locuzione), non la citta'. Il
 * LESSICO ferroviario non e' piu' una finestra locale: e' un marcatore estero sul
 * testo INTERO (`zugForeignMarker`). Per «Zuger Zug» (`demonym`) l'articolo o
 * l'aggettivo davanti a «Zuger» non contano («der Zuger Zug» resta una menzione di
 * Zugo), e il testo prima della menzione si misura da `headStart`, l'inizio di «Zuger».
 */
function zugGrammarIsTrain(text, index, length, { demonym = false, headStart = index } = {}) {
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  const lead = text.slice(0, headStart);
  const next = WORD_AFTER_RE.exec(after)?.[1]?.toLowerCase();
  if (!demonym) {
    const prev = WORD_BEFORE_RE.exec(before)?.[1]?.toLowerCase();
    // «um Zug» e' locativo («rund um Zug», «um Zug» senza articolo), non la locuzione «Zug um Zug».
    const umLocative = prev === 'um' && (RUND_UM_ZUG_RE.test(before) || !ZUG_UM_BEFORE_RE.test(before));
    if (prev && ZUG_BLOCK_BEFORE.has(prev) && !umLocative) return true;
    if (zugAdjectiveBefore(before)) return true;
  }
  if (next && ZUG_BLOCK_AFTER.has(next)) return true;
  if (ZUG_DIRECTIONAL_RE.test(after) || ZUG_WITH_DELAY_RE.test(after)) return true;
  // «Zug hat Verspätung»; «Kanton Zug hat …» e' un'altra costruzione: il demonimo («Zuger Zug») la ammette, il cantone esplicito no.
  if (ZUG_HAS_DELAY_RE.test(after) && (demonym || !CANTON_BEFORE_RE.test(before))) return true;
  // Unica preposizione ancora bloccata: la locuzione «Zug um Zug».
  if (ZUG_UM_ZUG_RE.test(after)) return true;
  if (lead.trim() === '' && ZUG_TITLE_START_RE.test(after) && zugTrainAfterSeparator(after.replace(ZUG_TITLE_SEPARATOR_RE, ''))) return true;
  return false;
}

// ── Toponimi ambigui: UNA funzione ───────────────────────────────────────────

/**
 * Marcatori ESTERI, elenco chiuso, controllati su TUTTO il testo (titolo e sommario
 * incollati, non una finestra attorno alla menzione): un solo marcatore annulla l'ancora
 * del toponimo ambiguo. Un segnale vicino NON li compensa.
 *   - «Zug»: lessico ferroviario (`ZUG_TRAIN_*`) e Stati o Laender esteri;
 *   - «Freiburg»/«Fribourg» e «Neuenburg»: Breisgau, Baden-Wuerttemberg, SC Freiburg,
 *     Deutschland, deutsch*, Germany, Allemagne, BW, Suedbaden, Schwarzwald e gli
 *     Stati esteri («deutsch» da parola intera o flessa: «Deutschschweiz» non conta).
 */
const FREIBURG_FOREIGN_RE = new RegExp(
  `${FOREIGN_GEOGRAPHY_RE.source}|${BEFORE}(?:germany|sc\\s+freiburg|bundesliga|bade-w[uü]rtemberg|for[eê]t[\\s-]noire)${AFTER}`,
  'iu',
);
/** «BW» (Baden-Wuerttemberg) solo in maiuscolo. «deutsch»/«deutsche» NON e' un marcatore: e' anche la lingua («Kurse in Deutsch»), «Deutschland» e' il Paese. */
const FREIBURG_FOREIGN_CASE_RE = new RegExp(`${BEFORE}BW${AFTER}`, 'u');
/** «SC Fribourg»: la squadra tedesca in grafia francese. */
const FR_SC_FRIBOURG_RE = new RegExp(`${BEFORE}sc\\s+fribourg${AFTER}`, 'iu');
/**
 * Marcatori del Jura FRANCESE nella frase di «jurassien»: Stati esteri, Francia, Franche-Comté, dipartimento del Jura e capoluoghi.
 */
const JURA_FOREIGN_RE = new RegExp(
  `${FOREIGN_GEOGRAPHY_RE.source}|${BEFORE}(?:france|franche-comt[eé]|d[eé]partement|doubs|lons-le-saunier|dole|champagnole|saint-claude|morez|pontarlier)${AFTER}`,
  'iu',
);
/** Il riferimento che scioglie il demonimo deve nominare il cantone corrispondente. */
const FR_SWISS_ESCAPE_RE = new RegExp(
  `${BEFORE}(?:canton\\s+(?:de\\s+)?fribourg|kanton\\s+freiburg)${AFTER}`,
  'iu',
);
const JU_SWISS_ESCAPE_RE = new RegExp(
  `${BEFORE}(?:canton\\s+(?:du\\s+)?jura|kanton\\s+jura|del[eé]mont|porrentruy|saignel[eé]gier)${AFTER}`,
  'iu',
);
const freiburgForeignMarker = (sentence) => FREIBURG_FOREIGN_RE.test(sentence) || FREIBURG_FOREIGN_CASE_RE.test(sentence);
/** «Neuenburg am Rhein»: la forma intera (parola per parola), non «am Rhein» da solo che e' una locuzione comune («Basel am Rhein»). */
const NEUENBURG_AM_RHEIN_RE = new RegExp(`${BEFORE}neuenburg${SEP}am${SEP}rhein${AFTER}`, 'iu');
const neuenburgForeignMarker = (sentence) => freiburgForeignMarker(sentence) || NEUENBURG_AM_RHEIN_RE.test(sentence);
/** Zug: geografia estera nella frase, e il lessico ferroviario salvo che la menzione sia «Kanton Zug» (il cantone, qualunque contesto ci sia intorno). */
const zugForeignMarker = (sentence, { explicit = false } = {}) => FOREIGN_GEOGRAPHY_RE.test(sentence) || (!explicit && zugTrainContext(sentence));
// «Zug ZG» (sigla) e' il cantone nominato con la sigla: il lessico ferroviario non lo annulla (la geografia estera si').

/** Prefissi che SCIOLGONO l'omonimia: «Kanton Zug», «im Kanton Zug», «canton de Fribourg», «Kantons Zug». */
const ATTACHED_PREP = '(?:(?:de\\s+la|de|du|di|of|von|des)\\s+|d\'\\s*|l\'\\s*)?';
const CANTON_BEFORE_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}-])(?:kantons?|canton(?:e)?)\\s+${ATTACHED_PREP}$`, 'iu');
/** «Stadt/ville de X» da sola non scioglie l'omonimia: vale solo con un secondo segnale dello stesso cantone nella stessa proposizione. */
const CITY_BEFORE_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}-])(?:stadt|gemeinde|ville|commune|citt[àa]|city)\\s+${ATTACHED_PREP}$`, 'iu');
/** Istituzione o club ATTACCATI davanti al nome: «Kantonspolizei Zug», «EV Zug», «Staatsrat Freiburg». */
const ATTACHED_INSTITUTION_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:kantonspolizei|staatsanwaltschaft|kantonalbank|kantonsgericht|obergericht|strafgericht|verwaltungsgericht|kantonsspital|regierungsrat|kantonsrat|staatsrat|grossrat)\s+$/iu;
/**
 * «Stadtrat»/«Gemeinderat» attaccati valgono solo per Zugo («Stadtrat Zug»): per Friburgo/Neuenburg sono organi comunali
 * che esistono identici nell'omonimo tedesco («Gemeinderat Freiburg» e' anche Friburgo in Brisgovia), quindi non provano nulla.
 */
const ATTACHED_MUNICIPAL_BODY_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:stadtrat|gemeinderat)\s+$/iu;
const ATTACHED_CLUB_ZUG_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:ev|fc)\s+$/iu;
const SIGLA_FR_AFTER_RE = /^\s*(?:\(\s*FR\s*\)|FR(?![\p{L}\p{N}]))/u;
const SIGLA_NE_AFTER_RE = /^\s*(?:\(\s*NE\s*\)|NE(?![\p{L}\p{N}]))/u;
const SIGLA_ZG_AFTER_RE = /^\s*(?:\(\s*ZG\s*\)|ZG(?![\p{L}\p{N}]))/u;

/** «Fribourg» (grafia francese del cantone): preposizione francese SENZA articolo subito davanti. */
// Solo preposizioni davvero locative: «et», «ou» e «c'est» coordinano o presentano («Neuchâtel et Fribourg», «C'est Fribourg») e non provano nulla.
const FRENCH_LOCATIVE_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:à|de|d'|du|par|vers|pour|chez|depuis|entre|jusqu'à)\s*$/iu;
/** Verbi istituzionali francesi, elenco chiuso (come `ZUG_INSTITUTIONAL_VERBS` per il tedesco). */
const FR_INSTITUTIONAL_VERBS = [
  'renforce', 'veut', 'lance', 'annonce', 'd[eé]cide', 'propose', 'adopte', 'refuse', 'accepte', 'soutient', 'demande',
  'pr[eé]sente', 'pr[eé]voit', 'ouvre', 'finance', 'investit', 'engage', 'vote', 'augmente', 'baisse', 'invite', 'mise', 'sanctionne',
  'r[eé]compense', 'f[eê]te', 'accueille',
];
const FR_INSTITUTIONAL_VERB_RE = new RegExp(`^\\s+(?:(?:aussi|d[eé]sormais|bient[oô]t|encore|toujours|enfin)\\s+)?(?:${FR_INSTITUTIONAL_VERBS.join('|')})(?![\\p{L}\\p{N}-])`, 'iu');
/** Frase che inizia (o dopo «:»/trattino): il soggetto e' il toponimo. */
const SENTENCE_OR_CLAUSE_START_RE = new RegExp(`(?:^|[.!?…]${CLOSERS}\\s+|\\n|[:–—]\\s+)\\s*$`, 'u');

/**
 * Sostantivi ISTITUZIONALI di un elenco chiuso: la «forma istituzionale» dopo «Zug:»,
 * «Freiburg:», «Fribourg:». Si cercano nelle prime parole dopo il separatore. Solo istituzioni
 * svizzere (cantonali o di comune svizzero): «Polizei», «Gericht», «Budget», «Wahl», «Steuer»,
 * «Regierung», «Stadtrat», «Gemeinde», «police», «tribunal», «impots» sono parole comuni che
 * una cronaca di Friburgo in Brisgovia usa allo stesso modo, quindi da sole non provano nulla
 * (regola (b) del principio di classe).
 */
const INSTITUTION_WORDS_RE = new RegExp(
  `${BEFORE}(?:kantonsrat|regierungsrat|gemeindeversammlung|grossrat|grosser\\s+rat|staatsrat|`
  + 'kantonsparlament|kantonspolizei|kantonsgericht|kantonalbank|kantonsspital|steuerfuss|'
  + 'conseil\\s+d\'[eé]tat|grand\\s+conseil|conseil\\s+communal|police\\s+cantonale|syndic)'
  + `${AFTER}`,
  'iu',
);
/**
 * Istituzioni e temi comuni che per «Zug:» bastano (il solo omonimo, il treno, e' gia' escluso dalla
 * grammatica e dal lessico della frase) ma NON per «Freiburg:»/«Neuenburg:» (l'omonimo tedesco ha le
 * stesse istituzioni: «Freiburg: Polizei sucht Zeugen» e' di Friburgo in Brisgovia).
 */
const ZUG_GENERIC_INSTITUTION_WORDS_RE = new RegExp(
  `${BEFORE}(?:regierung|stadtrat|gemeinderat|gemeinde|parlament|polizei|staatsanwaltschaft|gericht|obergericht|budget|steuern|steuer|abstimmung|wahlen|wahl)${AFTER}`,
  'iu',
);
function institutionalAfterSeparator(rest, { generic = false } = {}) {
  // Solo la frase del titolo dopo il separatore: il lead e' un'altra frase (`joinHeadlineAndLead`) e un'istituzione
  // del lead non puo' dare il legame a «Zug:» mentre il suo marcatore estero resta fuori dalla menzione.
  const clause = rest.split(new RegExp(`[.!?…]${CLOSERS}(?:\\s|$)|[;\\n]`, 'u'))[0];
  const head = clause.split(/\s+/u).filter(Boolean).slice(0, 5).join(' ');
  return INSTITUTION_WORDS_RE.test(head) || (generic && ZUG_GENERIC_INSTITUTION_WORDS_RE.test(head))
    || ZUG_INSTITUTIONAL_VERB_RE.test(` ${head}`) || FR_INSTITUTIONAL_VERB_RE.test(` ${head}`);
}
const institutionalVerbAfter = (after) => ZUG_INSTITUTIONAL_VERB_RE.test(after) || FR_INSTITUTIONAL_VERB_RE.test(after);

/** «Freiburger» + un sostantivo ISTITUZIONALE di un elenco chiuso: il demonimo e' attaccato a un'istituzione cantonale. */
const FREIBURGER_INSTITUTION_RE = /^\s+(?:kanton|kantons(?:rat|regierung|parlament|polizei|bank|gericht|spital|schule)|kantonalbank|staatsrat|grossrat|grosser\s+rat|regierungsrat|nachrichten)(?![\p{L}\p{N}])/iu;

/** Secondo segnale di Zugo (stessa proposizione): lago, monte, club, istituzione attaccata, sigla, comune. */
const zugSecondSignal = (clause) => ZUG_SIGNAL_RE.test(clause) || ZUG_SIGLA_RE.test(clause)
  || ZUG_COMMUNE_RE.test(clause) || commonWordToponymAttested(clause, ZUG_COMMON_WORD_COMMUNE_RE);
/** Secondo segnale di Friburgo (stessa proposizione): comuni, distretti, club e testate; MAI il nome del cantone stesso. */
const freiburgSecondSignal = (clause) => FRIBOURG_SECOND_SIGNAL_RE.test(clause)
  || commonWordToponymAttested(clause, FRIBOURG_COMMON_WORD_SIGNAL_RE);

/**
 * Il LEGAME POSITIVO di una menzione di «Zug» (elenco chiuso), o `null`. Primo, la grammatica
 * del treno (articolo davanti, verbo di moto dietro, testo dopo «Zug:» da disservizio) esclude
 * la menzione. Poi:
 *   - disambiguatore ATTACCATO: «Kanton Zug», «Zug ZG»/«Zug (ZG)», «Kantonspolizei Zug», «EV Zug»;
 *   - «Stadt Zug» solo con un secondo segnale di Zugo nella STESSA proposizione;
 *   - forma LOCATIVA istituzionale: preposizione senza articolo («in/nach/aus/bei/um/ab/für
 *     Zug»), «Zug» a inizio frase + verbo istituzionale, apposizione dopo virgola, e «Zug:»
 *     / «Zug –» a inizio titolo SOLO con un segnale di Zugo nella proposizione o con una
 *     forma istituzionale subito dopo il separatore (mai una scorciatoia).
 * Il testo in ingresso conserva il confine fra titolo e lead (`joinHeadlineAndLead`: il titolo e'
 * una frase a se'), quindi `..., Zug` a fine titolo e' un'apposizione anche con il lead dopo.
 */
function zugLink(text, index, term) {
  const length = term.length;
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  // Una preposizione senza articolo («in Zug») prova il locativo della citta'; i verbi
  // omografi del treno («hält», «steht»...) non devono cancellare questo legame positivo.
  const loc = ZUG_LOCATIVE_BEFORE_RE.exec(before);
  if (loc && !(/^um\s*$/iu.test(loc[0].trim()) && ZUG_UM_BEFORE_RE.test(before))) return 'locative';
  if (zugGrammarIsTrain(text, index, length)) return null;
  if (CANTON_BEFORE_RE.test(before) || SIGLA_ZG_AFTER_RE.test(after) || ATTACHED_INSTITUTION_BEFORE_RE.test(before) || ATTACHED_MUNICIPAL_BODY_BEFORE_RE.test(before)
    || ATTACHED_CLUB_ZUG_BEFORE_RE.test(before)) return 'attached';
  const clause = localContext(text, index, index + length, POSITIVE_WORDS, ZUG_CLAUSE_BREAK_RE);
  if (CITY_BEFORE_RE.test(before)) return zugSecondSignal(clause) ? 'city+signal' : null;
  if (SENTENCE_OR_CLAUSE_START_RE.test(before) && ZUG_INSTITUTIONAL_VERB_RE.test(after)) return 'locative';
  if (before.trim() === '' && ZUG_TITLE_START_RE.test(after)) {
    return zugSecondSignal(clause) || institutionalAfterSeparator(after.replace(ZUG_TITLE_SEPARATOR_RE, ''), { generic: true }) ? 'title-prefix' : null;
  }
  if (/,\s*$/u.test(before) && ZUG_APPOSITION_RE.test(after)) return 'locative';
  return null;
}

/**
 * Il LEGAME POSITIVO di una menzione di «Freiburg»/«Freiburger»/«Fribourg»/«Friburgo» (o, con la
 * stessa struttura, «Neuenburg»): disambiguatore ATTACCATO («Kanton Freiburg», «canton de
 * Fribourg», «Freiburg FR»/«(FR)», «Staatsrat Freiburg», «Freiburger Staatsrat», «Fribourg-
 * Gottéron»), «Stadt X» con un secondo segnale dello stesso cantone nella STESSA proposizione, o
 * forma istituzionale («Freiburg: Grosser Rat beschliesst…», «Fribourg: le Conseil d'Etat…», un
 * verbo istituzionale a inizio frase). Solo per la grafia FRANCESE («Fribourg», il cui omonimo
 * tedesco si scrive «Fribourg-en-Brisgau» e porta il marcatore Brisgau) bastano anche una
 * preposizione francese senza articolo («à/de/par Fribourg») o un verbo istituzionale. Il
 * tedesco «in Freiburg» NON lo e': e' anche la Germania.
 */
function namedToponymLink(text, index, term, { siglaAfter, secondSignal, french }) {
  const length = term.length;
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  if (/^freiburger$/iu.test(term)) return FREIBURGER_INSTITUTION_RE.test(after) ? 'attached' : null;
  if (/gott[eé]ron$/iu.test(term)) return 'attached';
  if (CANTON_BEFORE_RE.test(before) || siglaAfter.test(after) || ATTACHED_INSTITUTION_BEFORE_RE.test(before)) return 'attached';
  const clause = localContext(text, index, index + length, POSITIVE_WORDS, ZUG_CLAUSE_BREAK_RE);
  if (CITY_BEFORE_RE.test(before)) return secondSignal(clause) ? 'city+signal' : null;
  // Il verbo istituzionale a inizio frase NON basta per «Freiburg»/«Friburgo»: «Freiburg plant neue Wohnungen» e' anche Friburgo
  // in Brisgovia (come «Freiburg: Polizei…», niente prefisso cantonale ne' sigla ne' segnale specifico = nessun legame).
  // Resta valido per «Fribourg» (grafia francese, omonimo con marcatore Brisgau) e per «Neuenburg» (omonimo «am Rhein» gia' marcatore estero).
  if (SENTENCE_OR_CLAUSE_START_RE.test(before) && !/^(?:freiburg|friburgo)$/iu.test(term) && institutionalVerbAfter(after)) return 'locative';
  if (before.trim() === '' && ZUG_TITLE_START_RE.test(after)) {
    // La grafia francese «Fribourg:» a inizio titolo e' lo stile di cronaca della stampa romanda e non ha l'omonimo ferroviario di «Zug:».
    const frenchTitle = french && /^fribourg$/iu.test(term);
    return frenchTitle || secondSignal(clause) || institutionalAfterSeparator(after.replace(ZUG_TITLE_SEPARATOR_RE, '')) ? 'title-prefix' : null;
  }
  if (french && /^fribourg$/iu.test(term) && FRENCH_LOCATIVE_BEFORE_RE.test(before)) return 'locative';
  return null;
}

/**
 * I toponimi AMBIGUI, una voce per nome (chiave minuscola):
 *   - `mention`: il nome come appare nel testo (iniziale maiuscola obbligatoria);
 *   - `foreign`: i marcatori esteri della frase della menzione (`explicit`: se la menzione ha la sigla, il lessico ferroviario non conta);
 *   - `explicit`: (opzionale) la menzione e' nominata con la sigla del cantone («Zug ZG»). La forma «Kanton/canton/cantone + nome»
 *     e' invece una forma cantonale ESPLICITA per ogni toponimo ambiguo: `mentionIsForeign` non la giudica mai estera;
 *   - `link`: il legame positivo di UNA menzione.
 */
const AMBIGUOUS_TOPONYMS = Object.freeze({
  zug: {
    mention: /(?<![\p{L}\p{N}-])Zug(?![\p{L}\p{N}-])/giu,
    // Le forme da MASCHERARE (`maskForeignToponymMentions`) non escludono il trattino: «Fribourg-en-Brisgau» e' una menzione.
    maskForm: /(?<![\p{L}\p{N}])Zug(?![\p{L}\p{N}])/giu,
    foreign: zugForeignMarker,
    // «Zug ZG»: la sigla del cantone, qualunque contesto ferroviario ci sia intorno («Kanton Zug» e' esente da ogni marcatore: `mentionIsForeign`).
    explicit: (text, index, length) => SIGLA_ZG_AFTER_RE.test(text.slice(index + length)),
    link: zugLink,
  },
  freiburg: {
    mention: /(?<![\p{L}\p{N}-])(?:Fribourg-Gott[eé]ron|Freiburger|Freiburg|Fribourg|Friburgo)(?![\p{L}\p{N}-])/giu,
    maskForm: /(?<![\p{L}\p{N}])(?:Freiburger|Freiburg|Fribourg|Friburgo)(?!(?:[\p{L}\p{N}]|-[Gg]ott[eé]ron))/giu,
    foreign: freiburgForeignMarker,
    swissReference: (text, index, length) => /^Fribourg-Gott[eé]ron$/iu.test(text.slice(index, index + length)),
    link: (text, index, term) => namedToponymLink(text, index, term, { siglaAfter: SIGLA_FR_AFTER_RE, secondSignal: freiburgSecondSignal, french: true }),
  },
  neuenburg: {
    mention: /(?<![\p{L}\p{N}-])Neuenburg(?![\p{L}\p{N}-])/giu,
    maskForm: /(?<![\p{L}\p{N}])Neuenburg(?![\p{L}\p{N}])/giu,
    foreign: neuenburgForeignMarker,
    link: (text, index, term) => namedToponymLink(text, index, term, { siglaAfter: SIGLA_NE_AFTER_RE, secondSignal: () => false, french: false }),
  },
});

/**
 * Controllo di COERENZA della configurazione, eseguito all'import (e testabile con una
 * configurazione inventata): ogni chiave di `ambiguous` e ogni `guard` di un gruppo deve avere
 * la sua voce in `ambiguousToponyms` (con `mention`, `maskForm`, `foreign` e `link`), altrimenti
 * il gruppo ricadrebbe in silenzio su «nessuna ancora» o fallirebbe solo alla prima notizia.
 * Lancia con un messaggio che nomina il gruppo e la chiave.
 *
 * @param {Record<string, { ambiguous?: string[], guard?: string }>} defs
 * @param {Record<string, object>} ambiguousToponyms
 */
export function validateAnchorConfig(defs, ambiguousToponyms) {
  const known = new Set(Object.keys(ambiguousToponyms));
  for (const [code, def] of Object.entries(defs)) {
    for (const key of def.ambiguous || []) {
      if (!known.has(key)) throw new Error(`canton-news-anchor: DEFS.${code}.ambiguous nomina «${key}», che non ha una voce in AMBIGUOUS_TOPONYMS`);
    }
    if (def.guard && !known.has(def.guard)) {
      throw new Error(`canton-news-anchor: DEFS.${code}.guard nomina «${def.guard}», che non ha una voce in AMBIGUOUS_TOPONYMS`);
    }
  }
  for (const [key, spec] of Object.entries(ambiguousToponyms)) {
    for (const field of ['mention', 'maskForm']) {
      if (!(spec?.[field] instanceof RegExp)) throw new Error(`canton-news-anchor: AMBIGUOUS_TOPONYMS.${key}.${field} non e' una regex`);
    }
    for (const field of ['foreign', 'link']) {
      if (typeof spec?.[field] !== 'function') throw new Error(`canton-news-anchor: AMBIGUOUS_TOPONYMS.${key}.${field} non e' una funzione`);
    }
  }
}
validateAnchorConfig(DEFS, AMBIGUOUS_TOPONYMS);

/**
 * La FRASE di `text` che contiene `[start, end)`: dal confine di frase precedente a quello seguente
 * (`.`/`!`/`?`/`…`/`;` seguiti da spazio, o a capo). E' la finestra dichiarata dei marcatori esteri
 * (regola (c) del principio di classe): un marcatore in un'altra frase, o nel lead quando la
 * menzione e' nel titolo, non la riguarda.
 */
function sentenceAround(text, start, end) {
  const left = text.slice(0, start).split(ZUG_CLAUSE_BREAK_RE).pop();
  const right = text.slice(end).split(ZUG_CLAUSE_BREAK_RE)[0];
  return `${left}${text.slice(start, end)}${right}`;
}

/**
 * Titolo e lead in UN testo che conserva il confine fra i due: il titolo e' una frase a se', quindi
 * un marcatore nel lead non giudica un'occorrenza del titolo e `..., Zug` a fine titolo e' un'apposizione.
 * E' l'UNICA funzione di unione e va usata da ogni chiamante del matcher (oggi `scanNewsSources` in
 * `create-article.mjs`, via `SECTION_PROFILE.anchors`). Senza lead restituisce il titolo.
 *
 * @param {string} headline
 * @param {string} [lead]
 * @returns {string}
 */
export function joinHeadlineAndLead(headline, lead) {
  const h = String(headline ?? '').trim();
  const l = String(lead ?? '').trim();
  if (!l) return h;
  if (!h) return l;
  return new RegExp(`[.!?…]${CLOSERS}$`, 'u').test(h) ? `${h} ${l}` : `${h}. ${l}`;
}

/**
 * UNICA funzione per ogni toponimo AMBIGUO (un omonimo estero o una parola comune): «Zug»,
 * «Freiburg»/«Fribourg», «Neuenburg». Una menzione vale come ancora cantonale solo con un LEGAME
 * POSITIVO non ambiguo (`zugLink`, `namedToponymLink`: disambiguatore attaccato, forma locativa o
 * istituzionale di un elenco chiuso) E senza alcun MARCATORE ESTERO nella STESSA FRASE della
 * menzione (`sentenceAround`). Il giudizio e' per occorrenza: un marcatore di un'altra frase non
 * la annulla, e un'occorrenza in una frase estera non ne annulla un'altra. La co-presenza di un
 * segnale nella stessa finestra di parole non basta, e il prefisso «Zug:» non e' una scorciatoia.
 *
 * @param {string} text titolo e sommario uniti da `joinHeadlineAndLead`
 * @param {string} toponym `zug`, `freiburg` (anche Fribourg, Friburgo) o `neuenburg`
 * @returns {{ term: string, kind: string } | null} la menzione ancorata e il tipo di legame
 */
export function ambiguousToponymAnchor(text, toponym) {
  const prepared = prepare(text);
  return ambiguousAnchorIn(prepared, prepared, toponym);
}

/** Il toponimo ambiguo `toponym` o un errore: lo stesso controllo di coerenza vale per ogni percorso. */
const ambiguousSpec = (toponym) => AMBIGUOUS_TOPONYMS[String(toponym || '').toLowerCase()];
/** Codice automobilistico/ISO del Paese estero subito dopo la menzione: `(DE)`, `(D)`, `(AT)`. Solo in maiuscolo. */
const FOREIGN_COUNTRY_SUFFIX_AFTER_RE = /^\s*\(\s*(?:DE|D|AT)\s*\)/u;
/** `true` se la menzione in `[index, index+length)` di `text` e' giudicata ESTERA dalla sua frase. */
function mentionIsForeign(spec, text, index, length) {
  // «Fribourg-Gottéron» e' il nome proprio del club ticinese romando: SC Freiburg nella stessa
  // frase e' l'avversario tedesco, non una prova che il composto indichi Friburgo in Brisgovia.
  if (spec.swissReference?.(text, index, length)) return false;
  // Il codice del Paese attaccato alla menzione («Neuenburg (DE)», «Stadt Freiburg (D)»): e' l'omonimo estero, anche se
  // la frase non ha altri marcatori. Solo come SUFFISSO della menzione (non in qualunque punto della frase): «Freiburg (FR)»
  // e' il cantone, e un «(DE)» di un'altra menzione della stessa frase non la riguarda.
  if (FOREIGN_COUNTRY_SUFFIX_AFTER_RE.test(text.slice(index + length))) return true;
  // Una forma cantonale ESPLICITA («Kanton Zug», «canton de Fribourg», «Kanton Neuenburg», «cantone di X») non e' ambigua:
  // e' sempre l'ancora del suo cantone e nessun marcatore, estero o ferroviario, la annulla.
  if (CANTON_BEFORE_RE.test(text.slice(0, index))) return false;
  const explicit = Boolean(spec.explicit?.(text, index, length));
  return spec.foreign(sentenceAround(text, index, index + length), { explicit });
}

/**
 * `markers` e' il testo con le forme estere intatte (la frase dei marcatori si legge li'), `mentions` quello
 * in cui cercare le menzioni (le forme degli `strip` sostituite da spazi della stessa lunghezza: gli indici coincidono).
 */
function ambiguousAnchorIn(markers, mentions, toponym) {
  const spec = ambiguousSpec(toponym);
  if (!spec || !mentions.trim()) return null;
  for (const m of mentions.matchAll(spec.mention)) {
    if (!/^\p{Lu}/u.test(m[0])) continue;
    const kind = spec.link(mentions, m.index, m[0]);
    if (kind && !mentionIsForeign(spec, markers, m.index, m[0].length)) return { term: m[0], kind };
  }
  return null;
}

/** Il treno e' un marcatore estero anche per «Zuger Zug»: «Zug» in una frase ferroviaria non e' il cantone. */
function zugIsTrain(markers, text, index, length, opts) {
  return zugGrammarIsTrain(text, index, length, opts) || zugTrainContext(sentenceAround(markers, index, index + length));
}

// ── Compilazione ─────────────────────────────────────────────────────────────

function compile(source, { caseSensitive = false, prefix = '' } = {}) {
  return new RegExp(`${BEFORE}${prefix}(?:${source})${AFTER}`, caseSensitive ? 'u' : 'iu');
}

const COMPILED = new Map(Object.entries(DEFS).map(([code, def]) => {
  const terms = [];
  const add = (sources, kind, opts = {}) => {
    for (const source of sources || []) terms.push({ kind, guarded: Boolean(opts.guarded), re: compile(source, opts) });
  };
  // Genitivo tedesco («Luzerns Stadtrat», «Solothurns Grundwasser»).
  add((def.names || []).map((source) => `${source}s?`), 'name');
  // I comuni con la sigla sono ambigui quanto il toponimo del cantone: li annullano gli stessi marcatori esteri.
  add(def.caseSensitive, 'name', { caseSensitive: true, guarded: Boolean(def.guard) });
  add(def.demonyms, 'demonym');
  // Demonimi con un omonimo estero: il marcatore vale solo senza una prova esplicita dello stesso cantone.
  for (const source of def.guardedDemonyms?.sources || []) terms.push({
    kind: 'demonym',
    guarded: false,
    demonymForeign: def.guardedDemonyms.foreign,
    demonymSwissReference: def.guardedDemonyms.swissReference,
    re: compile(source),
  });
  for (const source of def.formal || []) terms.push({ kind: 'formal', guarded: false, re: compile(source, { prefix: FORMAL_PREFIX }) });
  const strip = (def.strip || []).map((source) => new RegExp(`${BEFORE}(?:${withSep(source)})${AFTER}`, 'giu'));
  return [code, Object.freeze({ terms, strip, ambiguous: Object.freeze([...(def.ambiguous || [])]), guard: def.guard || null })];
}));

/** `true` se la frase del demonimo ha un marcatore estero e nessun riferimento esplicito allo stesso cantone. */
function demonymIsForeign(term, text, index, length) {
  const sentence = sentenceAround(text, index, index + length);
  return term.demonymForeign(sentence) && !term.demonymSwissReference(sentence);
}

/** La definizione compilata del gruppo `code`, o un errore esplicito: un codice sconosciuto non diventa «nessuna ancora» in silenzio. */
function compiledDef(code, caller) {
  const def = COMPILED.get(String(code ?? '').toUpperCase());
  if (!def) {
    throw new Error(`canton-news-anchor: ${caller}: codice di gruppo «${code ?? ''}» assente da DEFS (gruppi noti: ${CANTON_NEWS_ANCHOR_CODES.join(', ')})`);
  }
  return def;
}

/** Normalizza (NFC, apostrofi tipografici, trattini Unicode) cio' che il testo puo' avere in forma diversa. */
function prepare(text) {
  return String(text ?? '').normalize('NFC')
    .replace(/[’‘`´]/gu, '\'')
    // Trattini Unicode (U+2010-U+2015) e segno meno (U+2212) → '-': i pattern
    // con un trattino letterale («fribourg-en-brisgau») non li vedrebbero.
    .replace(/[\u2010-\u2015\u2212]/gu, '-');
}

/** `text` con ogni occorrenza di `re` sostituita da spazi della stessa lunghezza (gli indici non cambiano). */
const blank = (text, re) => text.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `g${re.flags}`), (m) => ' '.repeat(m.length));

/**
 * La prima prova che `text` nomina il cantone `code` (gruppo URL: «ZG»,
 * «APPENZELLO», «BASILEA»…), o `null`. `kind` e' `name`, `demonym` o `formal`
 * («Kanton X», «Stadt X», «canton de X»); `ambiguous-<legame>` per un toponimo AMBIGUO
 * giudicato da `ambiguousToponymAnchor` (`attached`, `city+signal`, `locative`, `title-prefix`).
 *
 * Un `code` che non e' una chiave di `DEFS` (assente, vuoto, sconosciuto) e' un errore di
 * configurazione del chiamante, non «nessuna ancora»: lancia, nominando il codice. I
 * chiamanti di oggi passano `cantonSectionConfig(section).canton`, uno dei 24 gruppi URL
 * (`buildCantonProfile`, test dei profili di tutti i cantoni).
 *
 * @param {string} code
 * @param {string} text titolo e sommario uniti da `joinHeadlineAndLead` (il titolo e' una frase a se')
 * @returns {{ term: string, kind: string } | null}
 * @throws {Error} se `code` non e' un gruppo di `DEFS`
 */
export function findCantonNewsAnchor(code, text) {
  const def = compiledDef(code, 'findCantonNewsAnchor');
  const prepared = prepare(text);
  if (!prepared.trim()) return null;
  // Le forme tolte dagli `strip` diventano spazi della STESSA lunghezza: gli indici di `hay` e di `prepared` coincidono.
  let hay = prepared;
  for (const re of def.strip) hay = blank(hay, re);
  // «Zuger Zug»: se vale una guardia del treno e' il treno, non il cantone.
  if (String(code).toUpperCase() === 'ZG') {
    // Stesse guardie di «Zug» nudo (`zugIsTrain`): grammatica del treno e lessico ferroviario della FRASE.
    hay = hay.replace(/(?<![\p{L}\p{N}-])Zuger\s+Zug(?![\p{L}\p{N}-])/giu, (m, off) => (
      zugIsTrain(prepared, hay, off + m.length - 3, 3, { demonym: true, headStart: off }) ? ' '.repeat(m.length) : m
    ));
    // «Zuger Zugfahrt», «Zuger Zugverbindung»: il demonimo e' attaccato a una parola ferroviaria, quindi e' il treno.
    // «Zuger Regierung» (anche con una «Zugverbindung» altrove nella frase) resta un'ancora: conta solo la parola subito dopo.
    hay = hay.replace(/(?<![\p{L}\p{N}-])Zuger(?:in|innen|n|s)?(?=\s+(\p{L}[\p{L}\p{N}-]*))/giu, (m, next, off) => (
      zugTrainContext(next) ? ' '.repeat(m.length) : m
    ));
  }
  for (const term of def.terms) {
    if (term.demonymForeign) {
      for (const m of hay.matchAll(new RegExp(term.re.source, `g${term.re.flags.replace('g', '')}`))) {
        if (!demonymIsForeign(term, prepared, m.index, m[0].length)) return { term: m[0], kind: term.kind };
      }
      continue;
    }
    if (!term.guarded) {
      const m = term.re.exec(hay);
      if (m) return { term: m[0], kind: term.kind };
      continue;
    }
    // Comune con la sigla («Cham ZG»): ambiguo quanto il toponimo del cantone, lo annullano i marcatori esteri della sua frase.
    const guard = AMBIGUOUS_TOPONYMS[def.guard];
    for (const m of hay.matchAll(new RegExp(term.re.source, `g${term.re.flags.replace('g', '')}`))) {
      if (!mentionIsForeign(guard, prepared, m.index, m[0].length)) return { term: m[0], kind: term.kind };
    }
  }
  // Toponimi ambigui: legame positivo e nessun marcatore estero nella frase della menzione.
  for (const toponym of def.ambiguous) {
    const found = ambiguousAnchorIn(prepared, hay, toponym);
    if (found) return { term: found.term, kind: `ambiguous-${found.kind}` };
  }
  return null;
}

/** `true` se il titolo/sommario nomina il cantone `code` in tedesco o francese. */
export function hasCantonNewsAnchor(code, text) {
  return findCantonNewsAnchor(code, text) !== null;
}

/**
 * Il testo di `text` SENZA le menzioni che questa ancora giudica ESTERE: guardia dello scan
 * (`buildCantonProfile(...).anchors`) per i percorsi LEGACY. Il gate composito
 * (`hasSourceGroundedLocalEvidence`, che si appoggia a `isInCantonArea`) tratta «Neuenburg» come
 * nome senza guardia e accetta «Stadt» come contesto cantonale: «Neuenburg am Rhein» e «Stadt
 * Freiburg im Breisgau» ancorerebbero comunque. Quando il matcher nuovo esclude un'OCCORRENZA di un
 * toponimo ambiguo del gruppo per un marcatore estero della SUA frase (Breisgau, Deutschland,
 * lessico ferroviario di «Zug»…), o toglie una forma estera con i suoi `strip` («Freiburg i. Br.»,
 * «Neuenburg am Rhein», «Basel III»), quell'esclusione e' DEFINITIVA per QUELL'occorrenza (e, per i
 * gruppi con `guard`, dei comuni con la sigla) in tutti i percorsi dello scan: la forma si
 * sostituisce con spazi della stessa lunghezza. Un'occorrenza in un'altra frase, senza marcatore,
 * resta. Il percorso legacy puo' ancora far passare la notizia, ma solo con una prova INDIPENDENTE (un
 * altro toponimo, un'istituzione, i frontalieri, il filtro della fonte). Se nulla va mascherato torna
 * `text` identico (nemmeno normalizzato). Il classifier condiviso (`isInCantonArea`, registro, hub)
 * non e' toccato.
 *
 * @param {string} code gruppo URL (una chiave di `DEFS`)
 * @param {string} text
 * @returns {string}
 * @throws {Error} se `code` non e' un gruppo di `DEFS`
 */
export function maskForeignToponymMentions(code, text) {
  const def = compiledDef(code, 'maskForeignToponymMentions');
  const original = String(text ?? '');
  const prepared = prepare(original);
  if (!prepared.trim()) return original;
  // Gli intervalli si cercano tutti su `prepared` (le frasi dei marcatori si leggono li', intatte) e si sostituiscono alla fine con uno spazio.
  const ranges = [];
  const maskWhere = (re, isForeign = () => true) => {
    for (const m of prepared.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `g${re.flags}`))) {
      if (isForeign(m.index, m[0].length)) ranges.push([m.index, m.index + m[0].length]);
    }
  };
  // Le forme che `findCantonNewsAnchor` toglie prima di cercare («Neuenburg am Rhein», «Freiburg im/i. Br.», «Fribourg-en-Brisgau»).
  for (const re of def.strip) maskWhere(re);
  for (const toponym of def.ambiguous) {
    const spec = AMBIGUOUS_TOPONYMS[toponym];
    maskWhere(spec.maskForm, (index, length) => mentionIsForeign(spec, prepared, index, length));
  }
  // I comuni con la sigla («Cham ZG») sono ambigui quanto il toponimo del cantone: li annullano gli stessi marcatori della loro frase.
  if (def.guard) {
    const guard = AMBIGUOUS_TOPONYMS[def.guard];
    for (const term of def.terms) {
      if (term.guarded) maskWhere(term.re, (index, length) => mentionIsForeign(guard, prepared, index, length));
    }
  }
  // I demonimi con omonimo estero («fribourgeois» di SC Freiburg, «jurassien» del Jura francese) si tolgono dove la loro frase e' estera.
  for (const term of def.terms) {
    if (term.demonymForeign) maskWhere(term.re, (index, length) => demonymIsForeign(term, prepared, index, length));
  }
  if (ranges.length === 0) return original;
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let masked = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (end <= cursor) continue;
    masked += `${prepared.slice(cursor, Math.max(cursor, start))} `;
    cursor = end;
  }
  return masked + prepared.slice(cursor);
}
