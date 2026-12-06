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
 * ## Prova positiva per i nomi ambigui (precisione prima del richiamo)
 *
 * Un nome ambiguo (Zug, Freiburg/Freiburger) vale come ancora SOLO se un
 * segnale cantonale SPECIFICO e CHIUSO lo lega al cantone nella stessa
 * proposizione; le liste di esclusioni (treno, Breisgau…) restano come guardia
 * in piu', ma non sono piu' l'unica difesa. Si accetta qualche falso negativo
 * pur di non far entrare notizie estranee. Il segnale e':
 *
 *   - un comune o distretto del cantone di un elenco chiuso (Baar, Cham, Bulle,
 *     Murten, Sensebezirk…), anche con la sigla («Bulle (FR)», «Baar ZG»);
 *   - «Kanton/canton Zug|Freiburg|Fribourg» (un «Kanton» generico, cioe' non
 *     seguito dal nome di quel cantone, NON basta);
 *   - «Zuger»/«Freiburger» seguito da un sostantivo istituzionale di un elenco
 *     chiuso (Staatsrat, Grossrat, Regierungsrat, Kantonsrat, Kantonspolizei,
 *     Kantonalbank, Nachrichten…); «Zuger» e' un demonimo senza altro omonimo
 *     che il treno («Zuger Zug», escluso a parte) e ancora anche da solo;
 *   - il nome di una testata o di un club locale («Freiburger Nachrichten», «EV
 *     Zug», «Gottéron», «Crypto Valley»).
 *
 * «Zug» nudo non e' mai un'ancora da solo: serve «Kanton/Stadt Zug», «Zug ZG» o
 * un segnale della stessa proposizione (`ZUG_SIGNAL_RE`), e in piu' nessuna
 * delle guardie sul treno. Gli altri omonimi («Bern», «Jura», «Uri») sono GIA' a
 * prova positiva: valgono solo con «Kanton/Stadt/canton de X» o col demonimo.
 *
 * ## Falsi amici
 *
 *   - «Zug» e' anche il TRENO: oltre alla prova positiva, il nome nudo non conta
 *     con articolo davanti («der/im/am Zug»), con verbo o preposizione da treno
 *     dietro («Zug entgleist», «Zug nach Basel») o con lessico ferroviario nel
 *     testo; «Kanton Zug» e «Stadt Zug» contano sempre;
 *   - «Bern»/«Berne» nudi e «Bundesbern» sono la politica federale: contano
 *     solo «Kanton/Stadt Bern», «canton de Berne», «Berner», «bernois»; il
 *     «Berner Sennenhund» e la «Berner Konvention» sono cancellati;
 *   - «Jura» nudo e' il massiccio francese, il verbo («giura») o il Jura
 *     bernese: conta solo «Kanton Jura»/«canton du Jura» o «jurassien»; «arc
 *     jurassien» e «chaîne jurassienne» non sono il cantone;
 *   - «Freiburg» nudo e' anche Friburgo in Brisgovia (Germania): contano solo
 *     «Kanton Freiburg», «Fribourg», «fribourgeois», «Freiburger» + sostantivo
 *     istituzionale, e le forme deboli («Stadt Freiburg», «Freiburger») solo con
 *     un segnale cantonale SPECIFICO (`FRIBOURG_SWISS_SIGNAL_RE`) entro
 *     `POSITIVE_WORDS` parole nella stessa proposizione, e solo se la frase della
 *     menzione non nomina Breisgau, Baden-Württemberg, Schwarzwald, Bundesliga…;
 *     una menzione estranea nel lead non le spegne, e un riferimento esplicito
 *     al cantone («Kanton Freiburg», «Freiburger Staatsrat», «canton de
 *     Fribourg») prevale;
 *   - «Basel» e' la citta' e il cantone, e «Basel-Stadt»/«Basel-Landschaft»
 *     stanno nello stesso gruppo URL (BASILEA); «Basel III», il «Basler
 *     Ausschuss», «Art Basel Miami» e «Neuenburg am Rhein» sono cancellati;
 *   - «St. Gallen» e' citta' e cantone (stesso gruppo); «St. Gallenkirch» e'
 *     in Vorarlberg; «Genfer Konvention» e «Convention de Genève» sono
 *     diritto internazionale; «Uri» nudo e' un nome proprio («Uri Geller»):
 *     conta solo «Kanton Uri», «canton d'Uri», «Urner»; «Lucerne» (la medica)
 *     conta solo con l'iniziale maiuscola.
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
 * Segnale POSITIVO e SPECIFICO di Friburgo (svizzera), richiesto ai match deboli
 * («Freiburger», «Stadt Freiburg»): un feed generalista porta anche Freiburg im
 * Breisgau, quindi l'assenza di indizi tedeschi non basta. Elenco CHIUSO: il nome
 * «Fribourg», «Kanton/canton Freiburg|Fribourg» (un «Kanton» generico NO: puo'
 * essere l'Argovia), i comuni e i distretti del cantone, il club e le testate
 * locali. «Schweiz», «Bundesrat», «CHF», «Staatsrat»/«Grossrat» da soli valgono
 * per tutto il paese o per altri cantoni e non provano Friburgo. Comuni con un
 * omonimo in un altro cantone (Schmitten GR, Broye VD, Marly, Cressier) esclusi.
 */
const FRIBOURG_SWISS_SIGNAL_RE = new RegExp(
  `${BEFORE}(?:fribourg\\p{L}*|kantons?\\s+freiburg|canton\\s+(?:de\\s+|d['’]\\s*)?fribourg|`
  + 'freiburger\\s+nachrichten|sensebezirk|sensler|saanebezirk|greyerz(?:bezirk)?|veveyse|'
  + 'murten|morat|d[uü]dingen|romont|estavayer(?:-le-lac)?|t[aä]fers|kerzers|plaffeien|villars-sur-gl[aâ]ne|'
  + 'givisiez|granges-paccot|ch[aâ]tel-saint-denis|courtepin|w[uü]nnewil|b[oö]singen|gurmels|ueberstorf|'
  + `gott[eé]ron|hfr|hocheyfrib)${AFTER}`,
  'iu',
);

/**
 * Segnali toponimici di Friburgo che sono ANCHE parole comuni (tedesco, francese):
 * «Bulle» (poliziotto, toro; «bulle» in francese), «Gruyère» (il formaggio),
 * «Seebezirk» (distretto «del lago», generico), «Glâne»/«Glane» (voce del verbo
 * «glaner»). Valgono solo in forma locativa esplicita (`commonWordToponymAttested`).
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
const TOPONYM_LOCATIVE_BEFORE_RE = /(?:^|[^\p{L}\p{N}-])(?:in|bei|nach|aus|von|um|bis|ab|à|de|vers|en|(?:de|dans|en)\s+la|la)\s+$/iu;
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
 * GUARDIA DI GEOGRAFIA CONTRADDITTORIA, generale: un riferimento esplicito fuori
 * dalla Svizzera nella STESSA proposizione. Vale per TUTTI i segnali di comune o
 * distretto (ZG: `ZUG_COMMUNE_RE`; FR: la guardia debole di Friburgo), perche' un
 * toponimo puo' avere un omonimo all'estero («Cham» e «Baar» in Baviera, «Menzingen» nel
 * Baden-Wuerttemberg, «Bösingen»). Ne sono esenti i segnali non toponimici («Kanton
 * Zug», istituzioni, testate, club) e la sigla («Baar ZG», «Bulle (FR)»).
 * «Deutschschweiz»/«deutschsprachig» non sono Germania: «deutsch» conta solo da
 * parola intera o flessa («deutsche Gemeinde», «deutschen»), «Deutschland» e
 * derivati sempre.
 */
const FOREIGN_GEOGRAPHY_RE = new RegExp(
  `${BEFORE}(?:bayern|bayerisch\\p{L}*|bavi[eè]re|oberpfalz|landkreis|deutschland\\p{L}*|allemagne|`
  + 'deutsch(?:e[rnsm]?)?(?![\\p{L}\\p{N}])|baden-w[uü]rttemberg|[oö]sterreich\\p{L}*|oesterreich\\p{L}*|autriche|'
  + 'vorarlberg\\p{L}*|\\p{L}*tirol\\p{L}*|frankreich|elsass|alsace|haute-savoie|italien|italia|italie|lombardei|lombardia|'
  + `breisgau|brisgau|schwarzwald|s[uü]dbaden)${AFTER}`,
  'iu',
);

/** Segnale positivo di Friburgo: un segnale toponimico univoco o non toponimico, oppure un nome comune in forma locativa. */
const FRIBOURG_SIGNAL = Object.freeze({
  test: (clause) => FRIBOURG_SWISS_SIGNAL_RE.test(clause)
    || commonWordToponymAttested(clause, FRIBOURG_COMMON_WORD_SIGNAL_RE),
});

const FRIBOURG_BREISGAU_RE = new RegExp(
  `breisgau|baden-w[uü]rttemberg|schwarzwald|s[uü]dbaden|sc\\s+freiburg|bundesliga|deutschland|brisgau|${FOREIGN_GEOGRAPHY_RE.source}`,
  'iu',
);

/**
 * Definizioni per gruppo URL (le 24 chiavi di `CANTON_DISPLAY_NAMES`).
 *   - `names`: nomi non ambigui, da soli;
 *   - `demonyms`: demonimi/aggettivi con le desinenze;
 *   - `formal`: nomi validi SOLO dopo FORMAL_PREFIX (omonimi);
 *   - `caseSensitive`: come `names` ma con l'iniziale maiuscola obbligatoria;
 *   - `explicit`: riferimenti inequivocabili al cantone, che prevalgono sulla
 *     guardia (nessun controllo di contesto);
 *   - `weakRequire`: segnale POSITIVO richiesto nel contesto locale (piu' largo,
 *     `POSITIVE_WORDS`) perche' un match `weak` valga;
 *   - `weakGuard`: se il CONTESTO LOCALE della menzione (la proposizione, ±`POSITIVE_WORDS`
 *     parole, la stessa unita' e finestra di `weakRequire`) lo soddisfa, il match dei termini marcati `weak` salta;
 *   - `strip`: frasi che nominano il luogo senza parlarne, cancellate prima.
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
    names: ['fribourg'],
    // «Bulle (FR)», «Bulle FR»: comune del cantone con la sigla («FR» da sola e' anche la Francia).
    caseSensitive: ['(?:Bulle|Murten|Morat|Düdingen|Romont|Estavayer-le-Lac|Tafers|Kerzers|Plaffeien|Gruyères|Châtel-Saint-Denis|Givisiez|Courtepin|Wünnewil|Bösingen|Gurmels)\\s*(?:\\(FR\\)|FR)'],
    // «Freiburger» + sostantivo istituzionale di un elenco CHIUSO (prova positiva). Niente
    // «Gericht» o «Polizei» nudi: Freiburg im Breisgau ha gli stessi.
    explicit: ['kantons?\\s+freiburg', 'freiburger\\s+(?:kanton\\w*|staatsrat|grossrat|grosser\\s+rat|regierungsrat|kantonsrat|kantonspolizei|kantonalbank|kantonsgericht|obergericht|kantonsspital|nachrichten)'],
    formal: ['freiburg', 'friburgo'],
    demonyms: [`fribourgeois${FR_END}`],
    weakDemonyms: [`freiburger${DE_END}`],
    weakGuard: FRIBOURG_BREISGAU_RE,
    weakRequire: FRIBOURG_SIGNAL,
    strip: [
      'freiburg\\s+(?:im|i\\.?)\\s*(?:breisgau|br\\.?)',
      'fribourg-en-brisgau',
      'friburgo\\s+in\\s+brisgovia',
    ],
    weakFormal: true,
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
    names: ['neuenburg', 'neuch[aâ]tel'],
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
    // Il nome nudo e' trattato a parte (`bareZug`): «Zug» e' anche il treno.
    formal: ['zug', 'zoug', 'zugo'],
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
  // rete, materiale rotabile, personale (le desinenze e i composti seguono)
  'bahn', 'eisenbahn', 'gleis', 'lokf[uü]hrer', 'zugf[uü]hrer', 'zugbegleit', 'lokomotiv', 'triebwagen',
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
/** Sigle e parole brevi: solo intere (o con un composto a trattino, «SBB-Fahrplan»): «Lokale», «Trainer» no. */
const ZUG_TRAIN_WORDS = ['weiche', 'sbb', 'bls', 'zb', 'sob', 'rhb', 'ice', 'tgv', 's-bahn', 'lok', 'train', 'trains', 'cff', 'gare', 'gares'];
/** Orari e ritardi: «später»/«hält»/«kommt» generici NO («Entscheid kommt später»), con quantita' o moto («kommt ... an», «20 Minuten später») si'. */
const ZUG_TRAIN_PHRASES_RE = new RegExp(
  `${BEFORE}(?:\\d+\\s*(?:minuten|min\\.?|stunden|std\\.?)\\s+(?:sp[aä]ter|versp[aä]tung|verz[oö]gerung)|`
  + 'f[aä]llt\\s+aus|steht\\s+still|'
  + '(?:kommt|trifft|f[aä]hrt|h[aä]lt|steht|rollt)\\s+(?:\\p{L}+\\s+){0,4}(?:an|ab|ein|aus|pünktlich|puenktlich)|'
  + `h[aä]lt\\s+(?:in|an|nicht|bei)|halt\\s+auf\\s+verlangen)${AFTER}`,
  'iu',
);
const ZUG_TRAIN_CONTEXT_RE = new RegExp(
  `${BEFORE}(?:(?:${ZUG_TRAIN_STEMS.join('|')})\\p{L}*(?:-\\p{L}+)*|(?:${ZUG_TRAIN_WORDS.join('|')})(?:-\\p{L}+)*)${AFTER}`,
  'iu',
);

/**
 * Quante parole per lato contano come «contesto della menzione». Titolo e
 * sommario arrivano al gate incollati con uno spazio, quindi la sola frase non
 * separa il titolo dal lead: il tetto in parole si'.
 */
export const LOCAL_WORDS = 6;
/** Finestra piu' larga per un segnale POSITIVO (`weakRequire`): titolo e lead incollati. */
export const POSITIVE_WORDS = 10;
const SENTENCE_BREAK_RE = /[.!?…]\s+|\n/u;
/** Confine di proposizione: come la frase, piu' virgola, due punti e punto e virgola. */
const CLAUSE_BREAK_RE = /[.!?…,;:]\s+|\n/u;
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
 * validi solo se la proposizione non contiene un riferimento esplicito fuori dalla
 * Svizzera (`FOREIGN_GEOGRAPHY_RE`). Esenti sono i segnali non toponimici
 * (`ZUG_SIGNAL_RE`: lago, monte, istituzioni, club, testate) e la sigla `ZUG_SIGLA_RE`.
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
 * «Zug» nudo come cantone/citta' di Zugo. PROVA POSITIVA: oltre a non essere il
 * treno (iniziale maiuscola, nessun articolo davanti, nessun verbo o preposizione
 * da treno dietro, nessun lessico ferroviario nel contesto locale, ± `LOCAL_WORDS`
 * parole), la STESSA proposizione (± `POSITIVE_WORDS` parole, fino a `. ! ? ;` o a capo)
 * deve contenere un segnale cantonale specifico (`ZUG_SIGNAL_RE`, `ZUG_SIGLA_RE`).
 * «Zug» da solo non e' mai un'ancora: «Zug verteilt 150 Millionen» NO, «Zug und
 * Baar verteilen 150 Millionen» si'; «der Zug», «Zug entgleist» no. Si accetta
 * qualche falso negativo pur di non far entrare notizie estranee. Ogni menzione
 * si giudica da sola.
 */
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
  'stoerungen', 'verspätung', 'verspaetung', 'verspätungen', 'verspaetungen', 'gleis', 'gleise', 'weiche', 'lokführer', 'lokfuehrer',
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
const ZUG_SENTENCE_START_RE = /(?:^|[.!?…]\s+|\n)\s*$/u;

function zugLocativeForm(before, after) {
  if (ZUG_SENTENCE_START_RE.test(before) && ZUG_INSTITUTIONAL_VERB_RE.test(after)) return true;
  const loc = ZUG_LOCATIVE_BEFORE_RE.exec(before);
  if (loc && !(/^um\s*$/iu.test(loc[0].trim()) && ZUG_UM_BEFORE_RE.test(before))) return true;
  if (before.trim() === '' && ZUG_TITLE_START_RE.test(after)) return true;
  if (/,\s*$/u.test(before) && ZUG_APPOSITION_RE.test(after)) return true;
  return false;
}

/** Segnale cantonale nella proposizione; un comune non vale accanto a un riferimento fuori dalla Svizzera. */
function zugSignalInClause(clause) {
  if (ZUG_SIGNAL_RE.test(clause) || ZUG_SIGLA_RE.test(clause)) return true;
  if (FOREIGN_GEOGRAPHY_RE.test(clause)) return false;
  return ZUG_COMMUNE_RE.test(clause) || commonWordToponymAttested(clause, ZUG_COMMON_WORD_COMMUNE_RE);
}

/**
 * Le guardie sul TRENO di «Zug» (una funzione unica, usata da `bareZug` e dalla
 * rimozione di «Zuger Zug»): articolo o aggettivo davanti, parola da treno subito
 * dopo (verbi di moto e di stato: «fährt», «entgleist», «fällt aus»), forma
 * direzionale, «Zug um Zug», testo dopo «Zug:»/«Zug –», lessico ferroviario e
 * disservizio nel contesto locale. `true` = e' il treno (o una locuzione), non la
 * citta'. Per «Zuger Zug» (`demonym`) l'articolo o l'aggettivo davanti a «Zuger» non
 * contano («der Zuger Zug» resta una menzione di Zugo), e il testo prima
 * della menzione si misura da `headStart`, l'inizio di «Zuger».
 */
function zugIsTrain(text, index, length, { demonym = false, headStart = index } = {}) {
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
  const ctx = localContext(text, index, index + length);
  return ZUG_TRAIN_CONTEXT_RE.test(ctx) || ZUG_TRAIN_PHRASES_RE.test(ctx);
}

function bareZug(text) {
  const re = /(?<![\p{L}\p{N}-])Zug(?![\p{L}\p{N}-])/gu;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (zugIsTrain(text, m.index, m[0].length)) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const clause = localContext(text, m.index, m.index + m[0].length, POSITIVE_WORDS, ZUG_CLAUSE_BREAK_RE);
    if (!zugLocativeForm(before, after) && !zugSignalInClause(clause)) continue;
    return m[0];
  }
  return null;
}

