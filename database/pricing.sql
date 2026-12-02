-- Pricing — definizioni finali per nuove installazioni.
-- Incluso da foundation.sql nella sua transazione, dopo i domini referenziati.
-- Nessun dato aziendale né definizione o assegnazione di permessi viene inserito qui.

CREATE SCHEMA pricing AUTHORIZATION postgres;

CREATE FUNCTION pricing.valid_commercial_code(code text) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT
    SET search_path TO 'pg_catalog'
    AS $$
    SELECT code <> '' AND code = btrim(code, U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000');
$$;

CREATE TABLE pricing.pricing_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    direction text NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    first_activated_at timestamp with time zone,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_policies_activation_marker_check CHECK ((((status = ANY (ARRAY['ACTIVE'::text, 'INACTIVE'::text])) AND (first_activated_at IS NOT NULL)) OR ((status = 'DRAFT'::text) AND (first_activated_at IS NULL)) OR (status = 'ARCHIVED'::text))),
    CONSTRAINT pricing_policies_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT pricing_policies_direction_check CHECK ((direction = ANY (ARRAY['SALE'::text, 'PURCHASE'::text]))),
    CONSTRAINT pricing_policies_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT pricing_policies_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'ACTIVE'::text, 'INACTIVE'::text, 'ARCHIVED'::text]))),
    CONSTRAINT pricing_policies_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT pricing_policies_pkey PRIMARY KEY (id),
    CONSTRAINT pricing_policies_tenant_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.pricing_condition_criteria (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    pricing_condition_version_id uuid CONSTRAINT pricing_condition_criteria_pricing_condition_version_i_not_null NOT NULL,
    price_list_id uuid,
    brand_id uuid,
    item_category_id uuid,
    item_id uuid,
    item_nature text,
    minimum_quantity numeric,
    quantity_uom_id uuid,
    commercial_category_code character varying(50) COLLATE pg_catalog."C",
    commercial_family_code character varying(50) COLLATE pg_catalog."C",
    CONSTRAINT pricing_condition_criteria_check CHECK (((minimum_quantity IS NULL) = (quantity_uom_id IS NULL))),
    CONSTRAINT pricing_condition_criteria_item_nature_check CHECK ((item_nature = ANY (ARRAY['GOOD'::text, 'INTANGIBLE'::text, 'SERVICE'::text, 'CHARGE'::text]))),
    CONSTRAINT pricing_condition_criteria_minimum_quantity_check CHECK (((minimum_quantity >= (0)::numeric) AND (minimum_quantity < ('10000000000000'::bigint)::numeric) AND (scale(minimum_quantity) <= 6))),
    CONSTRAINT pricing_criteria_commercial_brand_check CHECK (((brand_id IS NOT NULL) OR ((commercial_category_code IS NULL) AND (commercial_family_code IS NULL)))),
    CONSTRAINT pricing_criteria_commercial_codes_check CHECK ((pricing.valid_commercial_code((commercial_category_code)::text) AND pricing.valid_commercial_code((commercial_family_code)::text))),
    CONSTRAINT pricing_condition_criteria_duplicate UNIQUE NULLS NOT DISTINCT (tenant_id, pricing_condition_version_id, price_list_id, brand_id, item_category_id, commercial_category_code, commercial_family_code, item_id, item_nature, minimum_quantity, quantity_uom_id),
    CONSTRAINT pricing_condition_criteria_pkey PRIMARY KEY (id)
);

CREATE TABLE pricing.company_pricing_settings (
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    default_sale_price_list_id uuid,
    default_purchase_price_list_id uuid,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sale_direction text GENERATED ALWAYS AS ('SALE'::text) STORED,
    purchase_direction text GENERATED ALWAYS AS ('PURCHASE'::text) STORED,
    active_status text GENERATED ALWAYS AS ('ACTIVE'::text) STORED,
    unit_price_scale integer DEFAULT 6 NOT NULL,
    amount_rounding_mode text DEFAULT 'HALF_UP'::text NOT NULL,
    CONSTRAINT company_pricing_amount_rounding_mode_check CHECK ((amount_rounding_mode = 'HALF_UP'::text)),
    CONSTRAINT company_pricing_settings_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT company_pricing_unit_price_scale_check CHECK (((unit_price_scale >= 0) AND (unit_price_scale <= 18))),
    CONSTRAINT company_pricing_settings_pkey PRIMARY KEY (tenant_id, company_id)
);

CREATE TABLE pricing.price_list_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    price_list_id uuid NOT NULL,
    direction text NOT NULL,
    currency_code character(3) NOT NULL,
    business_partner_id uuid,
    brand_id uuid,
    item_category_id uuid,
    item_id uuid,
    item_nature text,
    priority integer NOT NULL,
    fallback_allowed boolean DEFAULT false NOT NULL,
    valid_from date NOT NULL,
    valid_to date,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_list_assignments_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT price_list_assignments_item_nature_check CHECK ((item_nature = ANY (ARRAY['GOOD'::text, 'INTANGIBLE'::text, 'SERVICE'::text, 'CHARGE'::text]))),
    CONSTRAINT price_list_assignments_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT price_list_assignments_period CHECK ((isfinite(valid_from) AND ((valid_to IS NULL) OR (isfinite(valid_to) AND (valid_to > valid_from))))),
    CONSTRAINT price_list_assignments_priority_check CHECK ((priority >= 0)),
    CONSTRAINT price_list_assignments_publication CHECK ((((published_at IS NULL) = (published_by IS NULL)) AND ((status <> 'PUBLISHED'::text) OR (published_at IS NOT NULL)) AND ((status <> 'DRAFT'::text) OR (published_at IS NULL)))),
    CONSTRAINT price_list_assignments_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text, 'CANCELLED'::text]))),
    CONSTRAINT price_list_assignments_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT price_list_assignments_overlap EXCLUDE USING gist (tenant_id WITH =, company_id WITH =, direction WITH =, currency_code WITH =, priority WITH =, ((business_partner_id IS NULL)) WITH =, COALESCE(business_partner_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =, ((brand_id IS NULL)) WITH =, COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =, ((item_category_id IS NULL)) WITH =, COALESCE(item_category_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =, ((item_id IS NULL)) WITH =, COALESCE(item_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =, COALESCE(item_nature, ''::text) WITH =, daterange(valid_from, valid_to, '[)'::text) WITH &&) WHERE ((status = 'PUBLISHED'::text)),
    CONSTRAINT price_list_assignments_pkey PRIMARY KEY (id)
);

CREATE TABLE pricing.price_list_item_audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    price_list_id uuid NOT NULL,
    price_list_item_id uuid,
    actor_id uuid NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_list_item_audit_events_action_check CHECK (((length(btrim(action)) >= 1) AND (length(btrim(action)) <= 100))),
    CONSTRAINT price_list_item_audit_events_details_check CHECK ((jsonb_typeof(details) = 'object'::text)),
    CONSTRAINT price_list_item_audit_events_pkey PRIMARY KEY (id)
);

CREATE TABLE pricing.price_list_item_tiers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    price_list_item_version_id uuid NOT NULL,
    minimum_quantity numeric NOT NULL,
    price numeric NOT NULL,
    price_quantity numeric NOT NULL,
    CONSTRAINT price_list_item_tiers_minimum_quantity_check CHECK (((minimum_quantity >= (0)::numeric) AND (minimum_quantity < ('10000000000000'::bigint)::numeric) AND (scale(minimum_quantity) <= 6))),
    CONSTRAINT price_list_item_tiers_price_check CHECK (((price >= (0)::numeric) AND (price < ('10000000000000'::bigint)::numeric) AND (scale(price) <= 6))),
    CONSTRAINT price_list_item_tiers_price_quantity_check CHECK (((price_quantity > (0)::numeric) AND (price_quantity < ('10000000000000'::bigint)::numeric) AND (scale(price_quantity) <= 6))),
    CONSTRAINT price_list_item_tiers_pkey PRIMARY KEY (id),
    CONSTRAINT price_list_item_tiers_threshold_key UNIQUE (price_list_item_version_id, minimum_quantity)
);

