-- Estensione additiva della configurazione aziendale documentale.
-- Eseguire nella stessa transazione della baseline o con psql -X -1 -v ON_ERROR_STOP=1.
SELECT pg_advisory_xact_lock(3607902026);
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE document.company_document_settings
    ADD COLUMN customization jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD CONSTRAINT company_document_customization_object CHECK (jsonb_typeof(customization) = 'object');

COMMENT ON COLUMN document.company_document_settings.customization IS
    'Regole di presentazione, obbligatorietà e valori iniziali per azienda e tipologia; oggetto vuoto: comportamento standard.';
