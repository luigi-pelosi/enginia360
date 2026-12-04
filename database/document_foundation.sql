-- DocumentManagement Fase 1: configurazione documentale, contatori e registro.
-- Frammento canonico incluso dalla baseline per nuove installazioni.
CREATE SCHEMA document AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA document FROM PUBLIC;
GRANT USAGE ON SCHEMA document TO enginia360_app;

CREATE TABLE document.document_types (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code varchar(50) NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
    name varchar(150) NOT NULL CHECK (name ~ '[^[:space:]]'),
    description text,
    domain varchar(20) NOT NULL CHECK (domain IN ('SALES', 'PURCHASE', 'INVENTORY', 'WORKSHOP', 'ACCOUNTING')),
    direction varchar(10) NOT NULL CHECK (direction IN ('OUTBOUND', 'INBOUND', 'INTERNAL')),
    commercial_context_type varchar(10) NOT NULL CHECK (commercial_context_type IN ('NONE', 'SALES', 'PURCHASE')),
    numbering_mode varchar(10) NOT NULL CHECK (numbering_mode IN ('INTERNAL', 'EXTERNAL', 'NONE')),
    numbering_namespace varchar(50) NOT NULL CHECK (numbering_namespace ~ '^[A-Z][A-Z0-9_]*$'),
    is_system boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (domain NOT IN ('SALES', 'PURCHASE') OR commercial_context_type = domain)
);

CREATE TABLE document.document_series (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL REFERENCES document.document_types(id),
    site_id uuid,
    code varchar(50) NOT NULL CHECK (code ~ '[^[:space:]]'),
    name varchar(150) NOT NULL CHECK (name ~ '[^[:space:]]'),
    number_format varchar(255) NOT NULL CHECK (number_format ~ '[^[:space:]]'),
    number_padding integer NOT NULL CHECK (number_padding BETWEEN 1 AND 18),
    reset_policy varchar(10) NOT NULL CHECK (reset_policy IN ('NEVER', 'YEARLY', 'MONTHLY')),
    starting_number bigint NOT NULL CHECK (starting_number BETWEEN 1 AND 9007199254740991),
    increment_by integer NOT NULL CHECK (increment_by >= 1),
    valid_from date,
    valid_to date,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
    UNIQUE (company_id, document_type_id, code),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, company_id, document_type_id, id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id),
    FOREIGN KEY (tenant_id, company_id, site_id) REFERENCES foundation.site(tenant_id, company_id, id)
);

CREATE TABLE document.company_document_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL REFERENCES document.document_types(id),
    default_series_id uuid,
    numbering_trigger varchar(20) CHECK (numbering_trigger IN ('ON_CREATION', 'ON_CONFIRMATION', 'ON_ISSUE')),
    allow_manual_numbering boolean NOT NULL DEFAULT false,
    internal_registration_enabled boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    UNIQUE (company_id, document_type_id),
    UNIQUE (tenant_id, company_id, document_type_id, id),
    FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, default_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id)
);

CREATE TABLE document.sales_organization_document_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL,
    company_document_setting_id uuid NOT NULL,
    sales_organization_id uuid NOT NULL,
    default_series_id uuid,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    UNIQUE (company_document_setting_id, sales_organization_id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, company_document_setting_id)
        REFERENCES document.company_document_settings(tenant_id, company_id, document_type_id, id),
    FOREIGN KEY (tenant_id, company_id, sales_organization_id)
        REFERENCES foundation.sales_organization(tenant_id, company_id, id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, default_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id)
);

