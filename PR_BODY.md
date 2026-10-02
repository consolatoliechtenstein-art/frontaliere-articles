## Implementato
- in questa PR: rimuove `AI_MODELS_PREFER` dal process environment dei 23 workflow crawler e di `generate-article`; resta disponibile il socket del broker Codex.
- in questa PR: mantiene la preferenza Codex per-call nel generatore articolo e aggiorna gli hash dei 23 artifact standalone e del loop manifest.
- in questa PR: estende `codex-fallback-wiring.test.mjs` per verificare che i consumer per-call abbiano il broker e nessuna preferenza globale.

## Non implementato (ancora)
- PR concatenata #1520: questa follow-up non modifica il body né la branch della PR padre; la review della PR padre verrà riallineata dal suo ciclo dopo il merge automatico.
