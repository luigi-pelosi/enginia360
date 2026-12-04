-- Applicare una sola volta dopo 20261202_documentmanagement.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = pg_catalog;
\ir ../document_workshop_sales.sql
COMMIT;