CREATE TABLE document.purchasing_organization_document_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL,
    company_document_setting_id uuid NOT NULL,
    purchasing_organization_id uuid NOT NULL,
    default_series_id uuid,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    UNIQUE (company_document_setting_id, purchasing_organization_id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, company_document_setting_id)
        REFERENCES document.company_document_settings(tenant_id, company_id, document_type_id, id),
    FOREIGN KEY (tenant_id, purchasing_organization_id)
        REFERENCES foundation.purchasing_organization(tenant_id, id),
    -- La copertura viene sostituita in transazione dal dominio proprietario.
    CONSTRAINT purchasing_settings_coverage_fkey FOREIGN KEY (tenant_id, purchasing_organization_id, company_id)
        REFERENCES foundation.purchasing_organization_company(tenant_id, purchasing_organization_id, company_id)
        DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (tenant_id, company_id, document_type_id, default_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id)
);

CREATE TABLE document.document_series_sales_organizations (
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL,
    document_series_id uuid NOT NULL,
    sales_organization_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_series_id, sales_organization_id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, document_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, company_id, sales_organization_id)
        REFERENCES foundation.sales_organization(tenant_id, company_id, id)
);

CREATE TABLE document.document_series_purchasing_organizations (
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL,
    document_series_id uuid NOT NULL,
    purchasing_organization_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_series_id, purchasing_organization_id),
    FOREIGN KEY (tenant_id, company_id, document_type_id, document_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, purchasing_organization_id)
        REFERENCES foundation.purchasing_organization(tenant_id, id),
    CONSTRAINT purchasing_series_coverage_fkey FOREIGN KEY (tenant_id, purchasing_organization_id, company_id)
        REFERENCES foundation.purchasing_organization_company(tenant_id, purchasing_organization_id, company_id)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE document.document_number_sequences (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    document_series_id uuid NOT NULL,
    period_key varchar(20) NOT NULL CHECK (period_key = 'GLOBAL' OR period_key ~ '^[0-9]{4}(-(0[1-9]|1[0-2]))?$'),
    last_number bigint NOT NULL CHECK (last_number BETWEEN 1 AND 9007199254740991),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (document_series_id, period_key),
    FOREIGN KEY (tenant_id, document_series_id) REFERENCES document.document_series(tenant_id, id)
);

CREATE TABLE document.document_number_allocations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    document_type_id uuid NOT NULL,
    document_series_id uuid NOT NULL,
    sales_organization_id uuid,
    purchasing_organization_id uuid,
    site_id uuid,
    document_id uuid NOT NULL,
    numbering_namespace varchar(50) NOT NULL,
    period_key varchar(20) NOT NULL CHECK (period_key = 'GLOBAL' OR period_key ~ '^[0-9]{4}(-(0[1-9]|1[0-2]))?$'),
    sequence_number bigint NOT NULL CHECK (sequence_number BETWEEN 1 AND 9007199254740991),
    formatted_number varchar(255) NOT NULL CHECK (formatted_number ~ '[^[:space:]]'),
    number_role varchar(25) NOT NULL CHECK (number_role IN ('DOCUMENT_NUMBER', 'INTERNAL_REGISTRATION')),
    document_date date NOT NULL CHECK (isfinite(document_date)),
    idempotency_key varchar(100) NOT NULL CHECK (idempotency_key ~ '[^[:space:]]'),
    request_fingerprint varchar(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9A-Fa-f]{64}$'),
    allocated_by uuid REFERENCES foundation."user"(id),
    allocated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (sales_organization_id IS NULL OR purchasing_organization_id IS NULL),
    UNIQUE (document_series_id, period_key, sequence_number),
    UNIQUE (company_id, numbering_namespace, number_role, formatted_number),
    UNIQUE (company_id, document_type_id, document_id, number_role),
    UNIQUE (company_id, idempotency_key),
    FOREIGN KEY (tenant_id, company_id, document_type_id, document_series_id)
        REFERENCES document.document_series(tenant_id, company_id, document_type_id, id),
    FOREIGN KEY (tenant_id, company_id, site_id) REFERENCES foundation.site(tenant_id, company_id, id),
    FOREIGN KEY (tenant_id, company_id, sales_organization_id)
        REFERENCES foundation.sales_organization(tenant_id, company_id, id),
    -- Lo storico conserva l'identità, non la copertura acquisti corrente.
    FOREIGN KEY (tenant_id, purchasing_organization_id) REFERENCES foundation.purchasing_organization(tenant_id, id)
);