CREATE TABLE pricing.price_list_item_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    price_list_item_id uuid NOT NULL,
    valid_from date NOT NULL,
    valid_to date,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    commercial_category_code character varying(50) COLLATE pg_catalog."C",
    commercial_family_code character varying(50) COLLATE pg_catalog."C",
    CONSTRAINT price_list_item_versions_check CHECK ((isfinite(valid_to) AND (valid_to > valid_from))),
    CONSTRAINT price_list_item_versions_publication_check CHECK ((((published_at IS NULL) = (published_by IS NULL)) AND ((status <> 'PUBLISHED'::text) OR (published_at IS NOT NULL)) AND ((status <> 'DRAFT'::text) OR (published_at IS NULL)))),
    CONSTRAINT price_list_item_versions_published_at_check CHECK (isfinite(published_at)),
    CONSTRAINT price_list_item_versions_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text, 'CANCELLED'::text]))),
    CONSTRAINT price_list_item_versions_valid_from_check CHECK (isfinite(valid_from)),
    CONSTRAINT price_version_commercial_codes_check CHECK ((pricing.valid_commercial_code((commercial_category_code)::text) AND pricing.valid_commercial_code((commercial_family_code)::text))),
    CONSTRAINT price_version_commercial_snapshot_check CHECK (((published_at IS NOT NULL) OR ((commercial_category_code IS NULL) AND (commercial_family_code IS NULL)))),
    CONSTRAINT price_list_item_versions_no_overlap EXCLUDE USING gist (price_list_item_id WITH =, daterange(valid_from, valid_to, '[)'::text) WITH &&) WHERE ((status = 'PUBLISHED'::text)),
    CONSTRAINT price_list_item_versions_pkey PRIMARY KEY (id),
    CONSTRAINT price_list_item_versions_tenant_id_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.price_list_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    price_list_id uuid NOT NULL,
    item_id uuid NOT NULL,
    unit_of_measure_id uuid NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_list_items_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT price_list_items_identity_key UNIQUE (price_list_id, item_id, unit_of_measure_id),
    CONSTRAINT price_list_items_pkey PRIMARY KEY (id),
    CONSTRAINT price_list_items_tenant_id_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.price_lists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    direction text NOT NULL,
    currency_code character(3) NOT NULL,
    price_basis text DEFAULT 'NET'::text NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    first_activated_at timestamp with time zone,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT price_lists_activation_marker_check CHECK ((((status = ANY (ARRAY['ACTIVE'::text, 'INACTIVE'::text])) AND (first_activated_at IS NOT NULL)) OR ((status = 'DRAFT'::text) AND (first_activated_at IS NULL)) OR (status = 'ARCHIVED'::text))),
    CONSTRAINT price_lists_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT price_lists_direction_check CHECK ((direction = ANY (ARRAY['SALE'::text, 'PURCHASE'::text]))),
    CONSTRAINT price_lists_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT price_lists_price_basis_check CHECK ((price_basis = ANY (ARRAY['NET'::text, 'GROSS'::text]))),
    CONSTRAINT price_lists_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'ACTIVE'::text, 'INACTIVE'::text, 'ARCHIVED'::text]))),
    CONSTRAINT price_lists_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT price_lists_default_target_unique UNIQUE (tenant_id, company_id, id, direction, status),
    CONSTRAINT price_lists_pkey PRIMARY KEY (id),
    CONSTRAINT price_lists_tenant_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.pricing_assignment_audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    assignment_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    resource text NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_assignment_audit_events_action_check CHECK (((length(btrim(action)) >= 1) AND (length(btrim(action)) <= 100))),
    CONSTRAINT pricing_assignment_audit_events_details_check CHECK ((jsonb_typeof(details) = 'object'::text)),
    CONSTRAINT pricing_assignment_audit_events_resource_check CHECK ((resource = ANY (ARRAY['pricing.price_list_assignments'::text, 'pricing.policy_assignments'::text]))),
    CONSTRAINT pricing_assignment_audit_events_pkey PRIMARY KEY (id)
);

CREATE TABLE pricing.pricing_condition_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    pricing_policy_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    sequence integer NOT NULL,
    selection_strategy text NOT NULL,
    calculation_base text NOT NULL,
    first_published_at timestamp with time zone,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_condition_groups_calculation_base_check CHECK ((calculation_base = ANY (ARRAY['BASE_PRICE'::text, 'RUNNING_PRICE'::text]))),
    CONSTRAINT pricing_condition_groups_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT pricing_condition_groups_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT pricing_condition_groups_selection_strategy_check CHECK ((selection_strategy = 'EXCLUSIVE'::text)),
    CONSTRAINT pricing_condition_groups_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT pricing_condition_groups_pkey PRIMARY KEY (id),
    CONSTRAINT pricing_condition_groups_sequence_key UNIQUE (tenant_id, pricing_policy_id, sequence),
    CONSTRAINT pricing_condition_groups_tenant_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.pricing_condition_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    pricing_condition_id uuid NOT NULL,
    condition_type text NOT NULL,
    calculation_type text NOT NULL,
    value numeric NOT NULL,
    priority integer NOT NULL,
    valid_from date NOT NULL,
    valid_to date,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_condition_versions_calculation_type_check CHECK ((calculation_type = 'PERCENTAGE'::text)),
    CONSTRAINT pricing_condition_versions_check CHECK (((value >= (0)::numeric) AND (value < ('10000000000000'::bigint)::numeric) AND (scale(value) <= 6) AND ((condition_type <> 'DISCOUNT'::text) OR (value <= (100)::numeric)))),
    CONSTRAINT pricing_condition_versions_check1 CHECK ((isfinite(valid_to) AND (valid_to > valid_from))),
    CONSTRAINT pricing_condition_versions_condition_type_check CHECK ((condition_type = ANY (ARRAY['DISCOUNT'::text, 'SURCHARGE'::text]))),
    CONSTRAINT pricing_condition_versions_priority_check CHECK ((priority >= 0)),
    CONSTRAINT pricing_condition_versions_publication CHECK ((((published_at IS NULL) = (published_by IS NULL)) AND ((status <> 'PUBLISHED'::text) OR (published_at IS NOT NULL)) AND ((status <> 'DRAFT'::text) OR (published_at IS NULL)))),
    CONSTRAINT pricing_condition_versions_published_at_check CHECK (isfinite(published_at)),
    CONSTRAINT pricing_condition_versions_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text, 'CANCELLED'::text]))),
    CONSTRAINT pricing_condition_versions_valid_from_check CHECK (isfinite(valid_from)),
    CONSTRAINT pricing_condition_versions_no_overlap EXCLUDE USING gist (pricing_condition_id WITH =, daterange(valid_from, valid_to, '[)'::text) WITH &&) WHERE ((status = 'PUBLISHED'::text)),
    CONSTRAINT pricing_condition_versions_pkey PRIMARY KEY (id),
    CONSTRAINT pricing_condition_versions_tenant_id_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.pricing_conditions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    pricing_condition_group_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_conditions_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT pricing_conditions_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT pricing_conditions_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT pricing_conditions_pkey PRIMARY KEY (id),
    CONSTRAINT pricing_conditions_tenant_id_id_key UNIQUE (tenant_id, id)
);

CREATE TABLE pricing.pricing_policy_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_id uuid NOT NULL,
    code character varying(50) NOT NULL,
    name character varying(150) NOT NULL,
    direction text NOT NULL,
    pricing_policy_id uuid,
    business_partner_id uuid,
    assignment_mode text NOT NULL,
    priority integer NOT NULL,
    valid_from date NOT NULL,
    valid_to date,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_policy_assignments_code_check CHECK ((((code)::text = btrim((code)::text)) AND ((code)::text <> ''::text))),
    CONSTRAINT pricing_policy_assignments_direction_check CHECK ((direction = ANY (ARRAY['SALE'::text, 'PURCHASE'::text]))),
    CONSTRAINT pricing_policy_assignments_mode CHECK ((((assignment_mode = 'APPLY_POLICY'::text) AND (pricing_policy_id IS NOT NULL)) OR ((assignment_mode = 'NO_POLICY'::text) AND (pricing_policy_id IS NULL)))),
    CONSTRAINT pricing_policy_assignments_name_check CHECK ((((name)::text = btrim((name)::text)) AND ((name)::text <> ''::text))),
    CONSTRAINT pricing_policy_assignments_period CHECK ((isfinite(valid_from) AND ((valid_to IS NULL) OR (isfinite(valid_to) AND (valid_to > valid_from))))),
    CONSTRAINT pricing_policy_assignments_priority_check CHECK ((priority >= 0)),
    CONSTRAINT pricing_policy_assignments_publication CHECK ((((published_at IS NULL) = (published_by IS NULL)) AND ((status <> 'PUBLISHED'::text) OR (published_at IS NOT NULL)) AND ((status <> 'DRAFT'::text) OR (published_at IS NULL)))),
    CONSTRAINT pricing_policy_assignments_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text, 'CANCELLED'::text]))),
    CONSTRAINT pricing_policy_assignments_version_check CHECK (((version >= 1) AND (version <= '9007199254740991'::bigint))),
    CONSTRAINT pricing_policy_assignments_overlap EXCLUDE USING gist (tenant_id WITH =, company_id WITH =, direction WITH =, priority WITH =, ((business_partner_id IS NULL)) WITH =, COALESCE(business_partner_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =, daterange(valid_from, valid_to, '[)'::text) WITH &&) WHERE ((status = 'PUBLISHED'::text)),
    CONSTRAINT pricing_policy_assignments_pkey PRIMARY KEY (id)
);

CREATE TABLE pricing.pricing_policy_audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    pricing_policy_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    resource text NOT NULL,
    record_id uuid NOT NULL,
    action text NOT NULL,
    details jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pricing_policy_audit_events_action_check CHECK (((length(btrim(action)) >= 1) AND (length(btrim(action)) <= 100))),
    CONSTRAINT pricing_policy_audit_events_details_check CHECK ((jsonb_typeof(details) = 'object'::text)),
    CONSTRAINT pricing_policy_audit_events_resource_check CHECK ((resource = ANY (ARRAY['pricing.policies'::text, 'pricing.condition_groups'::text, 'pricing.conditions'::text, 'pricing.condition_versions'::text]))),
    CONSTRAINT pricing_policy_audit_events_pkey PRIMARY KEY (id)
);

