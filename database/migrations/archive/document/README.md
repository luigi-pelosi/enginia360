# Archivio delle migrazioni DocumentManagement

Le tre migrazioni già applicate e i tre frammenti da esse inclusi sono conservati senza modifiche. La struttura delle directory mantiene funzionanti gli include relativi **nelle sole prove storiche isolate**. Verificare l'integrità con `sha256sum -c SHA256SUMS` da questa directory.

Per una nuova installazione usare [la baseline generale](../../../foundation.sql), che include [il frammento consolidato](../../../document_foundation.sql). Non rieseguire la baseline o i file archiviati sul database già aggiornato. Vedi la [guida tecnica](../../../../docs/documentmanagement.md#installazione-e-prove).