-- I vincoli composti proteggono la proprietà; questi guardiani proteggono
-- le semantiche stabili del catalogo, senza duplicare il resolver applicativo.
CREATE FUNCTION document.guard_commercial_context() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM document.document_types t
                   WHERE t.id = NEW.document_type_id AND t.commercial_context_type = TG_ARGV[0]) THEN
        RAISE EXCEPTION 'Contesto commerciale documentale incompatibile' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER sales_settings_context BEFORE INSERT OR UPDATE OF document_type_id ON document.sales_organization_document_settings
    FOR EACH ROW EXECUTE FUNCTION document.guard_commercial_context('SALES');
CREATE TRIGGER purchasing_settings_context BEFORE INSERT OR UPDATE OF document_type_id ON document.purchasing_organization_document_settings
    FOR EACH ROW EXECUTE FUNCTION document.guard_commercial_context('PURCHASE');
CREATE TRIGGER sales_series_context BEFORE INSERT OR UPDATE OF document_type_id ON document.document_series_sales_organizations
    FOR EACH ROW EXECUTE FUNCTION document.guard_commercial_context('SALES');
CREATE TRIGGER purchasing_series_context BEFORE INSERT OR UPDATE OF document_type_id ON document.document_series_purchasing_organizations
    FOR EACH ROW EXECUTE FUNCTION document.guard_commercial_context('PURCHASE');

CREATE FUNCTION document.guard_number_allocation() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM document.document_types t
        WHERE t.id = NEW.document_type_id AND t.numbering_namespace = NEW.numbering_namespace
        AND ((t.commercial_context_type = 'SALES' AND NEW.sales_organization_id IS NOT NULL AND NEW.purchasing_organization_id IS NULL)
             OR (t.commercial_context_type = 'PURCHASE' AND NEW.purchasing_organization_id IS NOT NULL AND NEW.sales_organization_id IS NULL)
             OR (t.commercial_context_type = 'NONE' AND NEW.sales_organization_id IS NULL AND NEW.purchasing_organization_id IS NULL))
        AND ((t.numbering_mode = 'INTERNAL' AND NEW.number_role = 'DOCUMENT_NUMBER')
             OR (t.numbering_mode = 'EXTERNAL' AND NEW.number_role = 'INTERNAL_REGISTRATION'))
    ) THEN
        RAISE EXCEPTION 'Semantica dell’allocazione documentale incompatibile' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER number_allocation_semantics BEFORE INSERT ON document.document_number_allocations
    FOR EACH ROW EXECUTE FUNCTION document.guard_number_allocation();

CREATE FUNCTION document.reject_immutable_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'Il record documentale è immutabile' USING ERRCODE = '23001';
END;
$$;

CREATE TRIGGER system_document_type_immutable BEFORE UPDATE OR DELETE ON document.document_types
    FOR EACH ROW WHEN (OLD.is_system) EXECUTE FUNCTION document.reject_immutable_change();
CREATE TRIGGER system_document_types_no_truncate BEFORE TRUNCATE ON document.document_types
    FOR EACH STATEMENT EXECUTE FUNCTION document.reject_immutable_change();
CREATE TRIGGER number_allocation_immutable BEFORE UPDATE OR DELETE ON document.document_number_allocations
    FOR EACH ROW EXECUTE FUNCTION document.reject_immutable_change();
CREATE TRIGGER number_allocations_no_truncate BEFORE TRUNCATE ON document.document_number_allocations
    FOR EACH STATEMENT EXECUTE FUNCTION document.reject_immutable_change();

REVOKE ALL ON FUNCTION document.guard_commercial_context(), document.guard_number_allocation(),
    document.reject_immutable_change() FROM PUBLIC;

