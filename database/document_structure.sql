-- Fase 2: installazione nella baseline o aggiornamento con psql -X -1 -v ON_ERROR_STOP=1 -f.
-- Nessuna tabella operativa, nessun dato dimostrativo e nessuna assegnazione ai ruoli.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog;
SELECT pg_catalog.pg_advisory_xact_lock(3607902026);

LOCK TABLE foundation.tenant IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE foundation.permission IN ACCESS EXCLUSIVE MODE;

DO $structure_permissions$
DECLARE
    new_code constant text := 'document-structure.preview';
    old_predicate text;
BEGIN
    SELECT pg_get_expr(conbin, conrelid) INTO old_predicate
    FROM pg_constraint
    WHERE conrelid = 'foundation.permission'::regclass AND conname = 'permission_system_code_check'
        AND contype = 'c' AND convalidated AND NOT connoinherit;

    -- Impronta del predicato della Fase 1 consolidata su PostgreSQL 18.
    IF encode(sha256(convert_to(old_predicate, 'UTF8')), 'hex') IS DISTINCT FROM
        'adc779e86139ed7c8b4b6d2beaa4564e5ec849b38843e17912e509ee7b6e6d4d' THEN
        RAISE EXCEPTION 'Vincolo catalogo permessi predecessore inatteso: migrazione annullata';
    END IF;
    IF EXISTS (SELECT 1 FROM foundation.permission WHERE code = new_code) THEN
        RAISE EXCEPTION 'Collisione con definizioni di permesso Document Structure preesistenti';
    END IF;

    ALTER TABLE foundation.permission DROP CONSTRAINT permission_system_code_check;
    EXECUTE format('ALTER TABLE foundation.permission ADD CONSTRAINT permission_system_code_check CHECK (%s OR code = %L)',
        old_predicate, new_code);
    INSERT INTO foundation.permission(tenant_id, code, name, is_system, is_enabled)
    SELECT id, new_code, new_code, true, true FROM foundation.tenant;
END;
$structure_permissions$;
