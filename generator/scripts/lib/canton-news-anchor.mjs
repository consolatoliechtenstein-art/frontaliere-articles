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
 * ## Toponimi ambigui: una sola funzione, `ambiguousToponymAnchor` (precisione prima del richiamo)
 *
 * Un toponimo AMBIGUO (un omonimo estero o una parola comune: «Zug», «Freiburg»/
 * «Freiburger»/«Fribourg», «Neuenburg») vale come ancora SOLO con un LEGAME POSITIVO non
 * ambiguo E senza alcun MARCATORE ESTERO in tutto il testo considerato (titolo e sommario).
 * La co-presenza di un segnale nella stessa finestra di parole NON basta. Ogni percorso
 * (Zug, Freiburg/Fribourg, Neuenburg) passa dalla stessa funzione; nessun percorso ha una
 * guardia propria o una scorciatoia (nemmeno «Zug:» a inizio titolo).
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
 *         senza articolo («à/de/par Fribourg») e «Fribourg:» a inizio titolo.
 *   - MARCATORI ESTERI, elenco chiuso, su TUTTO il testo (un solo marcatore annulla l'ancora,
 *     anche con il legame piu' forte):
 *       · Zug: il lessico ferroviario (SBB, Bahn, Gleis, Fahrplan, «Unfall con treno»…) e gli
 *         Stati e Laender esteri (Bayern, Bavière, Österreich, Italien, Deutschland…);
 *       · Freiburg/Fribourg e Neuenburg: Breisgau, Baden-Württemberg, SC Freiburg,
 *         Deutschland, deutsch*, Germany, Allemagne, BW, Südbaden, Schwarzwald, Bundesliga e gli
 *         Stati esteri; per Neuenburg anche «am Rhein».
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
 *     dietro («Zug entgleist», «Zug nach Basel»), e il lessico ferroviario in
 *     QUALUNQUE punto del testo annulla l'ancora («Kanton Zug» compreso);
 *   - «Bern»/«Berne» nudi e «Bundesbern» sono la politica federale: contano
 *     solo «Kanton/Stadt Bern», «canton de Berne», «Berner», «bernois»; il
 *     «Berner Sennenhund» e la «Berner Konvention» sono cancellati;
 *   - «Jura» nudo e' il massiccio francese, il verbo («giura») o il Jura
 *     bernese: conta solo «Kanton Jura»/«canton du Jura» o «jurassien»; «arc
 *     jurassien» e «chaîne jurassienne» non sono il cantone;
 *   - «Freiburg» nudo e' anche Friburgo in Brisgovia (Germania): conta solo con un
 *     legame positivo («Kanton Freiburg», «canton de Fribourg», «Freiburger» +
 *     sostantivo istituzionale, «Freiburg:» + forma istituzionale) e nessun
 *     marcatore estero (Breisgau, Baden-Württemberg, Schwarzwald, Bundesliga…) in
 *     tutto il testo: nemmeno un riferimento esplicito al cantone lo scavalca;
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
 * esclude un'occorrenza di un toponimo ambiguo come estera (marcatore estero sul testo intero o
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
 * omonimo in un altro cantone (Schmitten GR, Broye VD, Marly, Cressier) esclusi.
 */
const FRIBOURG_SECOND_SIGNAL_RE = new RegExp(
  `${BEFORE}(?:freiburger\\s+nachrichten|sensebezirk|sensler|saanebezirk|greyerz(?:bezirk)?|veveyse|`
  + 'murten|morat|d[uü]dingen|romont|estavayer(?:-le-lac)?|t[aä]fers|kerzers|plaffeien|villars-sur-gl[aâ]ne|'
  + 'givisiez|granges-paccot|ch[aâ]tel-saint-denis|courtepin|w[uü]nnewil|b[oö]singen|gurmels|ueberstorf|'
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
const TOPONYM_LOCATIVE_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:in|bei|nach|aus|von|um|bis|ab|à|de|vers|en|(?:de|dans|en)\s+la)\s+$/iu;
const TOPONYM_SIGLA_AFTER_RE = /^\s*(?:\(\s*(?:ZG|FR)\s*\)|(?:ZG|FR)(?![\p{L}\p{N}]))/u;
function commonWordToponymAttested(clause, re) {
  for (const m of clause.matchAll(new RegExp(re.source, 'giu'))) {
    const end = m.index + m[0].length;
    if (!/^\p{Lu}/u.test(m[0]) || clause[end] === '-') continue;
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
  `${BEFORE}(?:bayern|bayerisch\\p{L}*|bavi[eè]re|oberpfalz|landkreis|deutschland\\p{L}*|allemagne|`
  + 'baden-w[uü]rttemberg|[oö]sterreich\\p{L}*|oesterreich\\p{L}*|autriche|'
  + 'vorarlberg\\p{L}*|\\p{L}*tirol\\p{L}*|frankreich|elsass|alsace|haute-savoie|italien|italia|italie|lombardei|lombardia|'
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
 *     `ambiguousToponymAnchor` (legame positivo e nessun marcatore estero sul testo
 *     intero): «Zug», «Freiburg»/«Freiburger»/«Fribourg», «Neuenburg»;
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
      'berner\\s+sennenhund\\w*',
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
    demonyms: [`fribourgeois${FR_END}`],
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
      'genfer\\s+(?:konvention(?:en)?|abkommen|fl[uü]chtlingskonvention|protokoll\\w*|gespr[aä]che|verhandlungen|atomgespr[aä]che)',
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
    demonyms: [`jurassien(?:ne)?s?`, `jurassier${DE_END}`],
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
    names: ['zug(?:er)?(?:land|berg)', 'zoug'],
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
 * Lessico ferroviario: nel contesto della menzione, «Zug» non e' il cantone se
 * non e' qualificato. Prefissi di parola (le desinenze e i composti seguono):
 * «Fernverkehr», «Regionalverkehrs-», «Zugverbindung», «Taktfahrplan».
 * «Verkehr» da solo NON e' ferroviario: «Verkehr in Zug», «Zug: Verkehrschaos
 * nach Unfall» sono notizie di Zugo.
 */
const ZUG_TRAIN_STEMS = [
  // rete, materiale rotabile, personale (le desinenze e i composti seguono).
  // «bahn» da solo e' un'alternativa esatta nella regex: come prefisso generico
  // matchava anche «bahnbrechend». Qui restano solo composti ferroviari riconoscibili.
  'bahnhof', 'bahngleis', 'bahn[üu]berg[aä]ng', 'bahnlinie', 'bahnverkehr',
  'eisenbahn', 'gleis', 'lokf[uü]hrer', 'zugf[uü]hrer', 'zugbegleit', 'lokomotiv', 'triebwagen',
  'doppelstock', 'perron', 'schiene', 'fahrleitung', 'intercity', 'interregio', 'eurocity', 'railjet',
  'wag(?:g)?on', 'bahnsteig', 'weichenst[oö]rung',
  'regio-?express', 'schnellzug', 'regionalzug', 'fernzug', 'nachtzug', 'g[uü]terzug', 'personenzug',
  'pendlerzug', 'sonderzug', 'entgleis', 'versp[aä]t', 'fahrg[aä]st', 'passagier', 'reisende',
  // servizio ferroviario
  '(?:fern|regional|nah|g[uü]ter|personen|schienen|zugs?)verkehr', 'zugs?verbindung', 'zugausfall',
  'zugfahrt', 'zugreise', 'zugstrecke', 'zugpersonal', 'zugungl[uü]ck', 'zugticket', 'zugbillett',
  'zugkomposition', 'zugsicherung', 'zugh[aä]ufigkeit', 'taktfahrplan', 'halbstundentakt', 'viertelstundentakt',
  'stundentakt', 'direktverbindung', 'ersatzbus', 'fahrplan', 'abfahrt', 'ankunft', 'haltezeit', 'fahrzeit',
  // francese
  'ferroviaire', 'voyageurs', 'd[eé]raill',
];
/** Parole e sigle brevi: solo intere (o con un composto a trattino, «SBB-Fahrplan»): «Lokale», «Trainer» no. */
const ZUG_TRAIN_WORDS = ['sbb', 'bls', 'zb', 'sob', 'rhb', 'ice', 'tgv', 's-bahn', 'lok', 'train', 'trains', 'cff', 'gare', 'gares'];
/** Orari e ritardi: «später»/«hält»/«kommt» generici NO («Entscheid kommt später»), con quantita' o moto («kommt ... an», «20 Minuten später») si'. */
const ZUG_TRAIN_PHRASES_RE = new RegExp(
  `${BEFORE}(?:\\d+\\s*(?:minuten|min\\.?|stunden|std\\.?)\\s+(?:sp[aä]ter|versp[aä]tung|verz[oö]gerung)|`
  + 'f[aä]llt\\s+aus|steht\\s+still|'
  + '(?:kommt|trifft|f[aä]hrt|h[aä]lt|steht|rollt)\\s+(?:\\p{L}+\\s+){0,4}(?:an|ab|ein|aus|pünktlich|puenktlich)|'
  + `h[aä]lt\\s+(?:in|an|nicht|bei)|halt\\s+auf\\s+verlangen)${AFTER}`,
  'iu',
);
const ZUG_TRAIN_CONTEXT_RE = new RegExp(
  `${BEFORE}(?:(?:${ZUG_TRAIN_STEMS.join('|')})\\p{L}*(?:-\\p{L}+)*|bahn(?![\\p{L}\\p{N}-])|(?:${ZUG_TRAIN_WORDS.join('|')})(?:-\\p{L}+)*)${AFTER}`,
  'iu',
);

/**
 * Quante parole per lato contano come «contesto della menzione». Titolo e
 * sommario arrivano al gate incollati con uno spazio, quindi la sola frase non
 * separa il titolo dal lead: il tetto in parole si'.
 */
export const LOCAL_WORDS = 6;
/** Finestra piu' larga per il secondo segnale di un legame («Stadt X», «X:») nella stessa proposizione: titolo e lead incollati. */
export const POSITIVE_WORDS = 10;
const SENTENCE_BREAK_RE = /[.!?…]\s+|\n/u;
/** Proposizione per il segnale di «Zug»: fine frase e punto e virgola; virgole e due punti NO («Zug, Baar und Cham», «Zug: Baar baut»). */
const ZUG_CLAUSE_BREAK_RE = /[.!?…;]\s+|\n/u;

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
 * stato del treno («fällt aus», «hält», «fährt», «steht», «entgleist») e' in
 * elenco; il lessico ferroviario e i blocchi di moto restano prioritari.
 */
const ZUG_INSTITUTIONAL_VERBS = [
  'will', 'plant', 'verteilt', 'beschliesst', 'beschließt', 'erhöht', 'senkt', 'investiert', 'respektiert',
  'fordert', 'zahlt', 'budgetiert', 'prüft', 'lehnt', 'genehmigt', 'bewilligt', 'schreibt', 'wählt',
  'stimmt', 'setzt', 'führt', 'unterstützt', 'verzichtet', 'verlangt', 'startet', 'lanciert', 'sucht', 'gewinnt',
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
  if (ZUG_DIRECTIONAL_RE.test(after)) return true;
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
  `${FOREIGN_GEOGRAPHY_RE.source}|${BEFORE}(?:deutsch(?:e[rnsm]?)?|germany|bw|sc\\s+freiburg|bundesliga|bade-w[uü]rtemberg|for[eê]t[\\s-]noire)${AFTER}`,
  'iu',
);
const NEUENBURG_FOREIGN_RE = new RegExp(`${FREIBURG_FOREIGN_RE.source}|${BEFORE}am\\s+rhein${AFTER}`, 'iu');
const zugForeignMarker = (text) => FOREIGN_GEOGRAPHY_RE.test(text) || ZUG_TRAIN_CONTEXT_RE.test(text) || ZUG_TRAIN_PHRASES_RE.test(text);

/** Prefissi che SCIOLGONO l'omonimia: «Kanton Zug», «im Kanton Zug», «canton de Fribourg», «Kantons Zug». */
const ATTACHED_PREP = '(?:(?:de\\s+la|de|du|di|of|von|des)\\s+|d\'\\s*|l\'\\s*)?';
const CANTON_BEFORE_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}-])(?:kantons?|canton(?:e)?)\\s+${ATTACHED_PREP}$`, 'iu');
/** «Stadt/ville de X» da sola non scioglie l'omonimia: vale solo con un secondo segnale dello stesso cantone nella stessa proposizione. */
const CITY_BEFORE_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}-])(?:stadt|gemeinde|ville|commune|citt[àa]|city)\\s+${ATTACHED_PREP}$`, 'iu');
/** Istituzione o club ATTACCATI davanti al nome: «Kantonspolizei Zug», «EV Zug», «Staatsrat Freiburg». */
const ATTACHED_INSTITUTION_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:kantonspolizei|staatsanwaltschaft|kantonalbank|kantonsgericht|obergericht|strafgericht|verwaltungsgericht|kantonsspital|regierungsrat|kantonsrat|staatsrat|grossrat|stadtrat|gemeinderat)\s+$/iu;
const ATTACHED_CLUB_ZUG_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:ev|fc)\s+$/iu;
const SIGLA_FR_AFTER_RE = /^\s*(?:\(\s*FR\s*\)|FR(?![\p{L}\p{N}]))/u;
const SIGLA_NE_AFTER_RE = /^\s*(?:\(\s*NE\s*\)|NE(?![\p{L}\p{N}]))/u;
const SIGLA_ZG_AFTER_RE = /^\s*(?:\(\s*ZG\s*\)|ZG(?![\p{L}\p{N}]))/u;

