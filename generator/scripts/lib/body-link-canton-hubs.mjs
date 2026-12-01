/**
 * O3 / PR-1: gli hub tematici cantonali (`/articoli-<cantone>/{fisco,mobilita,pensioni,servizi,carburanti}/`
 * e gemelli EN/DE/FR) come destinazioni dei link nel corpo degli articoli delle sezioni cantonali.
 *
 * Regole, tutte a favore della precisione:
 * - l'ancora e' sempre una FRASE che c'e' gia' nel testo e contiene la locuzione del tema (mai una
 *   parola nuda come «traffico» o «tram»);
 * - il cantone dell'hub e' sempre quello della SEZIONE dell'articolo; se la frase nomina un altro
 *   cantone il tema non e' suo e non si linka;
 * - una frase con una negazione o con un'esclusione non e' un rinvio («non ci sono code», «senza
 *   lavori stradali»); il filtro `DISCLAIMER` del matcher principale si aggiunge a questo;
 * - un id per tema (`hub:<cantone>:<tema>`): il budget condiviso del linker lo usa al massimo una
 *   volta per articolo e per lingua; il tetto di 2 destinazioni per articolo resta quello del linker;
 * - gli hub hanno priorita' piu' bassa di lavori, professioni e pagine specifiche: il matcher
 *   principale li accoda dopo tutto il resto;
 * - le URL vengono SOLO da `generator/data/body-link-destinations.json` (chiave `cantonHubs`), che il
 *   builder verifica una lingua alla volta (200 + canonical). Il carburante ha dati solo per TI, GR e VS:
 *   per gli altri cantoni non c'e' una voce `carburanti` e il tema non si linka.
 *
 * Il modulo non importa nulla dal matcher principale: riceve gli helper di testo da
 * `body-link-destinations.mjs` (nessun import circolare).
 */

/** Temi con locuzioni nel corpo. `eventi` ha gia' la sua tabella (`eventsLanding`), non e' qui. */
export const CANTON_HUB_THEMES = ['fisco', 'mobilita', 'pensioni', 'servizi', 'carburanti'];