-- Funzioni di integrità degli aggregati Pricing.

CREATE FUNCTION pricing.guard_assignment_target_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
    today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
    assigned boolean;
BEGIN
    PERFORM pricing.require_assignment_read_committed();
    IF TG_TABLE_NAME='price_lists' THEN
        SELECT EXISTS (SELECT 1 FROM pricing.price_list_assignments a WHERE a.tenant_id=OLD.tenant_id
            AND a.price_list_id=OLD.id AND a.status='PUBLISHED' AND (a.valid_to IS NULL OR a.valid_to>today)) INTO assigned;
    ELSE
        SELECT EXISTS (SELECT 1 FROM pricing.pricing_policy_assignments a WHERE a.tenant_id=OLD.tenant_id
            AND a.pricing_policy_id=OLD.id AND a.status='PUBLISHED' AND (a.valid_to IS NULL OR a.valid_to>today)) INTO assigned;
    END IF;
    IF assigned THEN
        RAISE check_violation USING CONSTRAINT='pricing_assignment_target_in_use', MESSAGE='La destinazione ha assegnazioni operative o future';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_condition() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        PERFORM pricing.lock_condition_group(NEW.tenant_id,NEW.pricing_condition_group_id,false);
        IF NEW.version=1 THEN RETURN NEW; END IF;
    ELSE
        PERFORM pricing.lock_condition_group(OLD.tenant_id,OLD.pricing_condition_group_id,false);
        IF TG_OP='DELETE' THEN RETURN OLD; END IF;
        IF (NEW.id,NEW.tenant_id,NEW.pricing_condition_group_id,NEW.created_at) IS NOT DISTINCT FROM
           (OLD.id,OLD.tenant_id,OLD.pricing_condition_group_id,OLD.created_at) AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
    END IF;
    RAISE check_violation USING CONSTRAINT='pricing_conditions_identity_revision', MESSAGE='Identità o revisione non valida';
END $$;

CREATE FUNCTION pricing.guard_condition_criterion() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE c pricing.pricing_condition_criteria; v pricing.pricing_condition_versions; policy pricing.pricing_policies;
BEGIN
    IF TG_OP='UPDATE' THEN RAISE check_violation USING MESSAGE='Sostituire le righe dei criteri'; END IF;
    IF TG_OP='DELETE' THEN c:=OLD; ELSE c:=NEW; END IF;
    SELECT * INTO v FROM pricing.pricing_condition_versions WHERE tenant_id=c.tenant_id AND id=c.pricing_condition_version_id;
    policy := pricing.lock_condition(c.tenant_id,v.pricing_condition_id,false);
    SELECT * INTO STRICT v FROM pricing.pricing_condition_versions WHERE tenant_id=c.tenant_id AND id=c.pricing_condition_version_id FOR UPDATE;
    IF v.status <> 'DRAFT' AND NOT (TG_OP='DELETE' AND v.status='CANCELLED' AND v.published_at IS NULL) THEN
        RAISE check_violation USING CONSTRAINT='pricing_criteria_immutable', MESSAGE='Criteri non modificabili';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    PERFORM pricing.validate_condition_criterion(c,policy);
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_condition_list_direction() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pricing.pricing_condition_criteria c
        JOIN pricing.pricing_condition_versions v ON v.tenant_id=c.tenant_id AND v.id=c.pricing_condition_version_id
        JOIN pricing.pricing_conditions n ON n.tenant_id=v.tenant_id AND n.id=v.pricing_condition_id
        JOIN pricing.pricing_condition_groups g ON g.tenant_id=n.tenant_id AND g.id=n.pricing_condition_group_id
        JOIN pricing.pricing_policies p ON p.tenant_id=g.tenant_id AND p.id=g.pricing_policy_id
        WHERE c.tenant_id=OLD.tenant_id AND c.price_list_id=OLD.id AND p.direction<>NEW.direction) THEN
        RAISE check_violation USING CONSTRAINT='pricing_criteria_price_list_scope', MESSAGE='Direzione del listino usata nei criteri';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_condition_policy_direction() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pricing.pricing_condition_groups g
        JOIN pricing.pricing_conditions n ON n.tenant_id=g.tenant_id AND n.pricing_condition_group_id=g.id
        JOIN pricing.pricing_condition_versions v ON v.tenant_id=n.tenant_id AND v.pricing_condition_id=n.id
        JOIN pricing.pricing_condition_criteria c ON c.tenant_id=v.tenant_id AND c.pricing_condition_version_id=v.id
        JOIN pricing.price_lists p ON p.tenant_id=c.tenant_id AND p.id=c.price_list_id
        WHERE g.tenant_id=OLD.tenant_id AND g.pricing_policy_id=OLD.id AND p.direction<>NEW.direction) THEN
        RAISE check_violation USING CONSTRAINT='pricing_criteria_price_list_scope', MESSAGE='Direzione della politica incompatibile con i listini nei criteri';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_condition_version() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
        policy pricing.pricing_policies; c pricing.pricing_condition_criteria; p_group uuid; publishing boolean := false;
BEGIN
    IF TG_OP='INSERT' THEN
        PERFORM pricing.lock_condition(NEW.tenant_id,NEW.pricing_condition_id,false);
        IF NEW.status='DRAFT' THEN RETURN NEW; END IF;
    ELSE
        IF TG_OP='UPDATE' THEN publishing := OLD.status='DRAFT' AND NEW.status='PUBLISHED'; END IF;
        policy := pricing.lock_condition(OLD.tenant_id,OLD.pricing_condition_id,publishing);
        IF TG_OP='DELETE' THEN
            IF OLD.published_at IS NULL THEN RETURN OLD; END IF;
        ELSIF (NEW.id,NEW.tenant_id,NEW.pricing_condition_id,NEW.created_at) IS NOT DISTINCT FROM
              (OLD.id,OLD.tenant_id,OLD.pricing_condition_id,OLD.created_at) THEN
            IF OLD.status='DRAFT' AND NEW.status='DRAFT' THEN RETURN NEW; END IF;
            IF (NEW.condition_type,NEW.calculation_type,NEW.value,NEW.priority,NEW.valid_from) IS NOT DISTINCT FROM
               (OLD.condition_type,OLD.calculation_type,OLD.value,OLD.priority,OLD.valid_from) THEN
                IF publishing AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to THEN
                    IF NOT EXISTS (SELECT 1 FROM foundation."user" u WHERE u.id=NEW.published_by
                        AND (u.tenant_id=OLD.tenant_id OR (u.tenant_id IS NULL AND u.is_super_admin))) THEN
                        RAISE check_violation USING CONSTRAINT='pricing_condition_publication_actor', MESSAGE='Autore non valido';
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM pricing.pricing_condition_criteria WHERE tenant_id=OLD.tenant_id AND pricing_condition_version_id=OLD.id) THEN
                        RAISE check_violation USING CONSTRAINT='pricing_condition_criteria_required', MESSAGE='Pubblicazione senza righe di criteri';
                    END IF;
                    FOR c IN SELECT * FROM pricing.pricing_condition_criteria WHERE tenant_id=OLD.tenant_id AND pricing_condition_version_id=OLD.id LOOP
                        PERFORM pricing.validate_condition_criterion(c,policy);
                    END LOOP;
                    NEW.published_at := clock_timestamp();
                    SELECT pricing_condition_group_id INTO p_group FROM pricing.pricing_conditions WHERE tenant_id=OLD.tenant_id AND id=OLD.pricing_condition_id;
                    UPDATE pricing.pricing_condition_groups SET first_published_at=NEW.published_at,version=version+1
                        WHERE tenant_id=OLD.tenant_id AND id=p_group AND first_published_at IS NULL;
                    RETURN NEW;
                END IF;
                IF (NEW.published_at,NEW.published_by) IS NOT DISTINCT FROM (OLD.published_at,OLD.published_by) THEN
                    IF NEW.status='CANCELLED' AND (OLD.status='DRAFT' OR (OLD.status='PUBLISHED' AND OLD.valid_from>today))
                        AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to THEN RETURN NEW; END IF;
                    IF OLD.status='PUBLISHED' AND NEW.status='PUBLISHED' AND OLD.valid_from<=today AND NEW.valid_to>today
                        AND (OLD.valid_to IS NULL OR NEW.valid_to<OLD.valid_to) THEN RETURN NEW; END IF;
                END IF;
            END IF;
        END IF;
    END IF;
    RAISE check_violation USING CONSTRAINT='pricing_condition_versions_immutable', MESSAGE='Transizione non valida o storia immutabile';
END $$;

