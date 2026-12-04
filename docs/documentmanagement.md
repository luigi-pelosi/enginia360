# DocumentManagement — Fase 1

[Confini e proprietà](#confini-e-proprietà) · [Configurazione e risoluzione](#configurazione-e-risoluzione) · [Numerazione](#numerazione) · [API e permessi](#api-e-permessi) · [Installazione e prove](#installazione-e-prove)

## Confini e proprietà

`DocumentManagement` configura tipologie, abilitazioni e numerazione. Non crea documenti operativi. `OrganizationId` nel contesto documentale è l'identità di `foundation.tenant`; non esiste una seconda organizzazione. L'azienda è titolare del documento e del sezionale. Le organizzazioni di vendita e acquisto, la copertura acquisti e le sedi restano di competenza della struttura organizzativa. Le identità sono riusate tramite il suo contratto di applicabilità; le associazioni commerciali non conferiscono permessi agli utenti.

La tipologia stabilisce il contesto richiesto: vendita con sola organizzazione di vendita, acquisto con sola organizzazione di acquisto, o nessun contesto commerciale. Per gli acquisti centralizzati ogni azienda ha una propria configurazione, anche quando si usa la stessa organizzazione di acquisto. Se la copertura acquisti è limitata a sedi selezionate, un documento deve indicare una sede coperta.

## Configurazione e risoluzione

- **Tipologie:** 15 tipologie globali di sistema. La configurazione non cambia la loro semantica. `WORKSHOP_ORDER` richiede un'organizzazione di vendita; rimane di dominio Officina, con direzione e numerazione interne. Fatture, note di credito e note di addebito di vendita usano l'ambito comune `SALES_BILLING`, senza condividere il contatore. Le note di addebito in acquisto mantengono il numero del fornitore e possono avere un protocollo interno separato.
- **Azienda:** una configurazione per azienda e tipologia; l'azienda controlla abilitazione, evento di numerazione, eventuale numerazione manuale e protocollo interno per i tipi con numero esterno.
- **Vendita e acquisti:** un override per organizzazione commerciale e configurazione aziendale. Un override assente eredita; un override disattivato impedisce l'uso. Nessun override può riattivare una configurazione aziendale disattivata.
- **Sezionali:** un sezionale appartiene a un'azienda e a una tipologia; può limitare l'uso a una sede, a un intervallo inclusivo di date e a organizzazioni esplicite. Senza assegnazioni commerciali è condiviso fra le organizzazioni compatibili. Il default è una preferenza, non un'autorizzazione.

La risoluzione usa, nell'ordine: sezionale esplicito, default commerciale, default aziendale compatibile, unico sezionale della sede, unico sezionale generico. Un esplicito inammissibile o un default commerciale incompatibile falliscono; il default aziendale incompatibile non partecipa. Più candidati alla stessa priorità producono ambiguità, non una scelta arbitraria.

## Numerazione

Il formato consente `{code}`, `{yyyy}`, `{MM}` e `{seq}`. Il progressivo è obbligatorio. Il reset annuale richiede l'anno; il reset mensile richiede anno e mese. Esempio: `{code}/{yyyy}/{seq}` → `FV-RIC/2026/00001`. `NEVER` usa il periodo `GLOBAL`, `YEARLY` l'anno, `MONTHLY` anno e mese. Aziende e sezionali diversi mantengono contatori distinti; più organizzazioni che condividono un sezionale usano il medesimo contatore per periodo.

L'anteprima non prenota né avanza il contatore. L'assegnazione definitiva è un servizio applicativo interno da invocare nella **stessa transazione del futuro documento**, dopo la sua autorizzazione. Registro e progressivo sono atomici. Una chiave di idempotenza ripetuta deve corrispondere alla stessa richiesta; non può assegnare un secondo numero a un documento e ruolo già registrati. L'univocità del numero formattato è per azienda, namespace e ruolo, anche tra tipologie diverse. Il registro è immutabile. Il numero esterno rimane del fornitore; l'eventuale protocollo interno è distinto e non lo sostituisce.

Non si configurano qui listini, sconti, imposte o pagamenti. PricingManagement non usa ancora le organizzazioni commerciali come criteri: l'integrazione con il contesto prezzo è da completare con il motore economico, senza aggiungere riferimenti Pricing alle configurazioni documentali.

## API e permessi

La navigazione è **Impostazioni → Documenti**, con permessi indipendenti in ciascuna sottosezione. Le API usano le policy applicative e l'identità fresca; nelle operazioni aziendali l'azione e l'azienda devono provenire dallo stesso ruolo attivo. I nuovi permessi di sistema non sono assegnati automaticamente. Il catalogo delle tipologie è globale e solo in lettura; i record aziendali, compresi sequenze e registro, sono accessibili nel solo tenant e nelle sole aziende autorizzate.

| Risorsa sotto `/api/document` | Azioni |
| --- | --- |
| `document-types` | `read` |
| `document-company-settings` | `read`, `create`, `update` |
| `document-sales-settings`, `document-purchasing-settings` | `read`, `create`, `update`, `delete` |
| `document-series` | `read`, `create`, `update`, `delete` |
| `document-sequences`, `document-allocations` | `read` |
| `simulate` | `document-simulation.simulate` |

Le liste e i selettori contestuali sono paginati e filtrati sul server. L'aggiornamento e l'eliminazione richiedono la revisione originale (`expectedVersion`); la sostituzione delle assegnazioni di un sezionale esistente è autonoma e non salva il resto della bozza. Le mutazioni acquisiscono prima e dopo dal database e registrano l'audit nella transazione della scrittura. Non esiste un endpoint pubblico per allocare, rettificare o cancellare i numeri.

## Installazione e prove

Per un **database nuovo**, eseguire [la baseline generale](../database/foundation.sql) come descritto in [Nuova installazione](foundation.md#nuova-installazione). La baseline include una sola volta [`database/document_foundation.sql`](../database/document_foundation.sql) nella propria transazione. Il frammento contiene schema, vincoli, funzioni, trigger, privilegi e i 15 tipi di sistema nel loro stato finale. Non crea configurazioni, sezionali o concessioni di permessi per aziende o tenant.

Il **database esistente** ha già ricevuto le tre migrazioni documentali: il consolidamento non richiede SQL, aggiornamenti ai dati o riavvii. Gli [SQL storici](../database/migrations/archive/document/README.md) e le loro dipendenze sono conservati con checksum per riprodurre le prove, non per l'installazione ordinaria. Un aggiornamento da una versione più vecchia richiede una procedura verificata sul suo stato di partenza. Un tag Git ripristina il sorgente, non il database: un eventuale recupero dei dati richiede un checkpoint compatibile e la valutazione delle scritture successive.

Prove isolate: confronto tra baseline nativa, loader e catena storica; API con sessione e CSRF; percorso amministrativo in Chromium.

```sh
DOCUMENT_DB_TESTS=1 python3 -m unittest tests.database.test_document_phase1 -v
python tests/application/run_document_proof.py --backend-image IMMAGINE_API --frontend-image IMMAGINE_WEB --engine
```