// ── Compilazione ─────────────────────────────────────────────────────────────

function compile(source, { caseSensitive = false, prefix = '' } = {}) {
  return new RegExp(`${BEFORE}${prefix}(?:${source})${AFTER}`, caseSensitive ? 'u' : 'iu');
}

const COMPILED = new Map(Object.entries(DEFS).map(([code, def]) => {
  const terms = [];
  const add = (sources, kind, opts = {}) => {
    for (const source of sources || []) terms.push({ kind, weak: Boolean(opts.weak), re: compile(source, opts) });
  };
  // Genitivo tedesco («Luzerns Stadtrat», «Solothurns Grundwasser»).
  add((def.names || []).map((source) => `${source}s?`), 'name');
  add(def.caseSensitive, 'name', { caseSensitive: true });
  add(def.explicit, 'explicit');
  add(def.demonyms, 'demonym');
  add(def.weakDemonyms, 'demonym', { weak: true });
  for (const source of def.formal || []) {
    terms.push({ kind: 'formal', weak: Boolean(def.weakFormal), re: compile(source, { prefix: FORMAL_PREFIX }) });
  }
  const strip = (def.strip || []).map((source) => new RegExp(`${BEFORE}(?:${withSep(source)})${AFTER}`, 'giu'));
  return [code, Object.freeze({ terms, strip, weakGuard: def.weakGuard || null, weakRequire: def.weakRequire || null })];
}));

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
 * «APPENZELLO», «BASILEA»…), o `null`. `kind` e' `name`, `demonym`, `explicit` o
 * `formal` («Kanton X», «Stadt X», «canton de X»); `bare-zug` per «Zug» senza altri
 * segnali.
 *
 * @param {string} code
 * @param {string} text titolo e sommario, come li giudica la run
 * @returns {{ term: string, kind: string } | null}
 */
