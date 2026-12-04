-- Aggiornamento manuale additivo dal checkpoint ad997ab; eseguire una sola volta.
-- psql -X -v ON_ERROR_STOP=1 -U postgres -d <database> -f database/migrations/20261202_documentmanagement.sql
-- La migrazione non assegna permessi ai ruoli e non crea configurazioni aziendali.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog;
SELECT pg_catalog.pg_advisory_xact_lock(3607902026);

DO $guard$
BEGIN
    IF current_user <> 'postgres' THEN
        RAISE EXCEPTION 'La migrazione deve essere eseguita come postgres';
    END IF;
    IF to_regnamespace('document') IS NOT NULL THEN
        RAISE EXCEPTION 'Lo schema document esiste già: migrazione non applicabile';
    END IF;
END;
$guard$;

-- Impedisce inserimenti concorrenti di tenant e definizioni durante il passaggio.
LOCK TABLE foundation.tenant IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE foundation.permission IN ACCESS EXCLUSIVE MODE;

DO $permissions$
DECLARE
    old_predicate text;
    code_literals text;
    document_codes constant text[] := ARRAY[
        'document-types.read',
        'document-company-settings.read', 'document-company-settings.create', 'document-company-settings.update',
        'document-sales-settings.read', 'document-sales-settings.create', 'document-sales-settings.update', 'document-sales-settings.delete',
        'document-purchasing-settings.read', 'document-purchasing-settings.create', 'document-purchasing-settings.update', 'document-purchasing-settings.delete',
        'document-series.read', 'document-series.create', 'document-series.update', 'document-series.delete',
        'document-sequences.read', 'document-allocations.read', 'document-simulation.simulate'
    ];
BEGIN
    SELECT pg_get_expr(conbin, conrelid) INTO old_predicate
    FROM pg_constraint
    WHERE conrelid = 'foundation.permission'::regclass AND conname = 'permission_system_code_check'
        AND contype = 'c' AND convalidated AND NOT connoinherit;
    -- Hash della predicazione decompilata del checkpoint, verificata su PostgreSQL 18.
    IF encode(sha256(convert_to(old_predicate, 'UTF8')), 'hex') IS DISTINCT FROM
        'b7b509b5cbf8cec5826b57af9715725b380d79a548e466fe8cc67db12d43ca37' THEN
        RAISE EXCEPTION 'Vincolo catalogo permessi predecessore inatteso: migrazione annullata';
    END IF;
    -- Promuovere una definizione personalizzata potrebbe attivare grant preesistenti.
    IF EXISTS (SELECT 1 FROM foundation.permission WHERE code = ANY(document_codes)) THEN
        RAISE EXCEPTION 'Collisione con definizioni di permesso DocumentManagement preesistenti';
    END IF;
    SELECT string_agg(format('%L::text', code), ', ' ORDER BY ordinal) INTO code_literals
    FROM unnest(document_codes) WITH ORDINALITY AS definitions(code, ordinal);
    ALTER TABLE foundation.permission DROP CONSTRAINT permission_system_code_check;
    EXECUTE format('ALTER TABLE foundation.permission ADD CONSTRAINT permission_system_code_check CHECK (%s OR (code = ANY (ARRAY[%s])))',
        old_predicate, code_literals);
    INSERT INTO foundation.permission(tenant_id, code, name, is_system)
    SELECT tenant.id, definition.code, definition.code, true
    FROM foundation.tenant tenant CROSS JOIN unnest(document_codes) definition(code);
END;
$permissions$;

\ir ../document.sql

COMMIT;
