/**
 * Budget del tier Codex di traduzione dichiarato solo per la generazione degli
 * articoli (decisione 18 del proprietario, 2026-12-05).
 *
 * `FREE_TRANSLATE_CODEX_MAX_CALLS` / `_MAX_MS` sono condivise: le imposta anche
 * `translate-pending.yml` (fallback 350 chiamate, tempi per fase) e
 * `batch-faq-articles.yml`. Mapparle in Remote Config le farebbe ereditare a
 * quei workflow prima del loro calcolo e abbasserebbe il loro tetto. Remote
 * Config porta quindi le due chiavi `ARTICLE_TRANSLATE_CODEX_*`, e solo il
 * percorso CLI di `create-article.mjs` le copia sulle chiavi condivise, e solo
 * se queste non sono gia' impostate: un valore esplicito del workflow vince.
 */
export const ARTICLE_TRANSLATE_CODEX_BUDGET_KEYS = Object.freeze([
  ['ARTICLE_TRANSLATE_CODEX_MAX_CALLS', 'FREE_TRANSLATE_CODEX_MAX_CALLS'],
  ['ARTICLE_TRANSLATE_CODEX_MAX_MS', 'FREE_TRANSLATE_CODEX_MAX_MS'],
]);

/**
 * Copia ogni chiave `ARTICLE_*` non vuota sulla gemella condivisa se questa e'
 * assente o vuota. Ritorna le chiavi condivise effettivamente impostate.
 */
export function applyArticleTranslateCodexBudget(env = process.env) {
  const applied = [];
  for (const [articleKey, sharedKey] of ARTICLE_TRANSLATE_CODEX_BUDGET_KEYS) {
    const value = String(env[articleKey] ?? '').trim();
    if (!value) continue;
    if (String(env[sharedKey] ?? '').trim()) continue;
    env[sharedKey] = value;
    applied.push(sharedKey);
  }
  return applied;
}
