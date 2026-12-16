# DocumentManagement — Foundation e Structure

[Confini e proprietà](#confini-e-proprietà) · [Configurazione e risoluzione](#configurazione-e-risoluzione) · [Numerazione](#numerazione) · [API e permessi](#api-e-permessi) · [Document Structure](#fase-2--document-structure) · [Document Lifecycle](#fase-3--document-lifecycle) · [Installazione e prove](#installazione-e-prove)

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

## Fase 2 — Document Structure

I percorsi operativi **Vendite → Nuovo documento** e **Acquisti → Nuovo documento** sono distinti da **Impostazioni → Documenti**. La rotta stabilisce le tipologie attive ammesse: Vendite include il dominio `SALES` e l'**Ordine di officina**, che conserva il dominio `WORKSHOP`, la direzione interna e il contesto commerciale di vendita. Acquisti include solo il dominio `PURCHASE`. La scelta è obbligatoria e la tipologia non è modificabile in maschera. Le bozze sono separate per tipologia, area, utente e tenant. L'anteprima non registra un documento, non modifica le anagrafiche e non prenota numeri. Il riepilogo è strutturale, non economico.

- **Compilazione guidata:** il modale iniziale contiene solo **Intestazione** e **Soggetti**. Il profilo di azienda e tipologia governa campi visibili, obbligatori, valori iniziali e ruoli richiesti. **Applica** trasferisce i dati nei riquadri editabili della bozza di lavoro; la chiusura senza conferma non li trasferisce. I passi non inviano anteprime né salvano il documento. Il recupero nella stessa scheda conserva la bozza e lo stato del modale; l'anteprima mantiene la validazione server.
- **Identità e perimetro:** UUID tecnici indipendenti da numero interno, eventuale numero esterno e riferimenti alle allocazioni della Foundation. `DocumentContext` mantiene tenant, azienda, tipologia, organizzazioni commerciali, sede e data. La direzione rimane indipendente dal contesto. La testata prevede audit e revisione ottimistica; il repository del futuro aggregate applicherà il confronto della revisione nella stessa scrittura.
- **Soggetti:** la sorgente identifica esclusivamente l'azienda titolare o un Business Partner del tenant; l'indirizzo selezionato deve appartenere al soggetto e può differire per ruolo. Cardinalità e obbligatorietà dei ruoli sono del singolo aggregate. Gli snapshot JSON tipizzati/versionati conservano quanto acquisito, senza rileggere anagrafiche per ricostruire lo storico.
- **Oggetto:** non fa parte della testata di alcuna tipologia. Eventuali regole di personalizzazione precedenti per questo campo vengono ignorate in lettura e in anteprima, senza alterare lo storico.
- **Lingua documento:** la selezione usa le lingue dell'interfaccia. Una nuova bozza riceve il valore predefinito della configurazione aziendale o, se assente, la lingua dell'interfaccia in uso. Il cambio di lingua dell'interfaccia non modifica le bozze recuperate e non traduce il contenuto del documento.
- **Righe:** posizioni incrementali di 10; `ITEM` conserva identità logistica, snapshot Catalogo e quantità in unità documentale e base, oltre a codice e descrizione commerciali indipendenti. `TEXT` ha una descrizione e visibilità `PUBLIC` o `INTERNAL`, senza articolo, quantità o note accessorie. Note pubbliche e interne sono distinte anche per testata e riga articolo.
- **Quantità ed economia:** quantità, fattore e importi sono decimali esatti, con trasporto delle quantità come stringhe. Il fattore acquisito dal Catalogo e le quantità calcolate appartengono alla riga. In assenza di una politica di arrotondamento, una conversione non rappresentabile esattamente alle precisioni previste viene rifiutata. `Money`, `UnitPrice`, importi di riga e totali sono contratti: la valorizzazione non è eseguita.
- **Persistenza specializzata:** mapping e snapshot sono comuni; tabelle, operazioni e regole appartengono al singolo aggregate. `SalesQuotation` è dimostrativo nelle verifiche, non un aggregate operativo pubblicato. Non ci sono tabelle documentali universali, Item Cross References, registro o relazioni. In futuro `WorkshopManagement` garantirà che ogni riga e il relativo job appartengano allo stesso ordine; i job non sono introdotti adesso.

| API sotto `/api/document/structure` | Contratto |
| --- | --- |
| `GET /companies` | Aziende con l'azione di anteprima; ricerca paginata |
| `GET /sales/options`, `GET /purchases/options` | Riferimenti minimi; le tipologie sono filtrate per area prima di conteggio e paginazione |
| `POST /sales/preview`, `POST /purchases/preview` | Applica lo stesso filtro di area, valida contesto, impostazioni, soggetti e righe; restituisce `OPERATIONAL` o `PUBLIC` |

Le API generiche `/options` e `/preview` restano compatibili, ma non sono usate dai percorsi operativi per area.

Il permesso **`document-structure.preview`** è aziendale; non abilita la simulazione numerica né la consultazione amministrativa delle anagrafiche. `PUBLIC` è una proiezione autenticata sul server, non un endpoint anonimo: non contiene righe interne, note interne, identità logistiche o numeri di riga interni. I dati pubblici digitati dall'operatore restano pubblici; usare le note interne per informazioni riservate. Pubblicazione, stampe, esportazioni, lifecycle e motore economico non fanno parte di questa fase.

## Fase 3 — Document Lifecycle

**Proposta da confermare, non implementata.** Usare `SALES_QUOTATION` come prima tipologia: è già selezionabile in Vendite e dispone di un aggregate dimostrativo nelle verifiche. La prima consegna riguarda il ciclo di vita, non un preventivo valorizzato o pronto da inviare.

1. **Salva bozza:** persistere testata, soggetti e righe nel dominio vendite con un ID tecnico stabile. La bozza si riapre e si modifica con controllo della revisione. Proposta: consentire bozze incomplete, imponendo subito contesto e integrità dei dati presenti.
2. **Conferma:** verificare obbligatorietà e ammissibilità, consolidare gli snapshot e bloccare la modifica diretta. La numerazione usa l'evento configurato: `ON_CREATION` al primo salvataggio, `ON_CONFIRMATION` alla conferma; `ON_ISSUE` resta sospeso finché non è disponibile l'emissione. Salvataggio, allocazione se dovuta e audit avvengono nella stessa transazione. L'anteprima non consuma progressivi.
3. **Annulla:** conservare documento, motivazione, storico ed eventuale numero già assegnato. Non riutilizzare il numero.

**Verifica prevista:** salvataggio e riapertura da una nuova sessione, conferma rifiutata se mancano dati obbligatori, rifiuto di revisioni obsolete e accessi fuori azienda, conferma ripetuta senza doppia allocazione e rollback di documento e progressivo su errore. Restano fuori prezzi, imposte, stampe, invio, movimenti di magazzino e derivazioni.

## Installazione e prove

La configurazione aziendale è specifica per azienda e tipologia. **Generale** mantiene la numerazione e il sezionale; **Personalizzazione** regola i campi di testata, i valori iniziali e i ruoli aggiuntivi. Azienda, data e organizzazione commerciale prevista dalla tipologia non sono configurabili. L'`ISSUER` è obbligatorio sia in `SALES` sia in `PURCHASE`: l'editor lo propone come azienda del documento, in prima posizione tra gli altri ruoli partner, senza sovrascrivere una scelta esplicita. In `SALES` sono obbligatori anche `SOLD_TO`, `SHIP_TO`, `BILL_TO` e `PAYER`; in `PURCHASE` lo è `SUPPLIER`. Un flag aggiuntivo rende visibile e obbligatorio il ruolo nell'editor. L'anteprima server controlla i ruoli obbligatori trasmessi e non li genera. L'editor Vendite completa i ruoli derivati a partire dal Cliente ordinante o in sua assenza dal Destinatario merce, preservando le scelte esplicite. Queste regole non salvano il documento e non assegnano un numero.

Per un database già alla Fase 2, applicare `database/document_company_customization.sql` con `psql -X -1 -v ON_ERROR_STOP=1 -f database/document_company_customization.sql`. Il frammento è incluso anche nella baseline. Le configurazioni esistenti partono senza regole aggiuntive; non vengono modificati sezionali, revisioni o permessi.

Per un **database nuovo**, eseguire [la baseline generale](../database/foundation.sql) come descritto in [Nuova installazione](foundation.md#nuova-installazione). La baseline include una sola volta [`database/document_foundation.sql`](../database/document_foundation.sql) nella propria transazione. Il frammento contiene schema, vincoli, funzioni, trigger, privilegi e i 15 tipi di sistema nel loro stato finale. Non crea configurazioni, sezionali o concessioni di permessi per aziende o tenant.

Per un **database esistente alla Fase 1**, applicare solo [`document_structure.sql`](../database/document_structure.sql) dopo un checkpoint e la prova su copia. Usare `psql -X -1 -v ON_ERROR_STOP=1 -U postgres -d <database> -f database/document_structure.sql`. Lo stesso file è incluso dalla baseline nella sua transazione. Aggiunge la definizione del permesso ai tenant esistenti, senza concederlo ai ruoli e senza creare tabelle. Rifiuta una base diversa, collisioni con definizioni esistenti e la seconda applicazione.

Gli [SQL storici](../database/migrations/archive/document/README.md) e le loro dipendenze sono conservati con checksum per riprodurre le prove della Foundation; non rieseguirli sull'installazione aggiornata. Un tag Git ripristina il sorgente, non il database: un eventuale recupero dei dati richiede un checkpoint compatibile e la valutazione delle scritture successive.

Prove isolate: confronto tra baseline nativa, loader e catena storica; API con sessione e CSRF; verifica dei percorsi Impostazioni e Documenti in Chromium. Il checkpoint del rilascio resta in `/root/.config/enginia360/releases/`, fuori dal repository.

```sh
DOCUMENT_DB_TESTS=1 python3 -m unittest tests.database.test_document_phase1 tests.database.test_document_phase2 -v
python tests/application/run_document_proof.py --backend-image IMMAGINE_API --frontend-image IMMAGINE_WEB --engine
```