CREATE FUNCTION pricing.guard_price_classification_publication() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP='UPDATE' AND OLD.status='DRAFT' AND NEW.status='PUBLISHED' THEN
        PERFORM pricing.require_classification_read_committed();
        PERFORM pricing.lock_price_list_item_for_write(OLD.tenant_id,OLD.price_list_item_id);
        SELECT a.commercial_category_code,a.commercial_family_code
        INTO STRICT NEW.commercial_category_code,NEW.commercial_family_code
        FROM pricing.price_list_items i
        JOIN masterdata.catalog_item a ON (a.tenant_id,a.id)=(i.tenant_id,i.item_id)
        WHERE i.tenant_id=OLD.tenant_id AND i.id=OLD.price_list_item_id FOR SHARE OF a;
    ELSIF (TG_OP='INSERT' AND (NEW.commercial_category_code IS NOT NULL OR NEW.commercial_family_code IS NOT NULL))
       OR (TG_OP='UPDATE' AND ((NEW.commercial_category_code,NEW.commercial_family_code) IS DISTINCT FROM
                              (OLD.commercial_category_code,OLD.commercial_family_code)
             OR (OLD.published_at IS NULL AND NEW.published_at IS NOT NULL))) THEN
        RAISE check_violation USING CONSTRAINT='price_version_commercial_snapshot_immutable', MESSAGE='Snapshot commerciale non modificabile';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_price_list() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'DRAFT' OR NEW.first_activated_at IS NOT NULL OR NEW.version <> 1 THEN
            RAISE check_violation USING CONSTRAINT = 'price_lists_initial_state', MESSAGE = 'Il listino nasce in bozza';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW.tenant_id, NEW.company_id, NEW.id, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.company_id, OLD.id, OLD.created_at)
       OR NEW.version <> OLD.version + 1 THEN
        RAISE check_violation USING CONSTRAINT = 'price_lists_identity_version', MESSAGE = 'Identità o revisione listino non valida';
    END IF;
    IF OLD.status = 'ARCHIVED' AND NEW.status <> OLD.status THEN
        RAISE check_violation USING CONSTRAINT = 'price_lists_archived_terminal', MESSAGE = 'Il listino archiviato non può cambiare stato';
    END IF;
    IF (NEW.status = 'DRAFT' AND OLD.status <> 'DRAFT') OR (NEW.status = 'INACTIVE' AND OLD.status NOT IN ('ACTIVE', 'INACTIVE')) THEN
        RAISE check_violation USING CONSTRAINT = 'price_lists_transition', MESSAGE = 'Transizione listino non ammessa';
    END IF;
    IF OLD.first_activated_at IS NOT NULL AND
        (NEW.direction, NEW.currency_code, NEW.price_basis, NEW.first_activated_at) IS DISTINCT FROM
        (OLD.direction, OLD.currency_code, OLD.price_basis, OLD.first_activated_at) THEN
        RAISE check_violation USING CONSTRAINT = 'price_lists_frozen_terms', MESSAGE = 'Condizioni bloccate dalla prima attivazione';
    END IF;
    IF OLD.first_activated_at IS NULL THEN
        IF NEW.status = 'ACTIVE' THEN
            IF (NEW.direction, NEW.currency_code, NEW.price_basis) IS DISTINCT FROM (OLD.direction, OLD.currency_code, OLD.price_basis) THEN
                RAISE check_violation USING CONSTRAINT = 'price_lists_frozen_terms', MESSAGE = 'Modificare le condizioni prima di attivare';
            END IF;
            NEW.first_activated_at := now();
        ELSIF NEW.first_activated_at IS NOT NULL THEN
            RAISE check_violation USING CONSTRAINT = 'price_lists_activation_marker_check', MESSAGE = 'Prima attivazione non valida';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_price_list_item() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM pricing.lock_price_list_for_item_write(OLD.tenant_id, OLD.price_list_id);
        RETURN OLD;
    END IF;
    PERFORM pricing.lock_price_list_for_item_write(NEW.tenant_id, NEW.price_list_id);
    IF TG_OP = 'INSERT' THEN
        IF NEW.version <> 1 THEN
            RAISE check_violation USING CONSTRAINT = 'price_list_items_revision', MESSAGE = 'Invalid initial item revision';
        END IF;
    ELSIF (NEW.id, NEW.tenant_id, NEW.price_list_id, NEW.item_id, NEW.unit_of_measure_id, NEW.created_at) IS DISTINCT FROM
          (OLD.id, OLD.tenant_id, OLD.price_list_id, OLD.item_id, OLD.unit_of_measure_id, OLD.created_at)
          OR NEW.version <> OLD.version + 1 THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_items_revision', MESSAGE = 'Invalid item identity or revision';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_price_list_item_audit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_item_audit_append_only', MESSAGE = 'Price audit is append-only';
    END IF;
    PERFORM pricing.lock_price_list_for_item_write(NEW.tenant_id, NEW.price_list_id);
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_price_list_item_tier() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE target_tenant uuid; target_version uuid; item_id uuid; version_status text; publication timestamptz;
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW.id, NEW.tenant_id, NEW.price_list_item_version_id) IS DISTINCT FROM
        (OLD.id, OLD.tenant_id, OLD.price_list_item_version_id) THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_item_tiers_identity', MESSAGE = 'Price tier identity is immutable';
    END IF;
    IF TG_OP = 'DELETE' THEN
        target_tenant := OLD.tenant_id; target_version := OLD.price_list_item_version_id;
    ELSE
        target_tenant := NEW.tenant_id; target_version := NEW.price_list_item_version_id;
    END IF;
    SELECT price_list_item_id INTO item_id FROM pricing.price_list_item_versions
        WHERE tenant_id = target_tenant AND id = target_version;
    PERFORM pricing.lock_price_list_item_for_write(target_tenant, item_id);
    SELECT status, published_at INTO version_status, publication FROM pricing.price_list_item_versions
        WHERE tenant_id = target_tenant AND id = target_version FOR UPDATE;
    IF version_status <> 'DRAFT' AND NOT (TG_OP = 'DELETE' AND version_status = 'CANCELLED' AND publication IS NULL) THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_item_tiers_immutable', MESSAGE = 'Only draft tiers may be edited';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_price_list_item_version() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM pricing.lock_price_list_item_for_write(NEW.tenant_id, NEW.price_list_item_id);
        IF NEW.status <> 'DRAFT' THEN
            RAISE check_violation USING CONSTRAINT = 'price_list_item_versions_initial_state', MESSAGE = 'Price versions start as drafts';
        END IF;
        RETURN NEW;
    END IF;
    PERFORM pricing.lock_price_list_item_for_write(OLD.tenant_id, OLD.price_list_item_id);
    IF TG_OP = 'DELETE' THEN
        IF OLD.published_at IS NOT NULL THEN
            RAISE check_violation USING CONSTRAINT = 'price_list_item_versions_immutable', MESSAGE = 'Published history cannot be deleted';
        END IF;
        RETURN OLD;
    END IF;
    IF (NEW.id, NEW.tenant_id, NEW.price_list_item_id, NEW.created_at) IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.price_list_item_id, OLD.created_at) THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_item_versions_identity', MESSAGE = 'Price version identity is immutable';
    END IF;
    IF OLD.status = 'DRAFT' THEN
        IF NEW.status = 'DRAFT' OR (NEW.valid_from, NEW.valid_to) IS NOT DISTINCT FROM (OLD.valid_from, OLD.valid_to) THEN
            RETURN NEW;
        END IF;
    ELSIF OLD.status = 'PUBLISHED'
        AND (NEW.valid_from, NEW.published_at, NEW.published_by) IS NOT DISTINCT FROM
            (OLD.valid_from, OLD.published_at, OLD.published_by) THEN
        IF NEW.status = 'CANCELLED' AND OLD.valid_from > today AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to THEN
            RETURN NEW;
        END IF;
        IF NEW.status = 'PUBLISHED' AND OLD.valid_from <= today AND NEW.valid_to > today AND NEW.valid_to > OLD.valid_from
            AND (OLD.valid_to IS NULL OR NEW.valid_to < OLD.valid_to) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE check_violation USING CONSTRAINT = 'price_list_item_versions_immutable', MESSAGE = 'Invalid transition or change to retained price history';
END $$;

CREATE FUNCTION pricing.guard_pricing_assignment() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
    today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
    list_assignment boolean := TG_TABLE_NAME='price_list_assignments';
    publishing boolean := false;
    changing_target boolean := TG_OP='INSERT';
    target_status text;
    item_brand uuid;
    item_category uuid;
    nature text;
