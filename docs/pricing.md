# Pricing — riferimento tecnico

Pricing gestisce fonti del prezzo base, condizioni commerciali, assegnazioni, determinazione e calcolo. Catalogo possiede identità, classificazioni, unità e abilitazioni degli articoli; Business Partner possiede le controparti e i rapporti aziendali; TaxManagement possiede la determinazione e il calcolo fiscale. Per configurare e provare il flusso dall’interfaccia: [Manuale utente, §11](manuale-utente.md#11-pricing).

**Indice:** [F1 Listini](#f1--listini-e-configurazione-aziendale) · [F2 Prezzi](#f2--articoli-e-prezzi-di-listino) · [F3 Politiche](#f3--politiche-e-condizioni-commerciali) · [F4 Assegnazioni](#f4--assegnazioni) · [F5 Determinazione](#f5--determinazione) · [F6 Calcolo](#f6--calcolo-commerciale-e-fiscale) · [API e permessi](#api-e-autorizzazioni) · [Installazione e verifiche](#installazione-e-verifiche).

## F1 — Listini e configurazione aziendale

- Un listino appartiene a un `tenant_id` e a una sola `company_id` immutabile. Il codice è obbligatorio, non generato, univoco per azienda senza distinzione di maiuscole e minuscole (max 50 caratteri); il nome è obbligatorio (max 150), la descrizione è facoltativa.
- Direzione `SALE` o `PURCHASE`, valuta da `foundation.currency`, base `NET` (predefinita) o `GROSS`. Un listino attivo non implica la disponibilità di prezzi.
- Stati: `DRAFT` o `INACTIVE` → `ACTIVE`; `ACTIVE` → `INACTIVE`; qualsiasi stato non archiviato → `ARCHIVED`. L’archiviazione è irreversibile; l’applicazione non elimina fisicamente il listino. `first_activated_at` blocca modifiche a direzione, valuta e base anche dopo la disattivazione.
- `company_pricing_settings` ammette al massimo una riga per azienda. Per ciascuna direzione il predefinito è facoltativo, esplicito, attivo e dello stesso tenant e azienda; va rimosso prima di disattivare o archiviare il listino. Le FK composte tutelano il vincolo anche in concorrenza. Impostazioni e anagrafica usano revisioni ottimistiche (`expectedVersion`, `0` per impostazioni non ancora salvate) e audit nella transazione di scrittura.

## F2 — Articoli e prezzi di listino

- La coppia articolo/unità in un listino è una radice autonoma: versioni e scaglioni hanno revisione indipendente e non salvano la bozza anagrafica. Valuta e base provengono dal listino. Nuove associazioni e pubblicazioni verificano unità ammessa e abilitazione aziendale dell’articolo nella direzione; lo storico resta leggibile dopo un cambio di abilitazione. Un listino archiviato è consultabile, non configurabile.
- Le versioni usano `[valid_from, valid_to)`; `null` indica durata illimitata, la UI mostra l’ultimo giorno incluso. Sono ammesse lacune, non sovrapposizioni pubblicate della stessa coppia. La pubblicazione non chiude implicitamente il precedente: la chiusura è esplicita, tracciata e non retroattiva. Si annulla solo una bozza o una pubblicazione non ancora efficace; un annullamento non rende eliminabile una versione già pubblicata.
- I decimali configurati sono stringhe con al massimo sei cifre frazionarie. Ogni versione ha soglie univoche, inclusa quella a zero, prezzo anche zero e quantità di riferimento positiva. Il *Volume Pricing* usa un solo scaglione per l’intera quantità, non fasce cumulative.
- Le ricerche delle righe e del selettore articolo si svolgono sul server per nome, codice o identificativo alternativo. La lettura dell’audit di dominio è distinta dall’audit amministrativo: i nuovi eventi conservano etichette dell’autore e dell’articolo; per gli eventi precedenti si mostrano riferimenti risolvibili senza riscrivere lo storico.

## F3 — Politiche e condizioni commerciali

- Una politica appartiene a un’azienda e a una direzione, indipendentemente dai listini. Contiene gruppi in sequenza, a selezione esclusiva e con base `BASE_PRICE` o `RUNNING_PRICE`. Sequenza, strategia e base del gruppo sono bloccate dopo la prima pubblicazione nel gruppo.
- Una condizione percentuale di sconto o maggiorazione ha identità e versioni temporali con priorità e criteri tipizzati: AND nella riga, OR fra righe; una riga esplicitamente vuota vale per tutti. Le operazioni contestuali su gruppi e condizioni non salvano la bozza della scheda **Generale** della politica.
- Il produttore coincide con il marchio Catalogo (`brand_id`); la categoria merceologica è distinta dai codici commerciali. Non esiste il criterio `item_family_id`. Non esistono anagrafiche autonome dei gruppi commerciali del Business Partner e i gruppi autorizzativi non li sostituiscono.
- `commercial_category_code` e `commercial_family_code` sono codici facoltativi sull’identità articolo del Catalogo e valgono per tutti i listini. Sono stringhe di massimo 50 caratteri: si rimuovono gli spazi esterni, il vuoto diventa assenza di valore, maiuscole e zeri iniziali restano invariati. Almeno un codice richiede il marchio, anche nei criteri Pricing, dove la corrispondenza è esatta. I suggerimenti provengono dagli articoli del marchio nel tenant; sono ammessi codici nuovi. Le bozze di prezzo leggono i codici correnti; la pubblicazione li copia in sola lettura. Una riclassificazione non riscrive versioni di prezzo pubblicate. I codici sull’identità sono gestiti con i permessi Catalogo.

## F4 — Assegnazioni

- Le assegnazioni di listino e di politica sono indipendenti. Senza controparte sono aziendali; con controparte richiedono un rapporto abilitato nella direzione. La vista Business Partner distingue regole dirette e aziendali: non determina il vincitore.
- Per il listino i filtri di marchio, categoria merceologica, articolo e natura sono in AND; un filtro assente non restringe. Direzione, valuta e base dipendono dal listino. Il fallback è disabilitato salvo scelta esplicita. Per la politica si seleziona una politica o `NO_POLICY` per tutto il rapporto nella direzione; gli eventuali filtri articolo stanno nelle condizioni, non nell’assegnazione. Non ci sono predefiniti di politica nella configurazione aziendale.
- Il periodo è `[valid_from, valid_to)`; l’ultimo giorno in UI è inclusivo. Bozza, pubblicata e annullata sono stati; futura, corrente e scaduta descrivono il periodo. Una pubblicata non è modificabile né eliminabile fisicamente; la sostituzione chiude la precedente e pubblica la successiva nella stessa transazione. La pubblicazione rifiuta sovrapposizioni a parità di contesto e priorità nella stessa azienda e direzione (anche a parità di valuta per i listini). Criteri diversi e livelli specifici/generici possono coesistere. Listini e politiche con assegnazioni pubblicate correnti o future non si possono disattivare o archiviare.

## F5 — Determinazione

1. Verifica azienda, direzione, controparte e articolo operativi, quantità positiva, unità ammessa, valuta e data esplicita. Unità e valuta devono corrispondere esattamente; non ci sono conversioni. Non occorrono documenti né identificativi di listini o politiche in ingresso.
2. Cerca il listino nelle assegnazioni pubblicate valide alla data: prima controparte, poi azienda; entro il livello, priorità decrescente e numero di criteri valorizzati. Un pari merito è un errore. Il predefinito della direzione è l’ultima scelta, se compatibile con la valuta. Seleziona la versione pubblicata in vigore e la soglia maggiore non superiore alla quantità. Il fallback prosegue solo se autorizzato dalla regola e il prezzo manca; zero è valido e non attiva fallback. Ambiguità, listini non operativi e configurazioni incoerenti causano errori, non fallback.
3. Risolve una sola assegnazione di politica, per livello e priorità. `NO_POLICY` ferma la ricerca ed è distinto dall’assenza di assegnazione. Una politica senza condizioni applicabili non eredita condizioni inferiori. I criteri sono confrontati con il listino effettivo e il contesto articolo. La migliore riga applicabile rappresenta la condizione senza duplicarla; nei gruppi esclusivi si ordinano priorità, specificità e soglia, e il pari merito tra condizioni distinte è un errore. I gruppi sono restituiti in sequenza.
4. Restituisce la selezione con importo, quantità di prezzo e percentuali non calcolati né arrotondati. Non calcola imposte e non produce uno snapshot documentale. La traccia è facoltativa, riservata e non persistita. La data seleziona versioni e assegnazioni, ma non ricostruisce anagrafiche, abilitazioni o default non versionati.

## F6 — Calcolo commerciale e fiscale

- Il server ridetermina il prezzo e le condizioni. Divide il prezzo per la quantità di riferimento e calcola l’importo della riga sulla quantità richiesta. Applica le percentuali in sequenza sul valore originario o progressivo, secondo il gruppo. Lo zero è valido; un effettivo negativo è rifiutato.
- Il totale commerciale è arrotondato a livello riga alla scala della valuta abilitata (`foundation.currency.minor_units`); i movimenti monetari derivano dalla differenza fra progressivi arrotondati. La precisione esposta per unità non altera il totale. In `pricing.company_pricing_settings`, `unit_price_scale` è un intero da 0 a 18 (default 6); `amount_rounding_mode` ammette solo `HALF_UP` (default). Gli stessi default si applicano in assenza della riga aziendale. Sono campi di storage: l’API delle impostazioni aziendali e la UI non ne espongono la modifica. Un eventuale contratto amministrativo deve mantenere revisione e audit. Queste impostazioni non governano l’arrotondamento fiscale.
- L’importo mantiene la base `NET` o `GROSS`. [TaxManagement](taxmanagement.md#5-fatti-autorevoli-e-determinazione) è l’unico titolare di imponibile, imposta e scorporo; il calcolo integrato è limitato alla fiscalità italiana domestica ordinaria supportata e alla valuta EUR. I fatti fiscali e la data fiscale sono espliciti; l’identità di azienda, controparte, articolo e direzione deriva dal contesto commerciale e ogni duplicato fornito deve coincidere. Fatti mancanti, trattamenti non supportati o regole fiscali non determinate non generano un’aliquota zero di ripiego.
- Il calcolo non scrive listini, condizioni o documenti. Lo snapshot versionato (`schema_version = 1`) è restituito a chi ha accesso al dettaglio, conserva contesto, riferimenti e valori e non ha una propria tabella: spetta a un futuro documento consumatore conservarlo. Senza permesso di dettaglio il risultato economico resta disponibile agli utenti autorizzati al calcolo, ma senza snapshot, politica o condizioni dettagliate.

## API e autorizzazioni

Base `/api/pricing`; il Super Admin globale indica `tenantId` secondo il contratto comune. Per un ruolo tenant, azione e azienda devono essere autorizzate dallo stesso ruolo attivo, assegnato direttamente o tramite gruppo. I lookup contestuali non concedono accesso alle anagrafiche autonome. Nessuna assegnazione automatica dei permessi ai ruoli.

| Risorsa | Percorsi e operazioni principali (relativi alla base) |
|---|---|
| Listini | `GET /lookups` (aziende, azioni, valute); `GET` e `POST /price-lists` (ricerca e creazione); `GET` e `PUT /price-lists/{id}`; `POST` su `activate`, `deactivate`, `archive` sotto la risorsa. |
| Configurazione | `GET` e `PUT /companies/{companyId}/settings`; il `PUT` sostituisce entrambi i predefiniti (`null` rimuove quello della direzione). `GET /companies/{companyId}/default-options` ricerca listini attivi per direzione. |
| Prezzi | `/price-lists/{listId}/items` (righe, opzioni e audit); sotto la riga, `at-date` e `versions` (storico, bozza, scaglioni e azioni di ciclo di vita). |
| Politiche | `/policies` (anagrafica); sotto la politica, `groups`, `conditions` e `audit`; sotto la condizione, `versions` per valori e criteri. |
| Assegnazioni | `/price-list-assignments`, `/policy-assignments` (ricerca, creazione, modifica della bozza, pubblicazione, sostituzione e audit). |
| Determinazione | `POST /determination`, `/determination/batch`, `/determination/simulate`; `GET /determination/lookups`. |
| Calcolo | `POST /calculation/commercial` con `pricing`; `/calculation` richiede anche `tax_context`; `/calculation/simulate` lo ammette facoltativo. `/calculation/batch` accetta da 1 a 100 righe dello stesso contesto commerciale; `tax_contexts`, se presente, ha una voce per indice e un solo tipo di imposta per il lotto. |

Il contesto di determinazione usa `company_id`, `direction`, `business_partner_id`, `currency_code`, `pricing_date`, con `include_trace` facoltativo; la riga contiene `item_id`, `unit_of_measure_id`, `quantity`. Per il batch le righe vanno in `lines`. Il client non fornisce importi, aliquote o esiti di determinazione al calcolo. Gli errori di calcolo di dominio restituiscono HTTP 422 con stadio `DETERMINATION`, `COMMERCIAL` o `TAX`; `line_index` identifica la riga quando disponibile, senza risultati parziali.

| Famiglia permessi | Azioni |
|---|---|
| `pricing.price_lists` | `read`, `create`, `update`, `activate`, `deactivate`, `archive` |
| `pricing.settings` | `read`, `update` |
| `pricing.price_list_items` | `read`, `create`, `update`, `delete` |
| `pricing.price_versions` | `publish`, `close`, `cancel` |
| `pricing.policies` | `read`, `create`, `update`, `activate`, `deactivate`, `archive` |
| `pricing.conditions` | `read`, `create`, `update`, `delete`, `publish`, `close`, `cancel` |
| `pricing.price_list_assignments`, `pricing.policy_assignments` | `read`, `create`, `update`, `delete`, `publish`, `close`, `cancel` |
| `pricing.determination` | `execute`, `simulate`, `trace` |
| `pricing.calculation` | `execute`, `simulate`, `breakdown.read` |

Il calcolo richiede anche il permesso di determinazione corrispondente (esecuzione o simulazione); la traccia del calcolo richiede sia `pricing.determination.trace` sia `pricing.calculation.breakdown.read`. Il calcolo con imposte esegue inoltre i controlli di autorizzazione di TaxManagement.

## Installazione e verifiche

- **Nuova installazione:** l’ingresso è [`database/foundation.sql`](../database/foundation.sql), che include direttamente una sola volta il frammento finale [`database/pricing.sql`](../database/pricing.sql). Non è una catena di migrazioni F1–F6. Il catalogo permessi è senza righe tenant fino all’inizializzazione applicativa; non vengono creati listini o configurazioni aziendali di esempio.
- **Database già installato:** non rieseguire la foundation, il frammento Pricing o migrazioni già applicate. Le migrazioni storiche sono archiviate privatamente: per un upgrade da uno stato precedente, identificare lo stato installato e usare solo un percorso di migrazione esplicitamente approvato, con checkpoint di rollback.
- **Contratti storici di upgrade, non istruzioni da eseguire:** la conversione delle classificazioni riportava a testo i riferimenti e le copie storiche prima di ritirare le tabelle dedicate, senza inferire assegnazioni correnti dallo storico; ambiguità o permessi obsoleti ancora assegnati causavano rollback. L’upgrade F6 dei permessi estendeva `foundation.permission.permission_system_code_check` e materializzava le tre definizioni per ogni tenant esistente, anche disabilitato, senza assegnarle ai ruoli e con rollback su collisione, anche con codici custom. L’upgrade separato di arrotondamento aggiungeva i due campi senza creare righe o cambiare le revisioni.
- **Prove locali:** dalla root, su risorse effimere, il [runner HTTP Pricing](../tests/application/run_pricing_proof.py) richiede `--backend-image <immagine>`; indicare anche `--frontend-image <immagine>` per i casi Chromium applicabili. Per l’anagrafica e le configurazioni aggiungere `--items --conditions --assignments`; eseguire le campagne mirate `--determination` e `--calculation` in invocazioni distinte. Le prove isolate non equivalgono a una verifica su un ripristino di produzione.