/** «Fribourg» (grafia francese del cantone): preposizione francese SENZA articolo subito davanti. */
const FRENCH_LOCATIVE_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:à|de|d'|du|par|vers|pour|et|ou|chez|depuis|entre|jusqu'à|c'est)\s*$/iu;
/** Verbi istituzionali francesi, elenco chiuso (come `ZUG_INSTITUTIONAL_VERBS` per il tedesco). */
const FR_INSTITUTIONAL_VERBS = [
  'renforce', 'veut', 'lance', 'annonce', 'd[eé]cide', 'propose', 'adopte', 'refuse', 'accepte', 'soutient', 'demande',
  'pr[eé]sente', 'pr[eé]voit', 'ouvre', 'finance', 'investit', 'engage', 'vote', 'augmente', 'baisse', 'invite', 'mise', 'sanctionne',
  'r[eé]compense', 'f[eê]te', 'accueille',
];
const FR_INSTITUTIONAL_VERB_RE = new RegExp(`^\\s+(?:(?:aussi|d[eé]sormais|bient[oô]t|encore|toujours|enfin)\\s+)?(?:${FR_INSTITUTIONAL_VERBS.join('|')})(?![\\p{L}\\p{N}-])`, 'iu');
/** Frase che inizia (o dopo «:»/trattino): il soggetto e' il toponimo. */
const SENTENCE_OR_CLAUSE_START_RE = /(?:^|[.!?…]\s+|\n|[:–—]\s+)\s*$/u;

