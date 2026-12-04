-- Correzione del catalogo di sistema condivisa da baseline e migrazione.
-- Blocca nuove allocazioni mentre cambia il contesto richiesto.
LOCK TABLE document.document_number_allocations IN SHARE MODE;
LOCK TABLE document.document_types IN ACCESS EXCLUSIVE MODE;

DO $workshop_sales$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'document.document_types'::regclass
          AND tgname = 'system_document_type_immutable' AND tgenabled = 'O'
    ) THEN
        RAISE EXCEPTION 'Protezione del catalogo documentale inattesa';
    END IF;
    IF EXISTS (
        SELECT 1 FROM document.document_number_allocations a
        JOIN document.document_types t ON t.id = a.document_type_id
        WHERE t.code = 'WORKSHOP_ORDER'
    ) THEN
        RAISE EXCEPTION 'WORKSHOP_ORDER ha già numerazioni assegnate: lo storico non viene riclassificato';
    END IF;

    ALTER TABLE document.document_types DISABLE TRIGGER system_document_type_immutable;
    UPDATE document.document_types
    SET commercial_context_type = 'SALES', updated_at = statement_timestamp()
    WHERE code = 'WORKSHOP_ORDER' AND is_system AND domain = 'WORKSHOP'
      AND direction = 'INTERNAL' AND commercial_context_type = 'NONE'
      AND numbering_mode = 'INTERNAL' AND numbering_namespace = 'WORKSHOP_ORDER';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Stato precedente di WORKSHOP_ORDER inatteso';
    END IF;
    ALTER TABLE document.document_types ENABLE TRIGGER system_document_type_immutable;
END;
$workshop_sales$;
