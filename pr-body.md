## Implementato

- Aggiunto un retry bounded per le sole letture GitHub idempotenti del gate di auto-merge: massimo tre tentativi con ritardi 250/750 ms.
- Riconosciuti soltanto errori transitori 5xx, timeout e errori di rete transitori; errori di autorizzazione, validazione e ogni mutazione restano fail-closed.
- Applicato l’adapter alle letture di PR, review, check, workflow/job e alla lista file del controllo tests-only, preservando l’adattamento corpus senza dipendenza runtime hard da `vitestCheck.mjs`.
- Aggiunti test deterministici per retry bounded e mancato retry degli errori permanenti; `node --check` e i test gate/workflow passano (13/13).

## Non implementato (ancora)

- Variante sito dello stesso fix: blocked: il worktree sito non contiene il `.git/info/pii-blocklist.txt` richiesto dal controllo PII per-clone prima del commit; la patch locale è pronta ma non viene pubblicata né aggirata finché il controllo obbligatorio non è disponibile.