BEGIN
    IF TG_OP='DELETE' THEN
        IF OLD.status='DRAFT' THEN RETURN OLD; END IF;
        RAISE check_violation USING CONSTRAINT='pricing_assignment_immutable', MESSAGE='Eliminazione ammessa solo per bozze';
    ELSIF TG_OP='INSERT' THEN
        IF NEW.status<>'DRAFT' OR NEW.published_at IS NOT NULL OR NEW.published_by IS NOT NULL OR NEW.version<>1 THEN
            RAISE check_violation USING CONSTRAINT='pricing_assignment_initial_state', MESSAGE='L’assegnazione nasce in bozza';
        END IF;
    ELSE
        IF (NEW.id,NEW.tenant_id,NEW.company_id,NEW.created_at) IS DISTINCT FROM
            (OLD.id,OLD.tenant_id,OLD.company_id,OLD.created_at) OR NEW.version<>OLD.version+1 THEN
            RAISE check_violation USING CONSTRAINT='pricing_assignment_identity_version', MESSAGE='Identità o revisione non valida';
        END IF;
        publishing := OLD.status='DRAFT' AND NEW.status='PUBLISHED';
        IF OLD.status='DRAFT' AND NEW.status='DRAFT' THEN
            IF list_assignment THEN
                changing_target := NEW.price_list_id IS DISTINCT FROM OLD.price_list_id;
            ELSE
                changing_target := (NEW.pricing_policy_id,NEW.direction) IS DISTINCT FROM (OLD.pricing_policy_id,OLD.direction);
            END IF;
        ELSE
            IF (to_jsonb(NEW)-ARRAY['status','valid_to','published_at','published_by','version','updated_at']) IS DISTINCT FROM
               (to_jsonb(OLD)-ARRAY['status','valid_to','published_at','published_by','version','updated_at']) THEN
                RAISE check_violation USING CONSTRAINT='pricing_assignment_immutable', MESSAGE='I contenuti non possono cambiare durante una transizione o dopo la pubblicazione';
            END IF;
            IF publishing AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to THEN
                PERFORM pricing.require_assignment_read_committed();
                IF NOT EXISTS (SELECT 1 FROM foundation."user" u WHERE u.id=NEW.published_by
                    AND u.is_enabled AND (u.tenant_id=NEW.tenant_id OR (u.tenant_id IS NULL AND u.is_super_admin)) FOR SHARE) THEN
                    RAISE check_violation USING CONSTRAINT='pricing_assignment_publication_actor', MESSAGE='Autore della pubblicazione non valido';
                END IF;
                NEW.published_at := clock_timestamp();
            ELSIF (NEW.published_at,NEW.published_by) IS NOT DISTINCT FROM (OLD.published_at,OLD.published_by)
                AND ((NEW.status='CANCELLED' AND (OLD.status='DRAFT' OR (OLD.status='PUBLISHED' AND OLD.valid_from>today))
                      AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to)
                    OR (OLD.status='PUBLISHED' AND NEW.status='PUBLISHED' AND OLD.valid_from<=today
                        AND NEW.valid_to>today AND (OLD.valid_to IS NULL OR NEW.valid_to<OLD.valid_to))) THEN
                RETURN NEW;
            ELSE
                RAISE check_violation USING CONSTRAINT='pricing_assignment_immutable', MESSAGE='Transizione non ammessa';
            END IF;
        END IF;
    END IF;

    -- Il lock della riga destinazione confligge anche con UPDATE non-key, non solo con DELETE.
    IF list_assignment THEN
        SELECT p.status,p.direction,p.currency_code INTO target_status,NEW.direction,NEW.currency_code
            FROM pricing.price_lists p WHERE (p.tenant_id,p.company_id,p.id)=(NEW.tenant_id,NEW.company_id,NEW.price_list_id) FOR SHARE;
        IF NOT FOUND THEN
            RAISE foreign_key_violation USING CONSTRAINT='price_list_assignments_target_fk', MESSAGE='Listino non appartenente all’azienda';
        END IF;
    ELSIF NEW.pricing_policy_id IS NOT NULL THEN
        SELECT p.status INTO target_status FROM pricing.pricing_policies p
            WHERE (p.tenant_id,p.company_id,p.id,p.direction)=(NEW.tenant_id,NEW.company_id,NEW.pricing_policy_id,NEW.direction) FOR SHARE;
        IF NOT FOUND THEN
            RAISE foreign_key_violation USING CONSTRAINT='pricing_policy_assignments_target_fk', MESSAGE='Politica con azienda o direzione incompatibile';
        END IF;
    END IF;
    IF target_status IS NOT NULL AND target_status<>'ACTIVE' AND (publishing OR changing_target) THEN
        RAISE check_violation USING CONSTRAINT='pricing_assignment_target_active', MESSAGE='La destinazione deve essere attiva';
    END IF;

    IF NEW.business_partner_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM masterdata.company_business_partner cp
        JOIN masterdata.business_partner bp ON (bp.tenant_id,bp.id)=(cp.tenant_id,cp.business_partner_id)
        JOIN masterdata.company_business_partner_role cr ON (cr.tenant_id,cr.company_business_partner_id)=(cp.tenant_id,cp.id)
        JOIN foundation.company c ON (c.tenant_id,c.id)=(cp.tenant_id,cp.company_id)
        JOIN foundation.tenant t ON t.id=cp.tenant_id
        WHERE (cp.tenant_id,cp.company_id,cp.business_partner_id)=(NEW.tenant_id,NEW.company_id,NEW.business_partner_id)
            AND cr.role_code=CASE NEW.direction WHEN 'SALE' THEN 'CUSTOMER' WHEN 'PURCHASE' THEN 'SUPPLIER' END
            AND bp.status='ACTIVE' AND cp.status='ACTIVE' AND cr.status='ACTIVE' AND c.is_enabled AND t.is_enabled
        FOR SHARE OF cp,bp,cr,c,t) THEN
        RAISE check_violation USING CONSTRAINT='pricing_assignment_partner_eligibility', MESSAGE='Controparte non abilitata alla direzione per l’azienda';
    END IF;
    IF list_assignment THEN
        IF NEW.item_id IS NOT NULL THEN
            SELECT a.brand_id,a.category_id,k.kind INTO item_brand,item_category,nature FROM masterdata.catalog_item a
                JOIN masterdata.catalog_item_type k ON (k.tenant_id,k.id)=(a.tenant_id,a.item_type_id)
                WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.item_id) FOR SHARE OF a,k;
            IF NOT FOUND OR (NEW.brand_id IS NOT NULL AND NEW.brand_id IS DISTINCT FROM item_brand)
                OR (NEW.item_category_id IS NOT NULL AND NEW.item_category_id IS DISTINCT FROM item_category)
                OR (NEW.item_nature IS NOT NULL AND NEW.item_nature IS DISTINCT FROM nature) THEN
                RAISE check_violation USING CONSTRAINT='price_list_assignments_item_scope', MESSAGE='Criteri incompatibili con l’articolo';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_pricing_assignment_audit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP<>'INSERT' THEN
        RAISE check_violation USING CONSTRAINT='pricing_assignment_audit_append_only', MESSAGE='Audit delle assegnazioni di sola aggiunta';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM foundation."user" u WHERE u.id=NEW.actor_id
        AND (u.tenant_id=NEW.tenant_id OR (u.tenant_id IS NULL AND u.is_super_admin))) THEN
        RAISE check_violation USING CONSTRAINT='pricing_assignment_audit_actor', MESSAGE='Autore audit non appartenente al tenant';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_pricing_condition_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE target_tenant uuid; target_policy uuid; policy_status text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        target_tenant := NEW.tenant_id;
        target_policy := NEW.pricing_policy_id;
    ELSE
        target_tenant := OLD.tenant_id;
        target_policy := OLD.pricing_policy_id;
    END IF;
    SELECT status INTO policy_status FROM pricing.pricing_policies
        WHERE tenant_id = target_tenant AND id = target_policy FOR SHARE;
    IF policy_status = 'ARCHIVED' THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_condition_groups_policy_archived', MESSAGE = 'La politica archiviata non consente modifiche ai gruppi';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.first_published_at IS NOT NULL OR NEW.version <> 1 THEN
            RAISE check_violation USING CONSTRAINT = 'pricing_condition_groups_initial_state', MESSAGE = 'Stato iniziale del gruppo non valido';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF OLD.first_published_at IS NOT NULL THEN
            RAISE check_violation USING CONSTRAINT = 'pricing_condition_groups_frozen_structure', MESSAGE = 'Il gruppo con pubblicazioni non può essere eliminato';
        END IF;
        RETURN OLD;
    END IF;
    IF (NEW.id, NEW.tenant_id, NEW.pricing_policy_id, NEW.created_at) IS DISTINCT FROM
       (OLD.id, OLD.tenant_id, OLD.pricing_policy_id, OLD.created_at) OR NEW.version <> OLD.version + 1 THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_condition_groups_identity_version', MESSAGE = 'Identità o revisione gruppo non valida';
    END IF;
    IF (OLD.first_published_at IS NOT NULL AND NEW.first_published_at IS DISTINCT FROM OLD.first_published_at)
       OR ((OLD.first_published_at IS NOT NULL OR NEW.first_published_at IS NOT NULL) AND
           (NEW.sequence, NEW.selection_strategy, NEW.calculation_base) IS DISTINCT FROM
           (OLD.sequence, OLD.selection_strategy, OLD.calculation_base)) THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_condition_groups_frozen_structure', MESSAGE = 'Struttura del gruppo bloccata dalla prima pubblicazione';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.guard_pricing_policy() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'DRAFT' OR NEW.first_activated_at IS NOT NULL OR NEW.version <> 1 THEN
            RAISE check_violation USING CONSTRAINT = 'pricing_policies_initial_state', MESSAGE = 'La politica nasce in bozza';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW.tenant_id, NEW.company_id, NEW.id, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.company_id, OLD.id, OLD.created_at)
       OR NEW.version <> OLD.version + 1 THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_policies_identity_version', MESSAGE = 'Identità o revisione politica non valida';
    END IF;
    IF OLD.status = 'ARCHIVED' AND NEW.status <> OLD.status THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_policies_archived_terminal', MESSAGE = 'La politica archiviata non può cambiare stato';
    END IF;
    IF (NEW.status = 'DRAFT' AND OLD.status <> 'DRAFT') OR (NEW.status = 'INACTIVE' AND OLD.status NOT IN ('ACTIVE', 'INACTIVE')) THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_policies_transition', MESSAGE = 'Transizione politica non ammessa';
    END IF;
    IF OLD.first_activated_at IS NOT NULL AND
        (NEW.direction, NEW.first_activated_at) IS DISTINCT FROM (OLD.direction, OLD.first_activated_at) THEN
        RAISE check_violation USING CONSTRAINT = 'pricing_policies_frozen_terms', MESSAGE = 'Direzione bloccata dalla prima attivazione';
    END IF;
    IF OLD.first_activated_at IS NULL THEN
        IF NEW.status = 'ACTIVE' THEN
            IF NEW.direction IS DISTINCT FROM OLD.direction THEN
                RAISE check_violation USING CONSTRAINT = 'pricing_policies_frozen_terms', MESSAGE = 'Modificare la direzione prima di attivare';
            END IF;
            NEW.first_activated_at := now();
        ELSIF NEW.first_activated_at IS NOT NULL THEN
            RAISE check_violation USING CONSTRAINT = 'pricing_policies_activation_marker_check', MESSAGE = 'Prima attivazione non valida';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION pricing.lock_condition(p_tenant uuid, p_condition uuid, p_publish boolean) RETURNS pricing.pricing_policies
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE p_group uuid; policy pricing.pricing_policies;
BEGIN
    SELECT pricing_condition_group_id INTO p_group FROM pricing.pricing_conditions WHERE tenant_id=p_tenant AND id=p_condition;
    policy := pricing.lock_condition_group(p_tenant,p_group,p_publish);
    PERFORM 1 FROM pricing.pricing_conditions WHERE tenant_id=p_tenant AND id=p_condition FOR UPDATE;
    IF NOT FOUND THEN RAISE foreign_key_violation USING MESSAGE='Condizione non trovata'; END IF;
    RETURN policy;