INSERT INTO document.document_types(code, name, domain, direction, commercial_context_type, numbering_mode, numbering_namespace, is_system)
VALUES
    ('SALES_QUOTATION', 'Preventivo di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_QUOTATION', true),
    ('SALES_ORDER', 'Ordine di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_ORDER', true),
    ('SALES_DELIVERY', 'Consegna di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_DELIVERY', true),
    ('SALES_INVOICE', 'Fattura di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_BILLING', true),
    ('SALES_CREDIT_NOTE', 'Nota di credito di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_BILLING', true),
    ('SALES_DEBIT_NOTE', 'Nota di addebito di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_BILLING', true),
    ('PURCHASE_REQUEST', 'Richiesta di acquisto', 'PURCHASE', 'INTERNAL', 'PURCHASE', 'INTERNAL', 'PURCHASE_REQUEST', true),
    ('PURCHASE_ORDER', 'Ordine di acquisto', 'PURCHASE', 'OUTBOUND', 'PURCHASE', 'INTERNAL', 'PURCHASE_ORDER', true),
    ('PURCHASE_DELIVERY', 'Consegna di acquisto', 'PURCHASE', 'INBOUND', 'PURCHASE', 'EXTERNAL', 'PURCHASE_DELIVERY', true),
    ('PURCHASE_INVOICE', 'Fattura di acquisto', 'PURCHASE', 'INBOUND', 'PURCHASE', 'EXTERNAL', 'PURCHASE_INVOICE', true),
    ('PURCHASE_CREDIT_NOTE', 'Nota di credito di acquisto', 'PURCHASE', 'INBOUND', 'PURCHASE', 'EXTERNAL', 'PURCHASE_CREDIT_NOTE', true),
    ('PURCHASE_DEBIT_NOTE', 'Nota di addebito di acquisto', 'PURCHASE', 'INBOUND', 'PURCHASE', 'EXTERNAL', 'PURCHASE_DEBIT_NOTE', true),
    ('STOCK_TRANSFER', 'Trasferimento di magazzino', 'INVENTORY', 'INTERNAL', 'NONE', 'INTERNAL', 'STOCK_TRANSFER', true),
    ('STOCK_ADJUSTMENT', 'Rettifica di magazzino', 'INVENTORY', 'INTERNAL', 'NONE', 'INTERNAL', 'STOCK_ADJUSTMENT', true),
    ('WORKSHOP_ORDER', 'Ordine di officina', 'WORKSHOP', 'INTERNAL', 'SALES', 'INTERNAL', 'WORKSHOP_ORDER', true);

CREATE INDEX document_series_resolver_idx ON document.document_series(tenant_id, company_id, document_type_id, site_id) WHERE is_active;
CREATE INDEX company_document_settings_default_series_idx ON document.company_document_settings(default_series_id) WHERE default_series_id IS NOT NULL;
CREATE INDEX sales_document_settings_default_series_idx ON document.sales_organization_document_settings(default_series_id) WHERE default_series_id IS NOT NULL;
CREATE INDEX purchasing_document_settings_default_series_idx ON document.purchasing_organization_document_settings(default_series_id) WHERE default_series_id IS NOT NULL;
CREATE INDEX purchasing_settings_coverage_idx ON document.purchasing_organization_document_settings(tenant_id, purchasing_organization_id, company_id);
CREATE INDEX purchasing_series_coverage_idx ON document.document_series_purchasing_organizations(tenant_id, purchasing_organization_id, company_id);
CREATE INDEX document_allocations_list_idx ON document.document_number_allocations(tenant_id, company_id, allocated_at DESC, id);

GRANT SELECT ON document.document_types TO enginia360_app;
GRANT SELECT, INSERT, UPDATE ON document.company_document_settings, document.document_number_sequences TO enginia360_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON document.document_series, document.sales_organization_document_settings,
    document.purchasing_organization_document_settings TO enginia360_app;
GRANT SELECT, INSERT, DELETE ON document.document_series_sales_organizations,
    document.document_series_purchasing_organizations TO enginia360_app;
GRANT SELECT, INSERT ON document.document_number_allocations TO enginia360_app;
