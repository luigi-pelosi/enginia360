-- Nuove tipologie globali; non modificare definizioni esistenti o configurazioni aziendali.
INSERT INTO document.document_types(code, name, domain, direction, commercial_context_type, numbering_mode, numbering_namespace, is_system, is_active)
VALUES
    ('SALES_DEBIT_NOTE', 'Nota di addebito di vendita', 'SALES', 'OUTBOUND', 'SALES', 'INTERNAL', 'SALES_BILLING', true, true),
    ('PURCHASE_DEBIT_NOTE', 'Nota di addebito di acquisto', 'PURCHASE', 'INBOUND', 'PURCHASE', 'EXTERNAL', 'PURCHASE_DEBIT_NOTE', true, true);