END $$;

CREATE FUNCTION pricing.lock_condition_group(p_tenant uuid, p_group uuid, p_publish boolean) RETURNS pricing.pricing_policies
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE policy pricing.pricing_policies;
BEGIN
    SELECT p.* INTO STRICT policy FROM pricing.pricing_policies p
        JOIN pricing.pricing_condition_groups g ON g.tenant_id=p.tenant_id AND g.pricing_policy_id=p.id
        WHERE g.tenant_id=p_tenant AND g.id=p_group FOR SHARE OF p;
    IF policy.status = 'ARCHIVED' THEN
        RAISE check_violation USING CONSTRAINT='pricing_conditions_policy_archived', MESSAGE='Politica archiviata';
    END IF;
    IF p_publish THEN
        PERFORM 1 FROM pricing.pricing_condition_groups WHERE tenant_id=p_tenant AND id=p_group FOR UPDATE;
    ELSE
        PERFORM 1 FROM pricing.pricing_condition_groups WHERE tenant_id=p_tenant AND id=p_group FOR SHARE;
    END IF;
    IF NOT FOUND THEN RAISE foreign_key_violation USING MESSAGE='Gruppo delle condizioni non trovato'; END IF;
    RETURN policy;
EXCEPTION WHEN no_data_found THEN
    RAISE foreign_key_violation USING MESSAGE='Gruppo delle condizioni non trovato';
END $$;

CREATE FUNCTION pricing.lock_price_list_for_item_write(p_tenant uuid, p_list uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF (SELECT status FROM pricing.price_lists WHERE tenant_id = p_tenant AND id = p_list FOR SHARE) = 'ARCHIVED' THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_items_list_archived', MESSAGE = 'Archived price list is read-only';
    END IF;
END $$;

CREATE FUNCTION pricing.lock_price_list_item_for_write(p_tenant uuid, p_item uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE p_list uuid;
BEGIN
    SELECT price_list_id INTO p_list FROM pricing.price_list_items WHERE tenant_id = p_tenant AND id = p_item;
    PERFORM pricing.lock_price_list_for_item_write(p_tenant, p_list);
    PERFORM 1 FROM pricing.price_list_items WHERE tenant_id = p_tenant AND id = p_item FOR UPDATE;
END $$;

CREATE FUNCTION pricing.require_assignment_read_committed() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
        RAISE feature_not_supported USING MESSAGE='Le transizioni delle assegnazioni richiedono READ COMMITTED';
    END IF;
END $$;

CREATE FUNCTION pricing.require_classification_read_committed() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
        RAISE feature_not_supported USING MESSAGE='Pricing classification writes and publication require READ COMMITTED';
    END IF;
END $$;

CREATE FUNCTION pricing.require_price_list_item_base_tier() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE target_tenant uuid; target_version uuid;
BEGIN
    IF TG_TABLE_NAME = 'price_list_item_versions' THEN
        target_tenant := NEW.tenant_id; target_version := NEW.id;
    ELSE
        target_tenant := OLD.tenant_id; target_version := OLD.price_list_item_version_id;
    END IF;
    IF EXISTS (SELECT 1 FROM pricing.price_list_item_versions WHERE tenant_id = target_tenant AND id = target_version)
       AND NOT EXISTS (SELECT 1 FROM pricing.price_list_item_tiers
           WHERE tenant_id = target_tenant AND price_list_item_version_id = target_version AND minimum_quantity = 0) THEN
        RAISE check_violation USING CONSTRAINT = 'price_list_item_versions_base_tier', MESSAGE = 'A price version requires its zero tier';
    END IF;
    RETURN NULL;
END $$;

CREATE FUNCTION pricing.validate_condition_criterion(c pricing.pricing_condition_criteria, policy pricing.pricing_policies) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE a_brand uuid; a_category uuid; a_nature text;
BEGIN
    IF c.price_list_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pricing.price_lists p WHERE p.tenant_id=c.tenant_id
        AND p.id=c.price_list_id AND p.company_id=policy.company_id AND p.direction=policy.direction FOR SHARE) THEN
        RAISE check_violation USING CONSTRAINT='pricing_criteria_price_list_scope', MESSAGE='Listino con azienda o direzione incompatibile';
    END IF;
    IF c.item_id IS NOT NULL THEN
        SELECT a.brand_id,a.category_id,k.kind INTO a_brand,a_category,a_nature FROM masterdata.catalog_item a
            JOIN masterdata.catalog_item_type k ON k.tenant_id=a.tenant_id AND k.id=a.item_type_id
            WHERE a.tenant_id=c.tenant_id AND a.id=c.item_id FOR SHARE OF a,k;
        IF NOT FOUND OR (c.brand_id IS NOT NULL AND c.brand_id IS DISTINCT FROM a_brand)
           OR (c.item_category_id IS NOT NULL AND c.item_category_id IS DISTINCT FROM a_category)
           OR (c.item_nature IS NOT NULL AND c.item_nature IS DISTINCT FROM a_nature)
           OR (c.quantity_uom_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM masterdata.catalog_item a WHERE a.tenant_id=c.tenant_id AND a.id=c.item_id AND a.base_uom_id=c.quantity_uom_id
              UNION ALL SELECT 1 FROM masterdata.catalog_item_unit u WHERE u.tenant_id=c.tenant_id AND u.item_id=c.item_id
                AND u.uom_id=c.quantity_uom_id AND u.is_active)) THEN
            RAISE check_violation USING CONSTRAINT='pricing_criteria_item_scope', MESSAGE='Dimensioni incompatibili con l’articolo';
        END IF;
    END IF;
END $$;

-- Classificazione commerciale di Catalogo: il CHECK dipende dal validatore Pricing.

ALTER TABLE masterdata.catalog_item
    ADD COLUMN commercial_category_code varchar(50) COLLATE "C",
    ADD COLUMN commercial_family_code varchar(50) COLLATE "C",
    ADD CONSTRAINT catalog_item_commercial_codes_check CHECK (
        pricing.valid_commercial_code(commercial_category_code) AND pricing.valid_commercial_code(commercial_family_code)),
    ADD CONSTRAINT catalog_item_commercial_brand_check CHECK (
        brand_id IS NOT NULL OR (commercial_category_code IS NULL AND commercial_family_code IS NULL));

-- Indici di ricerca e chiavi di destinazione.

CREATE UNIQUE INDEX price_list_assignments_company_code_unique ON pricing.price_list_assignments USING btree (tenant_id, company_id, lower((code)::text));

CREATE INDEX price_list_assignments_partner_idx ON pricing.price_list_assignments USING btree (tenant_id, company_id, business_partner_id);