const PHRASES = {
  fisco: {
    it: ['imposta alla fonte', 'imposte cantonali', 'imposta cantonale', 'imposte comunali', 'imposta comunale', 'moltiplicatore d’imposta', 'moltiplicatore fiscale', 'aliquota fiscale', 'aliquote fiscali', 'onere fiscale', 'carico fiscale', 'riforma fiscale', 'detrazioni fiscali', 'dichiarazione dei redditi', 'dichiarazione d’imposta'],
    en: ['withholding tax', 'cantonal tax', 'cantonal taxes', 'tax rate', 'tax rates', 'tax burden', 'tax reform', 'tax deductions', 'tax return'],
    de: ['Quellensteuer', 'Steuerfuss', 'Steuerfuß', 'Steuersatz', 'Steuersätze', 'Steuerbelastung', 'Steuerreform', 'Kantonssteuer', 'Kantonssteuern', 'Steuererklärung', 'Steuerabzüge'],
    fr: ['impôt à la source', 'impôts cantonaux', 'impôt cantonal', 'taux d’imposition', 'coefficient d’impôt', 'charge fiscale', 'réforme fiscale', 'déductions fiscales', 'déclaration d’impôt'],
  },
  mobilita: {
    it: ['chiusura stradale', 'chiusure stradali', 'chiusura della strada', 'chiusura delle strade', 'strada chiusa', 'strade chiuse', 'lavori stradali', 'cantiere stradale', 'cantieri stradali', 'traffico stradale', 'traffico intenso', 'traffico veicolare', 'chiusura dell’autostrada', 'chiuso al traffico', 'chiusa al traffico', 'chiusi al traffico', 'chiuse al traffico', 'deviazione del traffico', 'deviazioni del traffico', 'traffico deviato', 'linea di autobus', 'linee di autobus', 'rete di autobus', 'linea del tram', 'linee del tram', 'trasporto pubblico', 'trasporti pubblici', 'pista ciclabile', 'piste ciclabili'],
    en: ['road closure', 'road closures', 'roadworks', 'road works', 'road traffic', 'heavy traffic', 'traffic jam', 'traffic jams', 'motorway closure', 'closed to traffic', 'traffic diversion', 'diverted traffic', 'bus line', 'bus lines', 'tram line', 'tram lines', 'public transport', 'cycle path', 'cycle paths'],
    de: ['Strassensperrung', 'Strassensperrungen', 'Straßensperrung', 'Straßensperrungen', 'Strassenbaustelle', 'Strassenverkehr', 'Straßenverkehr', 'Verkehrsbehinderung', 'Verkehrsbehinderungen', 'Autobahnsperrung', 'für den Verkehr gesperrt', 'Verkehrsumleitung', 'Buslinie', 'Buslinien', 'Tramlinie', 'Tramlinien', 'öffentlicher Verkehr', 'öffentlichen Verkehr', 'öffentliche Verkehrsmittel', 'Veloweg', 'Velowege'],
    fr: ['fermeture de route', 'fermetures de routes', 'fermeture de la route', 'travaux routiers', 'chantier routier', 'chantiers routiers', 'trafic routier', 'circulation routière', 'fermeture de l’autoroute', 'fermé à la circulation', 'fermée à la circulation', 'déviation de la circulation', 'déviation du trafic', 'circulation déviée', 'ligne de bus', 'lignes de bus', 'ligne de tram', 'lignes de tram', 'transports publics', 'transport public', 'piste cyclable', 'pistes cyclables'],
  },
  pensioni: {
    it: ['AVS', 'LPP', 'cassa pensione', 'casse pensioni', 'previdenza professionale', 'secondo pilastro', 'terzo pilastro', 'pilastro 3a', 'età di pensionamento', 'prelievo del capitale'],
    en: ['AHV', 'AVS', 'BVG', 'pension fund', 'pension funds', 'second pillar', 'third pillar', 'pillar 3a', 'retirement age', 'occupational pension'],
    de: ['AHV', 'BVG', 'Pensionskasse', 'Pensionskassen', 'zweite Säule', 'zweiten Säule', 'dritte Säule', 'dritten Säule', 'Säule 3a', 'Rentenalter', 'berufliche Vorsorge'],
    fr: ['AVS', 'LPP', 'caisse de pension', 'caisses de pension', 'prévoyance professionnelle', '2e pilier', '3e pilier', 'deuxième pilier', 'troisième pilier', 'pilier 3a', 'âge de la retraite'],
  },
  servizi: {
    it: ['farmacie di turno', 'farmacia di turno', 'aste di targhe', 'asta di targhe', 'aste delle targhe', 'asta delle targhe', 'targhe all’asta'],
    en: ['on-duty pharmacies', 'on-duty pharmacy', 'duty pharmacies', 'license plate auction', 'license plate auctions', 'number plate auction', 'number plate auctions'],
    de: ['Notfallapotheke', 'Notfallapotheken', 'Apothekennotdienst', 'Nummernschilder-Auktion', 'Kontrollschilder-Auktion', 'Autonummern-Auktion'],
    fr: ['pharmacies de garde', 'pharmacie de garde', 'enchères de plaques', 'plaques d’immatriculation aux enchères'],
  },
  carburanti: {
    it: ['prezzo dei carburanti', 'prezzi dei carburanti', 'prezzo della benzina', 'prezzi della benzina', 'prezzo del diesel', 'prezzi del diesel', 'prezzo del gasolio', 'prezzi del gasolio'],
    en: ['fuel price', 'fuel prices', 'petrol price', 'petrol prices', 'gasoline price', 'gasoline prices', 'diesel price', 'diesel prices'],
    de: ['Treibstoffpreis', 'Treibstoffpreise', 'Benzinpreis', 'Benzinpreise', 'Dieselpreis', 'Dieselpreise'],
    fr: ['prix des carburants', 'prix de l’essence', 'prix du diesel', 'prix du carburant'],
  },
};