export function findCantonNewsAnchor(code, text) {
  const def = COMPILED.get(String(code || '').toUpperCase());
  if (!def) return null;
  let hay = prepare(text);
  if (!hay.trim()) return null;
  for (const re of def.strip) hay = hay.replace(re, ' ');
  // «Zuger Zug»: se vale una guardia del treno e' il treno, non il cantone.
  if (String(code).toUpperCase() === 'ZG') {
    // Stesse guardie di «Zug» nudo (`zugIsTrain`): lessico ferroviario, verbi di moto, disservizio.
    hay = hay.replace(/(?<![\p{L}\p{N}-])Zuger\s+Zug(?![\p{L}\p{N}-])/giu, (m, off) => (
      zugIsTrain(hay, off + m.length - 3, 3, { demonym: true, headStart: off }) ? ' ' : m
    ));
  }
  for (const term of def.terms) {
    if (!term.weak || !def.weakGuard) {
      const m = term.re.exec(hay);
      if (m) return { term: m[0], kind: term.kind };
      continue;
    }
    // Termine debole: la guardia guarda il contesto di OGNI menzione, non il
    // testo intero, e solo un'altra menzione non guardata lo ancora.
    const global = new RegExp(term.re.source, `${term.re.flags}g`);
    for (const m of hay.matchAll(global)) {
      const end = m.index + m[0].length;
      // La guardia vale sulla stessa unita' (la proposizione) e finestra del segnale positivo: un indizio
      // tedesco a 7-10 parole non puo' essere ignorato mentre un segnale svizzero
      // alla stessa distanza viene accettato.
      const wide = localContext(hay, m.index, end, POSITIVE_WORDS, CLAUSE_BREAK_RE);
      if (def.weakGuard.test(wide)) continue;
      // Segnale positivo: l'assenza di indizi tedeschi non prova il cantone.
      if (def.weakRequire && !def.weakRequire.test(localContext(hay, m.index, end, POSITIVE_WORDS, CLAUSE_BREAK_RE))) continue;
      return { term: m[0], kind: term.kind };
    }
  }
  if (String(code).toUpperCase() === 'ZG') {
    const zug = bareZug(hay);
    if (zug) return { term: zug, kind: 'bare-zug' };
  }
  return null;
}

/** `true` se il titolo/sommario nomina il cantone `code` in tedesco o francese. */
export function hasCantonNewsAnchor(code, text) {
  return findCantonNewsAnchor(code, text) !== null;
}