CREATE INDEX price_list_assignments_target_idx ON pricing.price_list_assignments USING btree (tenant_id, price_list_id, status, valid_to);

CREATE INDEX price_list_item_audit_actor_idx ON pricing.price_list_item_audit_events USING btree (actor_id);

CREATE INDEX price_list_item_audit_history_idx ON pricing.price_list_item_audit_events USING btree (tenant_id, price_list_id, created_at DESC, id);

CREATE INDEX price_list_item_versions_actor_idx ON pricing.price_list_item_versions USING btree (published_by);

CREATE INDEX price_list_item_versions_history_idx ON pricing.price_list_item_versions USING btree (tenant_id, price_list_item_id, valid_from DESC, id);

CREATE INDEX price_list_items_catalog_idx ON pricing.price_list_items USING btree (tenant_id, item_id);

CREATE INDEX price_list_items_uom_idx ON pricing.price_list_items USING btree (tenant_id, unit_of_measure_id);

CREATE UNIQUE INDEX price_lists_assignment_target ON pricing.price_lists USING btree (tenant_id, company_id, id, direction, currency_code);

CREATE UNIQUE INDEX price_lists_company_code_unique ON pricing.price_lists USING btree (tenant_id, company_id, lower((code)::text));

CREATE INDEX pricing_assignment_audit_history_idx ON pricing.pricing_assignment_audit_events USING btree (tenant_id, company_id, resource, assignment_id, created_at DESC, id DESC);

CREATE INDEX pricing_condition_criteria_list_idx ON pricing.pricing_condition_criteria USING btree (tenant_id, price_list_id) WHERE (price_list_id IS NOT NULL);

CREATE UNIQUE INDEX pricing_condition_groups_code_unique ON pricing.pricing_condition_groups USING btree (tenant_id, pricing_policy_id, lower((code)::text));

CREATE INDEX pricing_condition_versions_history_idx ON pricing.pricing_condition_versions USING btree (tenant_id, pricing_condition_id, valid_from DESC, id);

CREATE UNIQUE INDEX pricing_conditions_code_key ON pricing.pricing_conditions USING btree (tenant_id, pricing_condition_group_id, lower((code)::text));

CREATE UNIQUE INDEX pricing_policies_assignment_target ON pricing.pricing_policies USING btree (tenant_id, company_id, id, direction);

CREATE UNIQUE INDEX pricing_policies_company_code_unique ON pricing.pricing_policies USING btree (tenant_id, company_id, lower((code)::text));

CREATE UNIQUE INDEX pricing_policy_assignments_company_code_unique ON pricing.pricing_policy_assignments USING btree (tenant_id, company_id, lower((code)::text));

CREATE INDEX pricing_policy_assignments_partner_idx ON pricing.pricing_policy_assignments USING btree (tenant_id, company_id, business_partner_id);

CREATE INDEX pricing_policy_assignments_target_idx ON pricing.pricing_policy_assignments USING btree (tenant_id, pricing_policy_id, status, valid_to);

CREATE INDEX pricing_policy_audit_history_idx ON pricing.pricing_policy_audit_events USING btree (tenant_id, pricing_policy_id, created_at DESC, id DESC);

-- Riferimenti tra aggregati e verso Foundation/Catalogo.

ALTER TABLE ONLY pricing.company_pricing_settings
    ADD CONSTRAINT company_pricing_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id);

ALTER TABLE ONLY pricing.company_pricing_settings
    ADD CONSTRAINT company_pricing_default_purchase_fk FOREIGN KEY (tenant_id, company_id, default_purchase_price_list_id, purchase_direction, active_status) REFERENCES pricing.price_lists(tenant_id, company_id, id, direction, status);

