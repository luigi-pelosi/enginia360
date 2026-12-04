-- Applicare una sola volta dopo le migrazioni DocumentManagement precedenti.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog;
\ir ../document_debit_notes.sql
COMMIT;