/**
 * Sostantivi ISTITUZIONALI di un elenco chiuso: la «forma istituzionale» dopo «Zug:»,
 * «Freiburg:», «Fribourg:». Si cercano nelle prime parole dopo il separatore.
 */
const INSTITUTION_WORDS_RE = new RegExp(
  `${BEFORE}(?:kantonsrat|regierungsrat|regierung|stadtrat|gemeinderat|gemeinde|gemeindeversammlung|grossrat|grosser\\s+rat|staatsrat|`
  + 'parlament|kantonsparlament|kantonspolizei|polizei|staatsanwaltschaft|kantonsgericht|obergericht|gericht|kantonalbank|kantonsspital|'
  + 'budget|steuerfuss|steuern|steuer|finanzausgleich|abstimmung|wahlen|wahl|'
  + 'conseil\\s+d\'[eé]tat|grand\\s+conseil|conseil\\s+communal|conseil\\s+g[eé]n[eé]ral|gouvernement|parlement|police\\s+cantonale|'
  + `tribunal|pr[eé]fet|syndic|imp[oô]ts?|[eé]lections?)${AFTER}`,
  'iu',
);
function institutionalAfterSeparator(rest) {
  const head = rest.split(/\s+/u).filter(Boolean).slice(0, 5).join(' ');
  return INSTITUTION_WORDS_RE.test(head) || ZUG_INSTITUTIONAL_VERB_RE.test(` ${head}`) || FR_INSTITUTIONAL_VERB_RE.test(` ${head}`);
}
const institutionalVerbAfter = (after) => ZUG_INSTITUTIONAL_VERB_RE.test(after) || FR_INSTITUTIONAL_VERB_RE.test(after);