ALTER TABLE ONLY pricing.company_pricing_settings
    ADD CONSTRAINT company_pricing_default_sale_fk FOREIGN KEY (tenant_id, company_id, default_sale_price_list_id, sale_direction, active_status) REFERENCES pricing.price_lists(tenant_id, company_id, id, direction, status);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_partner_fk FOREIGN KEY (tenant_id, company_id, business_partner_id) REFERENCES masterdata.company_business_partner(tenant_id, company_id, business_partner_id);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_published_by_fkey FOREIGN KEY (published_by) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_target_fk FOREIGN KEY (tenant_id, company_id, price_list_id, direction, currency_code) REFERENCES pricing.price_lists(tenant_id, company_id, id, direction, currency_code);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_tenant_id_brand_id_fkey FOREIGN KEY (tenant_id, brand_id) REFERENCES masterdata.catalog_brand(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_tenant_id_item_category_id_fkey FOREIGN KEY (tenant_id, item_category_id) REFERENCES masterdata.catalog_category(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_assignments
    ADD CONSTRAINT price_list_assignments_tenant_id_item_id_fkey FOREIGN KEY (tenant_id, item_id) REFERENCES masterdata.catalog_item(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_item_audit_events
    ADD CONSTRAINT price_list_item_audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.price_list_item_audit_events
    ADD CONSTRAINT price_list_item_audit_list_fk FOREIGN KEY (tenant_id, price_list_id) REFERENCES pricing.price_lists(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_item_tiers
    ADD CONSTRAINT price_list_item_tiers_version_fk FOREIGN KEY (tenant_id, price_list_item_version_id) REFERENCES pricing.price_list_item_versions(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_item_versions
    ADD CONSTRAINT price_list_item_versions_item_fk FOREIGN KEY (tenant_id, price_list_item_id) REFERENCES pricing.price_list_items(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_item_versions
    ADD CONSTRAINT price_list_item_versions_published_by_fkey FOREIGN KEY (published_by) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.price_list_items
    ADD CONSTRAINT price_list_items_catalog_fk FOREIGN KEY (tenant_id, item_id) REFERENCES masterdata.catalog_item(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_items
    ADD CONSTRAINT price_list_items_list_fk FOREIGN KEY (tenant_id, price_list_id) REFERENCES pricing.price_lists(tenant_id, id);

ALTER TABLE ONLY pricing.price_list_items
    ADD CONSTRAINT price_list_items_uom_fk FOREIGN KEY (tenant_id, unit_of_measure_id) REFERENCES masterdata.catalog_unit_of_measure(tenant_id, id);

ALTER TABLE ONLY pricing.price_lists
    ADD CONSTRAINT price_lists_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id);

ALTER TABLE ONLY pricing.price_lists
    ADD CONSTRAINT price_lists_currency_fk FOREIGN KEY (currency_code) REFERENCES foundation.currency(code);

ALTER TABLE ONLY pricing.pricing_assignment_audit_events
    ADD CONSTRAINT pricing_assignment_audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.pricing_assignment_audit_events
    ADD CONSTRAINT pricing_assignment_audit_events_tenant_id_company_id_fkey FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_brand_id_fkey FOREIGN KEY (tenant_id, brand_id) REFERENCES masterdata.catalog_brand(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_item_category_id_fkey FOREIGN KEY (tenant_id, item_category_id) REFERENCES masterdata.catalog_category(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_item_id_fkey FOREIGN KEY (tenant_id, item_id) REFERENCES masterdata.catalog_item(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_price_list_id_fkey FOREIGN KEY (tenant_id, price_list_id) REFERENCES pricing.price_lists(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_pricing_condition_ver_fkey FOREIGN KEY (tenant_id, pricing_condition_version_id) REFERENCES pricing.pricing_condition_versions(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_criteria
    ADD CONSTRAINT pricing_condition_criteria_tenant_id_quantity_uom_id_fkey FOREIGN KEY (tenant_id, quantity_uom_id) REFERENCES masterdata.catalog_unit_of_measure(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_groups
    ADD CONSTRAINT pricing_condition_groups_policy_fk FOREIGN KEY (tenant_id, pricing_policy_id) REFERENCES pricing.pricing_policies(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_condition_versions
    ADD CONSTRAINT pricing_condition_versions_published_by_fkey FOREIGN KEY (published_by) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.pricing_condition_versions
    ADD CONSTRAINT pricing_condition_versions_tenant_id_pricing_condition_id_fkey FOREIGN KEY (tenant_id, pricing_condition_id) REFERENCES pricing.pricing_conditions(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_conditions
    ADD CONSTRAINT pricing_conditions_tenant_id_pricing_condition_group_id_fkey FOREIGN KEY (tenant_id, pricing_condition_group_id) REFERENCES pricing.pricing_condition_groups(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_policies
    ADD CONSTRAINT pricing_policies_company_fk FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_policy_assignments
    ADD CONSTRAINT pricing_policy_assignments_partner_fk FOREIGN KEY (tenant_id, company_id, business_partner_id) REFERENCES masterdata.company_business_partner(tenant_id, company_id, business_partner_id);

ALTER TABLE ONLY pricing.pricing_policy_assignments
    ADD CONSTRAINT pricing_policy_assignments_published_by_fkey FOREIGN KEY (published_by) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.pricing_policy_assignments
    ADD CONSTRAINT pricing_policy_assignments_target_fk FOREIGN KEY (tenant_id, company_id, pricing_policy_id, direction) REFERENCES pricing.pricing_policies(tenant_id, company_id, id, direction);

ALTER TABLE ONLY pricing.pricing_policy_assignments
    ADD CONSTRAINT pricing_policy_assignments_tenant_id_company_id_fkey FOREIGN KEY (tenant_id, company_id) REFERENCES foundation.company(tenant_id, id);

ALTER TABLE ONLY pricing.pricing_policy_audit_events
    ADD CONSTRAINT pricing_policy_audit_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES foundation."user"(id);

ALTER TABLE ONLY pricing.pricing_policy_audit_events
    ADD CONSTRAINT pricing_policy_audit_events_tenant_id_pricing_policy_id_fkey FOREIGN KEY (tenant_id, pricing_policy_id) REFERENCES pricing.pricing_policies(tenant_id, id);

-- Trigger immediati e differiti.

CREATE TRIGGER guard_assignment_target_status BEFORE UPDATE OF status ON pricing.price_lists FOR EACH ROW WHEN (((old.status = 'ACTIVE'::text) AND (new.status = ANY (ARRAY['INACTIVE'::text, 'ARCHIVED'::text])))) EXECUTE FUNCTION pricing.guard_assignment_target_status();

CREATE TRIGGER guard_assignment_target_status BEFORE UPDATE OF status ON pricing.pricing_policies FOR EACH ROW WHEN (((old.status = 'ACTIVE'::text) AND (new.status = ANY (ARRAY['INACTIVE'::text, 'ARCHIVED'::text])))) EXECUTE FUNCTION pricing.guard_assignment_target_status();

CREATE TRIGGER guard_audit BEFORE INSERT OR DELETE OR UPDATE ON pricing.price_list_item_audit_events FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_list_item_audit();

CREATE TRIGGER guard_classification_publication BEFORE INSERT OR UPDATE ON pricing.price_list_item_versions FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_classification_publication();

CREATE TRIGGER guard_condition BEFORE INSERT OR DELETE OR UPDATE ON pricing.pricing_conditions FOR EACH ROW EXECUTE FUNCTION pricing.guard_condition();

CREATE TRIGGER guard_criteria_direction BEFORE UPDATE ON pricing.price_lists FOR EACH ROW WHEN ((old.direction IS DISTINCT FROM new.direction)) EXECUTE FUNCTION pricing.guard_condition_list_direction();

CREATE TRIGGER guard_criteria_direction BEFORE UPDATE ON pricing.pricing_policies FOR EACH ROW WHEN ((old.direction IS DISTINCT FROM new.direction)) EXECUTE FUNCTION pricing.guard_condition_policy_direction();

CREATE TRIGGER guard_criterion BEFORE INSERT OR DELETE ON pricing.pricing_condition_criteria FOR EACH ROW EXECUTE FUNCTION pricing.guard_condition_criterion();

CREATE TRIGGER guard_item BEFORE INSERT OR DELETE OR UPDATE ON pricing.price_list_items FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_list_item();

CREATE TRIGGER guard_price_list BEFORE INSERT OR UPDATE ON pricing.price_lists FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_list();

CREATE TRIGGER guard_pricing_assignment BEFORE INSERT OR DELETE OR UPDATE ON pricing.price_list_assignments FOR EACH ROW EXECUTE FUNCTION pricing.guard_pricing_assignment();

CREATE TRIGGER guard_pricing_assignment BEFORE INSERT OR DELETE OR UPDATE ON pricing.pricing_policy_assignments FOR EACH ROW EXECUTE FUNCTION pricing.guard_pricing_assignment();

CREATE TRIGGER guard_pricing_assignment_audit BEFORE INSERT OR DELETE OR UPDATE ON pricing.pricing_assignment_audit_events FOR EACH ROW EXECUTE FUNCTION pricing.guard_pricing_assignment_audit();

CREATE TRIGGER guard_pricing_condition_group BEFORE INSERT OR DELETE OR UPDATE ON pricing.pricing_condition_groups FOR EACH ROW EXECUTE FUNCTION pricing.guard_pricing_condition_group();

CREATE TRIGGER guard_pricing_policy BEFORE INSERT OR UPDATE ON pricing.pricing_policies FOR EACH ROW EXECUTE FUNCTION pricing.guard_pricing_policy();

CREATE TRIGGER guard_tier BEFORE INSERT OR DELETE OR UPDATE ON pricing.price_list_item_tiers FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_list_item_tier();

CREATE TRIGGER guard_version BEFORE INSERT OR DELETE OR UPDATE ON pricing.price_list_item_versions FOR EACH ROW EXECUTE FUNCTION pricing.guard_price_list_item_version();

CREATE TRIGGER guard_version BEFORE INSERT OR DELETE OR UPDATE ON pricing.pricing_condition_versions FOR EACH ROW EXECUTE FUNCTION pricing.guard_condition_version();

CREATE CONSTRAINT TRIGGER require_version_base_tier AFTER INSERT ON pricing.price_list_item_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pricing.require_price_list_item_base_tier();

CREATE CONSTRAINT TRIGGER retain_version_base_tier AFTER DELETE OR UPDATE ON pricing.price_list_item_tiers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((old.minimum_quantity = (0)::numeric)) EXECUTE FUNCTION pricing.require_price_list_item_base_tier();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.company_pricing_settings FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.price_list_assignments FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.price_list_item_versions FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.price_list_items FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.price_lists FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.pricing_condition_groups FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.pricing_condition_versions FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.pricing_conditions FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.pricing_policies FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

CREATE TRIGGER set_updated_at BEFORE UPDATE ON pricing.pricing_policy_assignments FOR EACH ROW EXECUTE FUNCTION foundation.set_updated_at();

-- Privilegi finali; le copie storiche restano scrivibili solo dal trigger.

GRANT USAGE ON SCHEMA pricing TO enginia360_app;

REVOKE ALL ON FUNCTION pricing.guard_assignment_target_status() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_condition() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_condition_criterion() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_condition_list_direction() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_condition_policy_direction() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_condition_version() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_classification_publication() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_list() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_list_item() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_list_item_audit() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_list_item_tier() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_price_list_item_version() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_pricing_assignment() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_pricing_assignment_audit() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_pricing_condition_group() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.guard_pricing_policy() FROM PUBLIC;

GRANT SELECT,INSERT,UPDATE ON TABLE pricing.pricing_policies TO enginia360_app;

REVOKE ALL ON FUNCTION pricing.lock_condition(p_tenant uuid, p_condition uuid, p_publish boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.lock_condition_group(p_tenant uuid, p_group uuid, p_publish boolean) FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.lock_price_list_for_item_write(p_tenant uuid, p_list uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.lock_price_list_item_for_write(p_tenant uuid, p_item uuid) FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.require_assignment_read_committed() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.require_classification_read_committed() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.require_price_list_item_base_tier() FROM PUBLIC;

REVOKE ALL ON FUNCTION pricing.valid_commercial_code(code text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pricing.valid_commercial_code(code text) TO enginia360_app;

GRANT SELECT,INSERT,DELETE ON TABLE pricing.pricing_condition_criteria TO enginia360_app;

REVOKE ALL ON FUNCTION pricing.validate_condition_criterion(c pricing.pricing_condition_criteria, policy pricing.pricing_policies) FROM PUBLIC;

GRANT SELECT,INSERT,UPDATE ON TABLE pricing.company_pricing_settings TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.price_list_assignments TO enginia360_app;

GRANT SELECT,INSERT ON TABLE pricing.price_list_item_audit_events TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.price_list_item_tiers TO enginia360_app;

GRANT SELECT,DELETE ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(id),UPDATE(id) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(tenant_id),UPDATE(tenant_id) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(price_list_item_id),UPDATE(price_list_item_id) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(valid_from),UPDATE(valid_from) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(valid_to),UPDATE(valid_to) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(status),UPDATE(status) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(published_at),UPDATE(published_at) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(published_by),UPDATE(published_by) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(created_at),UPDATE(created_at) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT INSERT(updated_at),UPDATE(updated_at) ON TABLE pricing.price_list_item_versions TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.price_list_items TO enginia360_app;

GRANT SELECT,INSERT,UPDATE ON TABLE pricing.price_lists TO enginia360_app;

GRANT SELECT,INSERT ON TABLE pricing.pricing_assignment_audit_events TO enginia360_app;

GRANT SELECT,DELETE ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(id),UPDATE(id) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(tenant_id),UPDATE(tenant_id) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(pricing_policy_id),UPDATE(pricing_policy_id) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(code),UPDATE(code) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(name),UPDATE(name) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(sequence),UPDATE(sequence) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(selection_strategy),UPDATE(selection_strategy) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(calculation_base),UPDATE(calculation_base) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(version),UPDATE(version) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(created_at),UPDATE(created_at) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT INSERT(updated_at),UPDATE(updated_at) ON TABLE pricing.pricing_condition_groups TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.pricing_condition_versions TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.pricing_conditions TO enginia360_app;

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE pricing.pricing_policy_assignments TO enginia360_app;

GRANT SELECT,INSERT ON TABLE pricing.pricing_policy_audit_events TO enginia360_app;