// Frasi in cui la locuzione ha un altro senso (traffico di droga, ...): il tema non e' quello dell'hub.
const THEME_BLOCK = {
  mobilita: {
    it: /(?<!\p{L})(?:traffico\s+(?:di|illecito)|trafficanti|spaccio|stupefacent)/iu,
    en: /(?<!\p{L})(?:(?:drug|human|arms|weapons)\s+traffick|traffick)/iu,
    de: /(?<!\p{L})(?:drogen|menschen|waffen)handel|schmuggel/iu,
    fr: /(?<!\p{L})(?:trafic\s+(?:de|d['’])\s*(?:drogue|armes|stupéfiants|êtres)|trafiquants)/iu,
  },
};

// Negazioni ed esclusioni: l'argomento e' citato per dire che NON c'e', non e' un rinvio.
const NEGATION = {
  it: /(?<!\p{L})(?:non|né|nè|senza|nessun[aoi]?|niente|nulla|nemmeno|neppure|neanche|assenza\s+di|esclus[aeio])(?!\p{L})/iu,
  en: /(?<!\p{L})(?:not|no|never|nor|neither|without|none|absence\s+of|excluded|n[’']t)(?!\p{L})|n[’']t(?!\p{L})/iu,
  de: /(?<!\p{L})(?:nicht|kein[aeimnrs]*|ohne|weder|noch\s+nie|nie|niemals|ausgeschlossen|ausser|außer)(?!\p{L})/iu,
  fr: /(?<!\p{L})(?:(?:ne|pas|sans|aucun[es]?|ni|jamais|nul|exclu[es]?)(?!\p{L})|n[’'])/iu,
};

/** Estrae da `destinations` la tabella `cantonHubs` come `hub:<cantone>:<tema>` -> percorso. */
export function cantonHubPaths(destinations, locale) {
  const out = {};
  for (const [code, themes] of Object.entries(destinations?.cantonHubs || {})) {
    for (const [theme, quad] of Object.entries(themes)) if (quad?.[locale]) out[`hub:${code}:${theme}`] = quad[locale];
  }
  return out;
}

// Righe che non sono prosa: celle di tabella e voci «Fatti chiave» (`- Etichetta → valore`). L'ancora
// in una cella o in un elenco di fatti e' un'etichetta, non una frase che rinvia all'hub.
const NON_PROSE_LINE = /^\s*(?:\||[-*+]\s+[^\n]*→)/;
function lineAround(text, start) {
  const a = text.lastIndexOf('\n', start - 1) + 1;
  const b = text.indexOf('\n', start);
  return text.slice(a, b === -1 ? text.length : b);
}

const compiled = new Map();

/**
 * Matcher degli hub: restituisce {id, start, end, target}.
 * `ctx` = { word, alt, cantonNames, sentenceAround, cantonCodes }.
 */
export function cantonHubMatches(text, locale, cantonCode, paths, ctx) {
  if (!cantonCode || !PHRASES.fisco[locale]) return [];
  const { word, alt, cantonNames, sentenceAround } = ctx;
  const themes = CANTON_HUB_THEMES.filter((t) => paths[`hub:${cantonCode}:${t}`]);
  if (!themes.length) return [];
  const key = `${locale}:${cantonCode}`;
  if (!compiled.has(key)) {
    compiled.set(key, {
      phrase: Object.fromEntries(CANTON_HUB_THEMES.map((t) => [t, word(alt([...PHRASES[t][locale]].sort((a, b) => b.length - a.length)))])),
      others: ctx.cantonCodes.filter((x) => x !== cantonCode).map((x) => word(alt(cantonNames(x, locale)))),
    });
  }
  const c = compiled.get(key);
  const test = (re, s) => { re.lastIndex = 0; return re.test(s); };
  const out = [];
  for (const theme of themes) {
    const id = `hub:${cantonCode}:${theme}`;
    c.phrase[theme].lastIndex = 0;
    for (const m of text.matchAll(c.phrase[theme])) {
      const start = m.index; const end = start + m[0].length;
      if (NON_PROSE_LINE.test(lineAround(text, start))) continue;
      const sentence = sentenceAround(text, start, end);
      if (test(NEGATION[locale], sentence)) continue;
      if (THEME_BLOCK[theme] && test(THEME_BLOCK[theme][locale], sentence)) continue;
      // Un altro cantone nella stessa frase: il tema non e' del cantone della sezione.
      if (c.others.some((re) => test(re, sentence))) continue;
      out.push({ id, start, end, target: paths[id] });
    }
  }
  return out;
}