/** «Freiburger» + un sostantivo ISTITUZIONALE di un elenco chiuso: il demonimo e' attaccato a un'istituzione cantonale. */
const FREIBURGER_INSTITUTION_RE = /^\s+(?:kanton\p{L}*|staatsrat|grossrat|grosser\s+rat|regierungsrat|kantonsrat|kantonspolizei|kantonalbank|kantonsgericht|obergericht|kantonsspital|nachrichten)(?![\p{L}\p{N}])/iu;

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
 * Un caller che concatena titolo e lead passa anche il titolo: così `..., Zug` resta
 * riconoscibile come apposizione al confine, senza estendere la regola al testo del lead.
 */
function zugLink(text, index, term, { headlineEnd } = {}) {
  const length = term.length;
  const before = text.slice(0, index);
  const after = text.slice(index + length);
  if (zugGrammarIsTrain(text, index, length)) return null;
  if (CANTON_BEFORE_RE.test(before) || SIGLA_ZG_AFTER_RE.test(after) || ATTACHED_INSTITUTION_BEFORE_RE.test(before)
    || ATTACHED_CLUB_ZUG_BEFORE_RE.test(before)) return 'attached';
  const clause = localContext(text, index, index + length, POSITIVE_WORDS, ZUG_CLAUSE_BREAK_RE);
  if (CITY_BEFORE_RE.test(before)) return zugSecondSignal(clause) ? 'city+signal' : null;
  if (SENTENCE_OR_CLAUSE_START_RE.test(before) && ZUG_INSTITUTIONAL_VERB_RE.test(after)) return 'locative';
  const loc = ZUG_LOCATIVE_BEFORE_RE.exec(before);
  if (loc && !(/^um\s*$/iu.test(loc[0].trim()) && ZUG_UM_BEFORE_RE.test(before))) return 'locative';
  if (before.trim() === '' && ZUG_TITLE_START_RE.test(after)) {
    return zugSecondSignal(clause) || institutionalAfterSeparator(after.replace(ZUG_TITLE_SEPARATOR_RE, '')) ? 'title-prefix' : null;
  }
  const atHeadlineEnd = Number.isInteger(headlineEnd) && headlineEnd === index + length;
  if (/,\s*$/u.test(before) && (ZUG_APPOSITION_RE.test(after) || atHeadlineEnd)) return 'locative';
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
  if (SENTENCE_OR_CLAUSE_START_RE.test(before) && institutionalVerbAfter(after)) return 'locative';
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
 *   - `foreign`: i marcatori esteri sul testo intero;
 *   - `link`: il legame positivo di UNA menzione.
 */
const AMBIGUOUS_TOPONYMS = Object.freeze({
  zug: {
    mention: /(?<![\p{L}\p{N}-])Zug(?![\p{L}\p{N}-])/giu,
    // Le forme da MASCHERARE (`maskForeignToponymMentions`) non escludono il trattino: «Fribourg-en-Brisgau» e' una menzione.
    maskForm: /(?<![\p{L}\p{N}])Zug(?![\p{L}\p{N}])/giu,
    foreign: zugForeignMarker,
    link: zugLink,
  },
  freiburg: {
    mention: /(?<![\p{L}\p{N}-])(?:Fribourg-Gott[eé]ron|Freiburger|Freiburg|Fribourg|Friburgo)(?![\p{L}\p{N}-])/giu,
    maskForm: /(?<![\p{L}\p{N}])(?:Freiburger|Freiburg|Fribourg|Friburgo)(?![\p{L}\p{N}])/giu,
    foreign: (text) => FREIBURG_FOREIGN_RE.test(text),
    link: (text, index, term) => namedToponymLink(text, index, term, { siglaAfter: SIGLA_FR_AFTER_RE, secondSignal: freiburgSecondSignal, french: true }),
  },
  neuenburg: {
    mention: /(?<![\p{L}\p{N}-])Neuenburg(?![\p{L}\p{N}-])/giu,
    maskForm: /(?<![\p{L}\p{N}])Neuenburg(?![\p{L}\p{N}])/giu,
    foreign: (text) => NEUENBURG_FOREIGN_RE.test(text),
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
 * UNICA funzione per ogni toponimo AMBIGUO (un omonimo estero o una parola comune): «Zug»,
 * «Freiburg»/«Fribourg», «Neuenburg». Vale come ancora cantonale solo con un LEGAME POSITIVO
 * non ambiguo (`zugLink`, `namedToponymLink`: disambiguatore attaccato, forma locativa o
 * istituzionale di un elenco chiuso) E senza alcun MARCATORE ESTERO in tutto il testo. La
 * co-presenza di un segnale nella stessa finestra di parole non basta, e il prefisso «Zug:» non
 * e' una scorciatoia.
 *
 * @param {string} text titolo e sommario, come li giudica la run
 * @param {string} toponym `zug`, `freiburg` (anche Fribourg, Friburgo) o `neuenburg`
 * @param {{ headline?: string }} [options] titolo originale se e' concatenato al lead
 * @returns {{ term: string, kind: string } | null} la menzione ancorata e il tipo di legame
 */
export function ambiguousToponymAnchor(text, toponym, { headline } = {}) {
  const prepared = prepare(text);
  const preparedHeadline = headline == null ? null : prepare(headline).trimEnd();
  return ambiguousAnchorIn(prepared, prepared, toponym, {
    headlineEnd: preparedHeadline === null ? undefined : preparedHeadline.length,
  });
}

/** `markers` e' il testo INTERO (i marcatori si cercano li'), `mentions` quello in cui cercare le menzioni (senza gli strip). */
function ambiguousAnchorIn(markers, mentions, toponym, { headlineEnd } = {}) {
  const spec = AMBIGUOUS_TOPONYMS[String(toponym || '').toLowerCase()];
  if (!spec || !mentions.trim() || spec.foreign(markers)) return null;
  for (const m of mentions.matchAll(spec.mention)) {
    if (!/^\p{Lu}/u.test(m[0])) continue;
    const kind = spec.link(mentions, m.index, m[0], { headlineEnd });
    if (kind) return { term: m[0], kind };
  }
  return null;
}

/** Il treno e' un marcatore estero anche per «Zuger Zug»: «Zug» in un testo ferroviario non e' il cantone. */
function zugIsTrain(text, index, length, opts) {
  return zugGrammarIsTrain(text, index, length, opts) || ZUG_TRAIN_CONTEXT_RE.test(text) || ZUG_TRAIN_PHRASES_RE.test(text);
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
  for (const source of def.formal || []) terms.push({ kind: 'formal', guarded: false, re: compile(source, { prefix: FORMAL_PREFIX }) });
  const strip = (def.strip || []).map((source) => new RegExp(`${BEFORE}(?:${withSep(source)})${AFTER}`, 'giu'));
  return [code, Object.freeze({ terms, strip, ambiguous: Object.freeze([...(def.ambiguous || [])]), guard: def.guard || null })];
}));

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
 * @param {string} text titolo e sommario, come li giudica la run
 * @param {{ headline?: string }} [options] titolo originale se e' concatenato al lead
 * @returns {{ term: string, kind: string } | null}
 * @throws {Error} se `code` non e' un gruppo di `DEFS`
 */
export function findCantonNewsAnchor(code, text, { headline } = {}) {
  const def = compiledDef(code, 'findCantonNewsAnchor');
  const prepared = prepare(text);
  let hay = prepared;
  let headlineHay = headline == null ? null : prepare(headline);
  if (!hay.trim()) return null;
  for (const re of def.strip) {
    hay = hay.replace(new RegExp(re.source, re.flags), ' ');
    if (headlineHay !== null) headlineHay = headlineHay.replace(new RegExp(re.source, re.flags), ' ');
  }
  const headlineEnd = headlineHay === null ? undefined : headlineHay.trimEnd().length;
  // «Zuger Zug»: se vale una guardia del treno e' il treno, non il cantone.
  if (String(code).toUpperCase() === 'ZG') {
    // Stesse guardie di «Zug» nudo (`zugIsTrain`): grammatica del treno e lessico ferroviario del testo.
    hay = hay.replace(/(?<![\p{L}\p{N}-])Zuger\s+Zug(?![\p{L}\p{N}-])/giu, (m, off) => (
      zugIsTrain(hay, off + m.length - 3, 3, { demonym: true, headStart: off }) ? ' ' : m
    ));
  }
  for (const term of def.terms) {
    if (term.guarded && AMBIGUOUS_TOPONYMS[def.guard].foreign(prepared)) continue;
    const m = term.re.exec(hay);
    if (m) return { term: m[0], kind: term.kind };
  }
  // Toponimi ambigui: legame positivo e nessun marcatore estero sul testo INTERO (`prepared`, prima degli strip).
  for (const toponym of def.ambiguous) {
    const found = ambiguousAnchorIn(prepared, hay, toponym, { headlineEnd });
    if (found) return { term: found.term, kind: `ambiguous-${found.kind}` };
  }
  return null;
}

/** `true` se il titolo/sommario nomina il cantone `code` in tedesco o francese. */
export function hasCantonNewsAnchor(code, text, options) {
  return findCantonNewsAnchor(code, text, options) !== null;
}

/**
 * Il testo di `text` SENZA le menzioni che questa ancora giudica ESTERE: guardia dello scan
 * (`buildCantonProfile(...).anchors`) per i percorsi LEGACY. Il gate composito
 * (`hasSourceGroundedLocalEvidence`, che si appoggia a `isInCantonArea`) tratta «Neuenburg» come
 * nome senza guardia e accetta «Stadt» come contesto cantonale: «Neuenburg am Rhein» e «Stadt
 * Freiburg im Breisgau» ancorerebbero comunque. Quando il matcher nuovo esclude un toponimo
 * ambiguo del gruppo per un marcatore estero sul testo intero (Breisgau, «am Rhein», Deutschland,
 * lessico ferroviario di «Zug»…), o toglie una forma estera con i suoi `strip` («Freiburg i. Br.»,
 * «Neuenburg am Rhein», «Basel III»), quell'esclusione e' DEFINITIVA per OGNI occorrenza del
 * toponimo (e, per i gruppi con `guard`, dei comuni con la sigla) in tutti i percorsi dello
 * scan: le occorrenze si sostituiscono con uno spazio. Il percorso legacy puo' ancora far passare
 * la notizia, ma solo con una prova INDIPENDENTE (un altro toponimo, un'istituzione, i
 * frontalieri, il filtro della fonte). Se nulla va mascherato torna `text` identico (nemmeno
 * normalizzato): nessun cambio per i testi senza marcatore estero. Il classifier condiviso
 * (`isInCantonArea`, registro, hub) non e' toccato.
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
  let masked = prepared;
  let changed = false;
  const maskAll = (re) => {
    const next = masked.replace(new RegExp(re.source, re.flags), ' ');
    if (next !== masked) { masked = next; changed = true; }
  };
  // Le forme che `findCantonNewsAnchor` toglie prima di cercare («Neuenburg am Rhein», «Freiburg im/i. Br.», «Fribourg-en-Brisgau»).
  for (const re of def.strip) maskAll(re);
  for (const toponym of def.ambiguous) {
    const spec = AMBIGUOUS_TOPONYMS[toponym];
    if (spec.foreign(prepared)) maskAll(spec.maskForm);
  }
  // I comuni con la sigla («Cham ZG») sono ambigui quanto il toponimo del cantone: li annullano gli stessi marcatori.
  if (def.guard && AMBIGUOUS_TOPONYMS[def.guard].foreign(prepared)) {
    for (const term of def.terms) if (term.guarded) maskAll(new RegExp(term.re.source, 'giu'));
  }
  return changed ? masked : original;
}
