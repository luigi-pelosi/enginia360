"""Prove del contratto documentale con identità sintetiche e CSRF autentico."""
from contextlib import contextmanager
import os
import re
import unittest
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import test_company_tax_http as company_fixture
import test_tax_http as tax_fixture


class DocumentHttp(unittest.TestCase):
    actor = tax_fixture.TaxHttp.actor
    scope = company_fixture.CompanyTaxHttp.scope
    company_create = company_fixture.CompanyTaxHttp.company_create
    assign_companies = company_fixture.CompanyTaxHttp.assign_companies

    def setUp(self):
        if not hasattr(self, 'fixture') or not all(self.fixture.verify_target(name) for name in (self.fixture.DB, self.fixture.API)):
            self.skipTest('Eseguire con run_document_proof.py sul solo ambiente isolato')
        self.code = 'doc-' + uuid4().hex[:12]
        status, tenant = self.root.request('/api/data/tenants', 'POST', {'code': self.code, 'name': self.code})
        self.assertEqual(status, 201, tenant)
        self.tenant_id = tenant['id']
        self.company = self.company_create()
        self.sister = self.company_create()

    def req(self, resource, method='GET', body=None, expected=200, client=None, **query):
        status, data = (client or self.root).request('/api/document/' + resource + '?' + urlencode({'tenantId': self.tenant_id, **query}), method, body)
        self.assertEqual(status, expected, (method, resource, data))
        return data

    def types(self):
        return {row['code']: row['id'] for row in self.req('document-types')['items']}

    def series(self, type_id, code, **changes):
        return {'companyId': self.company['id'], 'documentTypeId': type_id, 'code': code, 'name': code,
                'siteId': None, 'numberFormat': '{code}/{yyyy}/{seq}', 'numberPadding': 5,
                'resetPolicy': 'YEARLY', 'startingNumber': 1, 'incrementBy': 1,
                'validFrom': None, 'validTo': None, 'isActive': True, **changes}

    def test_workshop_order_uses_sales_context(self):
        company = self.company['id']
        workshop = next(row for row in self.req('document-types')['items'] if row['code'] == 'WORKSHOP_ORDER')
        self.assertEqual((workshop['domain'], workshop['direction'], workshop['commercialContextType'],
                          workshop['numberingMode']), ('WORKSHOP', 'INTERNAL', 'SALES', 'INTERNAL'))
        status, sales = self.root.request(self.scope('/api/data/sales-organizations/save'), 'POST', {
            'values': {'name': 'Assistenza officina', 'company_id': company},
        })
        self.assertEqual(status, 201, sales)
        series = self.req('document-series', 'POST', self.series(workshop['id'], 'WORKSHOP-STD'), 201)
        setting = self.req('document-company-settings', 'POST', {
            'companyId': company, 'documentTypeId': workshop['id'], 'defaultSeriesId': series['id'],
            'numberingTrigger': 'ON_CREATION', 'allowManualNumbering': False,
            'internalRegistrationEnabled': False, 'isActive': True,
        }, 201)
        for section, expected in (('document-sales-settings', [setting['id']]), ('document-purchasing-settings', [])):
            options = self.req('options', section=section, kind='company-settings', companyId=company)
            self.assertEqual([row['id'] for row in options['items']], expected)
        override = self.req('document-sales-settings', 'POST', {
            'companyId': company, 'companyDocumentSettingId': setting['id'], 'salesOrganizationId': sales['id'],
            'defaultSeriesId': series['id'], 'isActive': True,
        }, 201)
        self.assertEqual(override['companyDocumentSettingId'], setting['id'])
        context = {'documentTypeId': workshop['id'], 'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
        self.req('simulate', 'POST', context, expected=400, companyId=company)
        result = self.req('simulate', 'POST', {**context, 'salesOrganizationId': sales['id']}, companyId=company)
        self.assertEqual((result['source'], result['formattedNumber']), ('COMMERCIAL_DEFAULT', 'WORKSHOP-STD/2026/00001'))

    def test_debit_notes_sales_number_and_supplier_protocol(self):
        company = self.company['id']
        rows = {row['code']: row for row in self.req('document-types')['items']}
        cases = (
            ('SALES_DEBIT_NOTE', 'SALES', 'OUTBOUND', 'INTERNAL', 'SALES_BILLING'),
            ('PURCHASE_DEBIT_NOTE', 'PURCHASE', 'INBOUND', 'EXTERNAL', 'PURCHASE_DEBIT_NOTE'),
        )
        self.assertEqual(set(rows) & {case[0] for case in cases}, {case[0] for case in cases})
        status, sales = self.root.request(self.scope('/api/data/sales-organizations/save'), 'POST', {
            'values': {'name': 'Vendita rettifiche', 'company_id': company},
        })
        self.assertEqual(status, 201, sales)
        status, purchasing = self.root.request(self.scope('/api/data/purchasing-organizations/save'), 'POST', {
            'values': {'name': 'Acquisto rettifiche'},
            'coverage': [{'companyId': company, 'siteScope': 'all_sites', 'siteIds': []}],
        })
        self.assertEqual(status, 201, purchasing)
        for code, domain, direction, mode, namespace in cases:
            row = rows[code]
            self.assertEqual(tuple(row[key] for key in ('domain', 'commercialContextType', 'direction',
                             'numberingMode', 'numberingNamespace', 'isSystem', 'isActive')),
                             (domain, domain, direction, mode, namespace, True, True))
            is_sale = domain == 'SALES'
            prefix = 'ND' if is_sale else 'PROT-ND'
            series = self.req('document-series', 'POST', self.series(row['id'], prefix), 201)
            setting = self.req('document-company-settings', 'POST', {
                'companyId': company, 'documentTypeId': row['id'], 'defaultSeriesId': series['id'],
                'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False,
                'internalRegistrationEnabled': not is_sale, 'isActive': True,
            }, 201)
            section = 'document-sales-settings' if is_sale else 'document-purchasing-settings'
            options = self.req('options', section=section, kind='company-settings', companyId=company)
            self.assertEqual([item['id'] for item in options['items']], [setting['id']])
            context = {'documentTypeId': row['id'], 'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
            self.req('simulate', 'POST', context, expected=400, companyId=company)
            context.update({'salesOrganizationId': sales['id']} if is_sale else {'purchasingOrganizationId': purchasing['id']})
            result = self.req('simulate', 'POST', context, companyId=company)
            if is_sale:
                self.assertEqual((result['seriesId'], result['formattedNumber']), (series['id'], 'ND/2026/00001'))
            else:
                self.assertEqual((result['source'], result['formattedNumber']), ('EXTERNAL', None))
                protocol = self.req('simulate', 'POST', {**context, 'numberRole': 'INTERNAL_REGISTRATION'}, companyId=company)
                self.assertEqual((protocol['seriesId'], protocol['formattedNumber']), (series['id'], 'PROT-ND/2026/00001'))
        self.assertEqual(self.req('document-allocations', companyId=company)['total'], 0)

    def test_setup_fallback_and_read_only_preview(self):
        types = self.types()
        self.assertEqual(len(types), 15)
        company = self.company['id']
        doc_type = types['STOCK_TRANSFER']
        series = self.req('document-series', 'POST', self.series(doc_type, 'TR'), 201)
        settings = {'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': None,
                    'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False,
                    'internalRegistrationEnabled': False, 'isActive': True}
        setting = self.req('document-company-settings', 'POST', settings, 201)
        context = {'documentTypeId': doc_type, 'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
        expected = ('GENERAL', series['id'], '2026', 1, 'TR/2026/00001')
        for _ in range(2):
            value = self.req('simulate', 'POST', context, companyId=company)
            self.assertEqual(tuple(value[key] for key in ('source', 'seriesId', 'periodKey', 'sequenceNumber', 'formattedNumber')), expected)
        self.assertEqual(self.req('document-sequences', companyId=company)['total'], 0)
        self.assertEqual(self.req('document-allocations', companyId=company)['total'], 0)
        self.req('document-series', 'POST', self.series(doc_type, 'ALT'), 201)
        self.req('simulate', 'POST', context, expected=409, companyId=company)
        settings['defaultSeriesId'] = series['id']
        self.req('document-company-settings/' + setting['id'], 'PUT', {**settings, 'expectedVersion': setting['version']}, companyId=company)
        self.assertEqual(self.req('simulate', 'POST', context, companyId=company)['source'], 'COMPANY_DEFAULT')
        self.req('document-company-settings/' + setting['id'], 'PUT', {**settings, 'expectedVersion': setting['version']}, expected=409, companyId=company)

    def test_exact_company_grant_and_revocation(self):
        doc_type = self.types()['STOCK_TRANSFER']
        company, sister = self.company['id'], self.sister['id']
        self.req('document-series', 'POST', self.series(doc_type, 'ALLOWED'), 201)
        self.req('document-series', 'POST', self.series(doc_type, 'SISTER', companyId=sister), 201)
        actor, reader, _ = self.actor(['document-series.read'])
        self.req('document-series', client=actor, companyId=company, expected=403)
        self.assign_companies(reader, [self.company])
        page = self.req('document-series', client=actor, companyId=company)
        self.assertEqual([row['code'] for row in page['items']], ['ALLOWED'])
        self.assertEqual(page['total'], 1)
        self.req('document-series', client=actor, companyId=sister, expected=403)
        self.req('document-types', client=actor, expected=403)
        self.req('document-series', 'POST', self.series(doc_type, 'NO'), client=actor, expected=403)
        self.assign_companies(reader, [])
        self.req('document-series', client=actor, companyId=company, expected=403)
        status, body = self.root.request(self.scope('/api/data/document_series'))
        self.assertEqual(status, 404, body)

    def test_central_purchasing_and_external_number(self):
        company, sister = self.company['id'], self.sister['id']
        status, purchasing = self.root.request(self.scope('/api/data/purchasing-organizations/save'), 'POST', {
            'values': {'name': 'Acquisti di gruppo'},
            'coverage': [{'companyId': owner, 'siteScope': 'all_sites', 'siteIds': []} for owner in (company, sister)],
        })
        self.assertEqual(status, 201, purchasing)
        types = self.types()
        for owner, prefix in ((company, 'ODA-A'), (sister, 'ODA-B')):
            order = types['PURCHASE_ORDER']
            series = self.req('document-series', 'POST', self.series(order, prefix, companyId=owner,
                                                                      organizationIds=[purchasing['id']]), 201)
            setting = self.req('document-company-settings', 'POST', {
                'companyId': owner, 'documentTypeId': order, 'defaultSeriesId': None, 'numberingTrigger': 'ON_ISSUE',
                'allowManualNumbering': False, 'internalRegistrationEnabled': False, 'isActive': True,
            }, 201)
            self.req('document-purchasing-settings', 'POST', {
                'companyId': owner, 'companyDocumentSettingId': setting['id'], 'purchasingOrganizationId': purchasing['id'],
                'defaultSeriesId': series['id'], 'isActive': True,
            }, 201)
            context = {'documentTypeId': order, 'purchasingOrganizationId': purchasing['id'],
                       'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
            preview = self.req('simulate', 'POST', context, companyId=owner)
            self.assertEqual((preview['source'], preview['formattedNumber']), ('COMMERCIAL_DEFAULT', f'{prefix}/2026/00001'))

        invoice = types['PURCHASE_INVOICE']
        protocol = self.req('document-series', 'POST', self.series(invoice, 'PROT'), 201)
        self.req('document-company-settings', 'POST', {
            'companyId': company, 'documentTypeId': invoice, 'defaultSeriesId': protocol['id'], 'numberingTrigger': 'ON_ISSUE',
            'allowManualNumbering': False, 'internalRegistrationEnabled': True, 'isActive': True,
        }, 201)
        context = {'documentTypeId': invoice, 'purchasingOrganizationId': purchasing['id'],
                   'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
        preview = self.req('simulate', 'POST', context, companyId=company)
        self.assertEqual((preview['source'], preview['formattedNumber']), ('EXTERNAL', None))
        registration = self.req('simulate', 'POST', {**context, 'numberRole': 'INTERNAL_REGISTRATION'}, companyId=company)
        self.assertEqual(registration['formattedNumber'], 'PROT/2026/00001')

    def test_sales_restriction_replacement_and_tenant_isolation(self):
        company = self.company['id']

        def sales(owner, name):
            status, row = self.root.request(self.scope('/api/data/sales-organizations/save'), 'POST', {
                'values': {'name': name, 'company_id': owner},
            })
            self.assertEqual(status, 201, row)
            return row['id']

        parts, service, unrelated = (sales(owner, name) for owner, name in
            ((company, 'Ricambi'), (company, 'Assistenza'), (self.sister['id'], 'Altra azienda')))
        doc_type = self.types()['SALES_INVOICE']
        series = self.req('document-series', 'POST', self.series(doc_type, 'FV'), 201)
        route = f"document-series/{series['id']}"
        self.req('document-company-settings', 'POST', {
            'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': series['id'],
            'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False,
            'internalRegistrationEnabled': False, 'isActive': True,
        }, 201)
        denied = self.req(route + '/organizations', 'PUT', {
            'expectedVersion': series['version'], 'organizationIds': [parts, unrelated],
        }, expected=400, companyId=company)
        self.assertEqual(denied['field'], 'organizationIds')
        self.assertEqual(self.req(route, companyId=company)['organizationIds'], [])
        restricted = self.req(route + '/organizations', 'PUT', {
            'expectedVersion': series['version'], 'organizationIds': [parts],
        }, companyId=company)
        self.assertEqual((restricted['version'], restricted['organizationIds']), (series['version'] + 1, [parts]))
        payload = {'documentTypeId': doc_type, 'documentDate': '2026-12-01', 'numberRole': 'DOCUMENT_NUMBER'}
        self.assertEqual(self.req('simulate', 'POST', {**payload, 'salesOrganizationId': parts}, companyId=company)['source'], 'COMPANY_DEFAULT')
        refused = self.req('simulate', 'POST', {**payload, 'salesOrganizationId': service, 'requestedSeriesId': series['id']}, expected=400, companyId=company)
        self.assertEqual(refused['code'], 'document_series_requested_ineligible')
        self.req(route + '/organizations', 'PUT', {'expectedVersion': series['version'], 'organizationIds': []}, expected=409, companyId=company)
        self.req(route + '/organizations', 'PUT', {'expectedVersion': restricted['version'], 'organizationIds': []}, companyId=company)
        self.assertEqual(self.req('simulate', 'POST', {**payload, 'salesOrganizationId': service}, companyId=company)['source'], 'COMPANY_DEFAULT')
        other_code = 'other-' + uuid4().hex[:12]
        status, other_tenant = self.root.request('/api/data/tenants', 'POST', {'code': other_code, 'name': other_code})
        self.assertEqual(status, 201, other_tenant)
        status, response = self.root.request('/api/document/' + route + '?' + urlencode({'tenantId': other_tenant['id'], 'companyId': company}))
        self.assertEqual(status, 403, response)

    def test_audit_failure_rolls_back_configuration(self):
        doc_type = self.types()['STOCK_TRANSFER']
        self.fixture.sql("""
            CREATE FUNCTION public.document_test_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.resource='document-series' THEN RAISE EXCEPTION 'fixture-only rollback'; END IF;
                RETURN NEW;
            END $$;
            CREATE CONSTRAINT TRIGGER document_test_reject_audit AFTER INSERT ON foundation.audit_event
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.document_test_reject_audit();
        """)
        try:
            self.req('document-series', 'POST', self.series(doc_type, 'ROLLBACK'), 500)
            self.assertEqual(self.req('document-series', companyId=self.company['id'])['total'], 0)
        finally:
            self.fixture.sql('DROP TRIGGER document_test_reject_audit ON foundation.audit_event; DROP FUNCTION public.document_test_reject_audit();')
        row = self.req('document-series', 'POST', self.series(doc_type, 'COMMIT'), 201)
        self.assertEqual(self.fixture.sql(f"SELECT count(*) FROM foundation.audit_event WHERE record_id='{row['id']}'::uuid;").stdout.strip(), '1')

    def structure_context(self, code='STOCK_TRANSFER'):
        company = self.company['id']
        doc_type = self.types()[code]
        self.req('document-company-settings', 'POST', {
            'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': None,
            'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False,
            'internalRegistrationEnabled': False, 'isActive': True,
        }, 201)
        return {'documentTypeId': doc_type, 'documentDate': '2026-12-01'}

    def sales_structure_context(self):
        context = self.structure_context('SALES_ORDER')
        status, sales = self.root.request(self.scope('/api/data/sales-organizations/save'), 'POST', {
            'values': {'name': 'Vendite struttura', 'company_id': self.company['id']},
        })
        self.assertEqual(status, 201, sales)
        return {**context, 'salesOrganizationId': sales['id']}

    @staticmethod
    def company_parties(*roles):
        return [{'role': role, 'sourceType': 'COMPANY'} for role in roles]

    def sales_parties(self):
        return self.company_parties('ISSUER', 'SOLD_TO', 'SHIP_TO', 'BILL_TO', 'PAYER')

    def test_structure_area_filters_types_and_rejects_cross_domain_preview(self):
        company = self.company['id']
        types = self.types()
        sales = self.sales_structure_context()
        purchases = self.structure_context('PURCHASE_ORDER')
        status, organization = self.root.request(self.scope('/api/data/purchasing-organizations/save'), 'POST', {
            'values': {'name': 'Acquisti struttura'},
            'coverage': [{'companyId': company, 'siteScope': 'all_sites', 'siteIds': []}],
        })
        self.assertEqual(status, 201, organization)
        contexts = {'sales': sales, 'purchases': {**purchases, 'purchasingOrganizationId': organization['id']}}
        for area, prefix, other in [('sales', 'SALES_', 'PURCHASE_ORDER'), ('purchases', 'PURCHASE_', 'SALES_ORDER')]:
            path = f'structure/{area}'
            expected = {code for code in types if code.startswith(prefix)}
            if area == 'sales':
                expected.add('WORKSHOP_ORDER')
            page = self.req(path + '/options', kind='types', companyId=company, pageSize=2)
            self.assertEqual(page['total'], len(expected))
            actual = self.req(path + '/options', kind='types', companyId=company)
            self.assertEqual({row['code'] for row in actual['items']}, expected)
            workshop = self.req(path + '/options', kind='types', companyId=company, q='WORKSHOP_ORDER')
            self.assertEqual([(row['id'], row['commercialContextType']) for row in workshop['items']],
                             [(types['WORKSHOP_ORDER'], 'SALES')] if area == 'sales' else [])
            other_lookup = 'purchasing-organizations' if area == 'sales' else 'sales-organizations'
            self.req(path + '/options', kind=other_lookup, companyId=company, expected=400)
            required = self.sales_parties() if area == 'sales' else self.company_parties('ISSUER', 'SUPPLIER')
            for role in required:
                error = self.req(path + '/preview', 'POST', {**contexts[area], 'view': 'PUBLIC',
                    'parties': [entry for entry in required if entry != role], 'lines': []}, 400, companyId=company)
                self.assertEqual((error['code'], error['field']),
                                 ('document_customization_required', f"requiredPartyRoles.{role['role']}"))
            preview = self.req(path + '/preview', 'POST', {**contexts[area], 'view': 'PUBLIC', 'parties': required, 'lines': []}, companyId=company)
            self.assertEqual(preview['header']['documentDate'], '2026-12-01')
            wrong_types = [other, 'STOCK_TRANSFER']
            if area == 'purchases':
                wrong_types.append('WORKSHOP_ORDER')
            for wrong_type in wrong_types:
                result = self.req(path + '/preview', 'POST', {
                    'documentTypeId': types[wrong_type], 'documentDate': '2026-12-01', 'view': 'PUBLIC', 'parties': [], 'lines': [],
                }, 400, companyId=company)
                self.assertEqual(result['code'], 'document_type_ineligible')

    def test_structure_workshop_order_preview_in_sales(self):
        company = self.company['id']
        sales = self.sales_structure_context()
        workshop = self.structure_context('WORKSHOP_ORDER')
        body = {**sales, **workshop, 'view': 'OPERATIONAL', 'parties': self.sales_parties(), 'lines': []}
        preview = self.req('structure/sales/preview', 'POST', body, companyId=company)
        self.assertEqual(preview['header']['identity']['documentTypeId'], workshop['documentTypeId'])
        self.assertIsNone(preview['header']['identity']['documentNumber'])
        self.req('structure/sales/preview', 'POST', {**body, 'salesOrganizationId': None}, 400, companyId=company)

    def test_structure_preview_filters_on_server_without_allocation(self):
        company, tenant = self.company['id'], self.tenant_id
        ctx = self.structure_context()
        category, kind, base, pack, item, partner, address = [str(uuid4()) for _ in range(7)]
        seeded = self.fixture.sql(f"""BEGIN;
            INSERT INTO masterdata.catalog_category(id,tenant_id,name) VALUES ('{category}','{tenant}','Lubrificanti');
            INSERT INTO masterdata.catalog_item_type(id,tenant_id,name,kind) VALUES ('{kind}','{tenant}','Beni','GOOD');
            INSERT INTO masterdata.catalog_unit_of_measure(id,tenant_id,code,name,dimension,factor_to_base,decimal_places,is_base,conversion_scope)
                VALUES ('{base}','{tenant}','LPROVA','Litro di prova','VOLUME',1,3,false,'UNIVERSAL'), ('{pack}','{tenant}','FUSTOPROVA','Fusto di prova','VOLUME',NULL,0,false,'ITEM');
            INSERT INTO masterdata.catalog_item(id,tenant_id,code,name,item_type_id,category_id,base_uom_id,activated_at)
                VALUES ('{item}','{tenant}','LOGISTICO','Descrizione logistica', '{kind}','{category}','{base}',now());
            INSERT INTO masterdata.catalog_item_unit(tenant_id,item_id,uom_id,conversion_numerator,conversion_denominator)
                VALUES ('{tenant}','{item}','{pack}',208,1);
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name)
                VALUES ('{partner}','{tenant}','ORGANIZATION','ACTIVE','CLIENTE','Cliente struttura');
            INSERT INTO masterdata.business_partner_address(id,tenant_id,business_partner_id,label,street,postal_code,city,country_code)
                VALUES ('{address}','{tenant}','{partner}','Spedizione','Via Prova','80100','Napoli','IT');
            COMMIT;""", check=False)
        self.assertEqual(seeded.returncode, 0, seeded.stderr)
        self.assertEqual(self.req('structure/options', companyId=company, kind='items', q='LOGISTICO')['total'], 1)
        self.assertEqual(self.req('structure/options', companyId=company, kind='item-uoms', itemId=item, q='FUSTO')['items'][0]['id'], pack)
        body = {**ctx, 'externalReference': 'Struttura', 'publicNotes': 'Testata pubblica', 'internalNotes': 'Riservato testata',
                'parties': [{'role': 'ISSUER', 'sourceType': 'COMPANY'}, {'role': 'SHIP_TO', 'sourceType': 'BUSINESS_PARTNER',
                            'businessPartnerId': partner, 'sourceAddressId': address}],
                'lines': [{'lineType': 'TEXT', 'textVisibility': 'INTERNAL', 'description': 'Riservato testo'},
                          {'lineType': 'ITEM', 'itemId': item, 'uomId': pack, 'quantity': '3', 'displayItemCode': 'COMMERCIALE',
                           'description': 'Descrizione commerciale', 'publicNotes': 'Nota pubblica', 'internalNotes': 'Riservato riga'},
                          {'lineType': 'TEXT', 'textVisibility': 'PUBLIC', 'description': 'Testo pubblico'}]}
        operational = self.req('structure/preview', 'POST', {**body, 'view': 'OPERATIONAL'}, companyId=company)
        line = operational['lines'][1]
        self.assertEqual([row['lineNumber'] for row in operational['lines']], [10, 20, 30])
        self.assertEqual((line['itemSnapshot']['itemCode'], line['displayItemCode']), ('LOGISTICO', 'COMMERCIALE'))
        from decimal import Decimal
        self.assertEqual(Decimal(line['quantity']['baseQuantity']), Decimal('624'))
        self.assertEqual(operational['parties'][1]['snapshot']['address']['city'], 'Napoli')
        public = self.req('structure/preview', 'POST', {**body, 'view': 'PUBLIC'}, companyId=company)
        self.assertEqual([row['description'] for row in public['lines']], ['Descrizione commerciale', 'Testo pubblico'])
        self.assertEqual(public['lines'][0]['publicNotes'], 'Nota pubblica')
        self.assertEqual(public['header']['publicNotes'], 'Testata pubblica')
        self.assertNotIn('internalNotes', public['header'])
        for row in public['lines']:
            self.assertTrue({'lineNumber', 'internalNotes', 'itemId', 'itemSnapshot', 'textVisibility', 'baseQuantity'}.isdisjoint(row))
        self.assertNotIn('Riservato', str(public))
        self.assertEqual(self.req('document-sequences', companyId=company)['total'], 0)
        self.assertEqual(self.req('document-allocations', companyId=company)['total'], 0)
        invalid = {**body, 'view': 'PUBLIC', 'lines': [{'lineType': 'TEXT', 'textVisibility': 'PUBLIC', 'description': 'Testo', 'itemId': item}]}
        self.req('structure/preview', 'POST', invalid, expected=400, companyId=company)

    def test_structure_preview_requires_exact_company_action_and_fresh_grant(self):
        company, sister = self.company['id'], self.sister['id']
        body = {**self.structure_context(), 'parties': [], 'lines': [], 'view': 'OPERATIONAL'}
        actor, preview, _ = self.actor(['document-structure.preview'])
        self.req('structure/preview', 'POST', body, companyId=company, client=actor, expected=403)
        self.assign_companies(preview, [self.company])
        self.assertEqual([row['id'] for row in self.req('structure/companies', client=actor)['items']], [company])
        self.req('structure/preview', 'POST', body, companyId=company, client=actor)
        self.req('structure/options', kind='items', companyId=sister, client=actor, expected=403)
        self.req('structure/preview', 'POST', body, companyId=sister, client=actor, expected=403)
        self.req('simulate', 'POST', {**body, 'numberRole': 'DOCUMENT_NUMBER'}, companyId=company, client=actor, expected=403)
        self.assign_companies(preview, [])
        self.req('structure/preview', 'POST', body, companyId=company, client=actor, expected=403)

    def test_structure_party_choices_page_addresses_and_standalone_partners(self):
        tenant = self.tenant_id
        grouped, standalone, inactive, first, second = (str(uuid4()) for _ in range(5))
        self.fixture.sql(f"""BEGIN;
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name) VALUES
                ('{grouped}','{tenant}','ORGANIZATION','ACTIVE','SCELTA-A','Scelta Alpha'),
                ('{standalone}','{tenant}','ORGANIZATION','ACTIVE','SCELTA-B','Scelta Beta'),
                ('{inactive}','{tenant}','ORGANIZATION','BLOCKED','SCELTA-C','Scelta C');
            INSERT INTO masterdata.business_partner_address(id,tenant_id,business_partner_id,label,street,postal_code,city,country_code) VALUES
                ('{first}','{tenant}','{grouped}','A','Via Roma','00100','Roma','IT'),
                ('{second}','{tenant}','{grouped}','B','Via Milano','20100','Milano','IT');
            COMMIT;""")
        path = 'structure/sales/options'
        query = {'kind':'party-choices','companyId':self.company['id'],'documentTypeId':self.types()['SALES_ORDER'],'q':'SCELTA','pageSize':1}
        first_page = self.req(path, page=1, **query)
        self.assertEqual(first_page, {'total':3,'items':[{'partner':{'id':grouped,'code':'SCELTA-A','name':'Scelta Alpha'},
                                                         'address':{'id':first,'name':'A · Via Roma · Roma'}}]})
        self.assertEqual(self.req(path, page=2, **query)['items'][0]['address']['id'], second)
        self.assertEqual(self.req(path, page=3, **query), {'total':3,'items':[{'partner':{'id':standalone,'code':'SCELTA-B','name':'Scelta Beta'},'address':None}]})
        self.assertEqual(self.req(path, **{**query,'q':'S'}), {'total':0,'items':[]})
        self.req('structure/purchases/options', expected=400, **query)
        actor, preview, _ = self.actor(['document-structure.preview'])
        self.assign_companies(preview, [self.sister])
        self.req(path, client=actor, expected=403, **query)

    def test_partner_search_uses_the_same_identity_across_contexts(self):
        tenant, company = self.tenant_id, self.company['id']
        partner, blocked, link = (str(uuid4()) for _ in range(3))
        other_code = 'bp-other-' + uuid4().hex[:12]
        status, other = self.root.request('/api/data/tenants', 'POST', {'code': other_code, 'name': other_code})
        self.assertEqual(status, 201, other)
        foreign = str(uuid4())
        self.fixture.sql(f"""
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name) VALUES
                ('{partner}','{tenant}','ORGANIZATION','ACTIVE','FISC-421','Partner ricerca condivisa'),
                ('{blocked}','{tenant}','ORGANIZATION','BLOCKED','FISC-422','Partner non operativo'),
                ('{foreign}','{other['id']}','ORGANIZATION','ACTIVE','FISC-421','Partner di altro tenant');
            INSERT INTO masterdata.business_partner_tax_identifier(tenant_id,business_partner_id,country_code,identifier_type,value,normalized_value) VALUES
                ('{tenant}','{partner}','IT','VAT','12345678903','12345678903'),
                ('{tenant}','{partner}','IT','FISCAL_CODE','TESTFISC01','TESTFISC01'),
                ('{tenant}','{blocked}','IT','VAT','12345678904','12345678904'),
                ('{other['id']}','{foreign}','IT','VAT','12345678903','12345678903');
            INSERT INTO masterdata.business_partner_contact_channel(tenant_id,business_partner_id,channel_type,value)
                VALUES('{tenant}','{partner}','EMAIL','search-fixture@example.invalid');
            INSERT INTO masterdata.company_business_partner(id,tenant_id,company_id,business_partner_id)
                VALUES('{link}','{tenant}','{company}','{partner}');
            INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
                VALUES('{tenant}','{link}','CUSTOMER');
        """)
        types = self.types()
        routes = [
            ('/api/data/business-partners', {}, 'search', 'id'),
            ('/api/business-partner-companies', {}, 'search', 'business_partner_id'),
            (f'/api/companies/{company}/business-partners', {}, 'search', 'business_partner_id'),
            ('/api/tax/determination-options', {'company_id': company, 'kind': 'partner'}, 'search', 'id'),
            ('/api/pricing/determination/lookups', {'companyId': company, 'direction': 'SALE', 'kind': 'partners'}, 'search', 'id'),
            *((f'/api/pricing/{family}/options', {'companyId': company, 'direction': 'SALE', 'kind': 'partners', 'action': 'create'}, 'search', 'id')
              for family in ('price-list-assignments', 'policy-assignments')),
            *((f'/api/document/structure/{area}/options', {'companyId': company, 'documentTypeId': types[code], 'kind': kind}, 'q', 'id')
              for area, code in (('sales', 'SALES_ORDER'), ('purchases', 'PURCHASE_ORDER'))
              for kind in ('business-partners', 'party-choices')),
        ]

        def find(route, term, client=None, expected=200, **extra):
            path, options, key, field = route
            query = urlencode({'tenantId': tenant, **options, key: term, 'pageSize': 1, **extra})
            status, data = (client or self.root).request(f'{path}?{query}')
            self.assertEqual(status, expected, (path, data))
            if expected != 200:
                return None
            return data['total'], [(row.get('partner') or row)[field] for row in data['items']]

        for route in routes:
            for term in ('12345678903', 'it 123.456-78903', 'testfisc01', 'fisc-421', 'ricerca condivisa'):
                with self.subTest(path=route[0], kind=route[1].get('kind'), term=term):
                    self.assertEqual(find(route, term), (1, [partner]))
            with self.subTest(path=route[0], page=2):
                self.assertEqual(find(route, '12345678903', page=2), (1, []))

        docs = next(route for route in routes if route[0].endswith('/sales/options'))
        pricing = next(route for route in routes if route[0].endswith('/determination/lookups'))
        fiscal = next(route for route in routes if route[0].endswith('/determination-options'))
        self.fixture.sql(f"""
            INSERT INTO masterdata.business_partner_address(tenant_id,business_partner_id,street,postal_code,city,country_code)
                VALUES('{tenant}','{partner}','Via Prova','10100','Torino','IT'),
                      ('{tenant}','{partner}','Rue de test','75001','Paris','FR'),
                      ('{other['id']}','{foreign}','Via Prova','10100','Torino','IT');
        """)
        criteria = {'bpCode':'FISC-421', 'bpName':'ricerca condivisa', 'bpTaxId':'it 123.456-78903'}
        for route in (route for route in routes if route[1].get('kind') != 'party-choices'):
            with self.subTest(path=route[0], advanced=True):
                self.assertEqual(find(route, '', **criteria), (1, [partner]))
                self.assertEqual(find(route, '', page=2, **criteria), (1, []))
                self.assertEqual(find(route, '', **{**criteria, 'bpName':'non operativo'}), (0, []))
        for route in (*routes[:3], docs):
            self.assertEqual(find(route, '', bpCity='Torino', bpPostalCode='10100', bpCountry='IT', **criteria), (1, [partner]))
            self.assertEqual(find(route, '', bpCity='Torino', bpPostalCode='75001', bpCountry='IT', **criteria), (0, []))
        self.assertEqual(find(fiscal, '', bpTaxType='VAT', bpTaxCountry='IT', **criteria), (1, [partner]))
        self.assertEqual(find(fiscal, '', bpTaxType='FISCAL_CODE', bpTaxCountry='IT', **criteria), (0, []))
        find(pricing, '', bpCity='Torino', expected=400)
        self.assertEqual(find(routes[0], '12345678904', status='BLOCKED'), (1, [blocked]))
        self.assertEqual(find(docs, '12345678904'), (0, []))
        self.assertEqual(find(pricing, '12345678903', direction='PURCHASE'), (0, []))
        self.assertEqual(find(routes[0], 'search-fixture@example.invalid'), (1, [partner]))
        self.assertEqual(find(docs, 'search-fixture@example.invalid'), (0, []))
        actor, preview, _ = self.actor(['document-structure.preview'])
        self.assign_companies(preview, [self.sister])
        find(docs, '12345678903', client=actor, expected=403)
        find(docs, '', client=actor, expected=403, **criteria)
        self.assign_companies(preview, [self.company])
        self.assertEqual(find(docs, '12345678903', client=actor), (1, [partner]))
        find(routes[0], '12345678903', client=actor, expected=403)

    def test_structure_party_summary_is_read_only_and_company_scoped(self):
        from test_api import Client

        company, sister, tenant = self.company['id'], self.sister['id'], self.tenant_id
        types = self.types()
        path = 'structure/sales/party-summary'
        query = {'companyId': company, 'documentTypeId': types['SALES_ORDER'], 'documentDate': '2026-12-01'}
        actor, preview, _ = self.actor(['document-structure.preview'])
        self.assign_companies(preview, [self.company])
        unrelated, reader, _ = self.actor(['document-series.read'])
        self.assign_companies(reader, [self.company])
        snapshot_sql = f"""SELECT
            (SELECT count(*) FROM foundation.audit_event WHERE tenant_id='{tenant}'),
            (SELECT count(*) FROM document.document_number_sequences WHERE tenant_id='{tenant}'),
            (SELECT count(*) FROM document.document_number_allocations WHERE tenant_id='{tenant}');"""
        before = self.fixture.sql(snapshot_sql).stdout
        self.assertEqual(self.req(path, client=actor, **query), {
            'legalName': self.company['name'], 'code': None, 'vatNumber': None, 'taxCode': None,
            'address': None, 'email': None, 'phone': None,
        })

        site, sister_site, disabled_site, partner, other, blocked, foreign, address, wrong_address = (
            str(uuid4()) for _ in range(9))
        code = 'doc-foreign-' + uuid4().hex[:12]
        status, foreign_tenant = self.root.request('/api/data/tenants', 'POST', {'code': code, 'name': code})
        self.assertEqual(status, 201, foreign_tenant)
        self.fixture.sql(f"""
            INSERT INTO foundation.site(id,tenant_id,company_id,name,address,city,province,postal_code,country_code,is_enabled) VALUES
                ('{site}','{tenant}','{company}','Sede','Via Sede 1','Napoli','NA','80100','IT',true),
                ('{sister_site}','{tenant}','{sister}','Altra sede','Via Sede 2','Napoli','NA','80100','IT',true),
                ('{disabled_site}','{tenant}','{company}','Sede chiusa','Via Sede 3','Napoli','NA','80100','IT',false);
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name) VALUES
                ('{partner}','{tenant}','ORGANIZATION','ACTIVE','CLIENTE','Cliente riepilogo'),
                ('{other}','{tenant}','ORGANIZATION','ACTIVE','ALTRO','Altro cliente'),
                ('{blocked}','{tenant}','ORGANIZATION','BLOCKED','BLOCCATO','Cliente bloccato'),
                ('{foreign}','{foreign_tenant['id']}','ORGANIZATION','ACTIVE','ESTERO','Altro tenant');
            INSERT INTO masterdata.business_partner_address(id,tenant_id,business_partner_id,label,street,street_number,postal_code,city,country_code) VALUES
                ('{address}','{tenant}','{partner}','Spedizione','Via Cliente','7','20100','Milano','IT'),
                ('{wrong_address}','{tenant}','{other}','Altra sede','Via Cliente','8','20100','Milano','IT');
            INSERT INTO masterdata.business_partner_address_usage(tenant_id,business_partner_id,address_id,usage,is_default)
                VALUES ('{tenant}','{partner}','{address}','SHIPPING',true);
            INSERT INTO masterdata.business_partner_tax_identifier(tenant_id,business_partner_id,country_code,identifier_type,value,normalized_value) VALUES
                ('{tenant}','{partner}','IT','VAT','IT12345678901','IT12345678901'),
                ('{tenant}','{partner}','IT','FISCAL_CODE','12345678901','12345678901');
            INSERT INTO masterdata.business_partner_contact_channel(tenant_id,business_partner_id,channel_type,value,is_primary) VALUES
                ('{tenant}','{partner}','EMAIL','document-party@example.invalid',true),
                ('{tenant}','{partner}','EMAIL','secondary@example.invalid',false),
                ('{tenant}','{partner}','PHONE','+3902123456',true),
                ('{tenant}','{partner}','MOBILE','+393331234567',true);
        """)
        self.assertEqual(self.req(path, client=actor, siteId=site, **query)['address']['addressLine1'], 'Via Sede 1')
        selected = {**query, 'businessPartnerId': partner}
        summary = {'legalName': 'Cliente riepilogo', 'code': 'CLIENTE', 'vatNumber': 'IT12345678901',
                   'taxCode': '12345678901', 'address': None, 'email': 'document-party@example.invalid', 'phone': '+3902123456'}
        self.assertEqual(self.req(path, client=actor, **selected), summary)
        summary['address'] = {'name': 'Spedizione', 'addressLine1': 'Via Cliente 7', 'addressLine2': None,
                              'postalCode': '20100', 'city': 'Milano', 'province': None, 'countryCode': 'IT'}
        for area, doc_type in (('sales', 'SALES_ORDER'), ('sales', 'WORKSHOP_ORDER'), ('purchases', 'PURCHASE_ORDER')):
            with self.subTest(area=area, doc_type=doc_type):
                self.assertEqual(self.req(f'structure/{area}/party-summary', client=actor, sourceAddressId=address,
                                          **{**selected, 'documentTypeId': types[doc_type]}), summary)
        options = self.req('structure/sales/options', client=actor, kind='business-partners', q='Cliente riepilogo', companyId=company)
        self.assertEqual(options['items'], [{'id': partner, 'name': 'Cliente riepilogo', 'code': 'CLIENTE'}])
        for bad, field, error in (
            ({'documentTypeId': types['PURCHASE_ORDER']}, 'documentTypeId', 'document_type_ineligible'),
            ({'documentDate': '2026-02-29'}, 'documentDate', 'document_invalid_field'),
            ({'siteId': sister_site}, 'siteId', 'document_site_ineligible'),
            ({'siteId': disabled_site}, 'siteId', 'document_site_ineligible'),
            ({'businessPartnerId': foreign}, 'businessPartnerId', 'document_party_partner_ineligible'),
            ({'businessPartnerId': blocked}, 'businessPartnerId', 'document_party_partner_ineligible'),
            ({'sourceAddressId': address}, 'sourceAddressId', 'document_invalid_field'),
            ({'businessPartnerId': partner, 'sourceAddressId': wrong_address}, 'sourceAddressId', 'document_party_address_ineligible'),
            ({'role': 'SUPPLIER'}, 'role', 'document_invalid_field'),
        ):
            with self.subTest(bad=bad):
                result = self.req(path, client=actor, expected=400, **{**query, **bad})
                self.assertEqual((result['field'], result['code']), (field, error))
        url = '/api/document/' + path + '?' + urlencode({'tenantId': tenant, **query})
        self.assertEqual(Client().request(url)[0], 401)
        self.assertEqual(actor.request(url + '&companyId=' + company)[0], 400)
        self.req(path, 'POST', {}, 404, client=actor, **query)
        self.req(path, client=unrelated, expected=403, **selected)
        self.req(path, client=actor, expected=403, **{**query, 'companyId': sister})
        status, _ = actor.request(url.replace(tenant, foreign_tenant['id'], 1))
        self.assertEqual(status, 403)
        self.assertEqual(self.fixture.sql(snapshot_sql).stdout, before)
        self.assign_companies(preview, [])
        self.req(path, client=actor, expected=403, **selected)

        public = self.req('structure/sales/preview', 'POST', {
            **self.sales_structure_context(), 'view': 'PUBLIC', 'lines': [],
            'parties': [{'role': 'SOLD_TO', 'sourceType': 'BUSINESS_PARTNER',
                         'businessPartnerId': partner, 'sourceAddressId': address}, *self.company_parties('ISSUER', 'SHIP_TO', 'BILL_TO', 'PAYER')],
        }, companyId=company)
        sold_to, = [party for party in public['parties'] if party['role'] == 'SOLD_TO']
        self.assertEqual(sold_to, {'role': 'SOLD_TO', 'legalName': summary['legalName'], 'address': summary['address']})

    def test_company_customization_round_trip_and_preview(self):
        company, sister = self.company['id'], self.sister['id']
        context = self.sales_structure_context()
        doc_type = context['documentTypeId']
        profile_path = 'structure/sales/profile'
        setup = 'document-company-settings'
        setting = self.req(setup, companyId=company)['items'][0]
        self.assertEqual(self.req(profile_path, companyId=sister, documentTypeId=doc_type), {'customization': {}})
        rules = {'fields': {'externalReference': {'mode': 'REQUIRED', 'defaultValue': 'Proposta iniziale'},
                            'internalNotes': {'mode': 'HIDDEN'}}, 'requiredPartyRoles': ['RECIPIENT']}
        route = f"{setup}/{setting['id']}"
        write = {'defaultSeriesId': None, 'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False,
                 'internalRegistrationEnabled': False, 'isActive': True, 'expectedVersion': setting['version']}
        saved = self.req(route, 'PUT', {**write, 'customization': rules}, companyId=company)
        self.assertEqual(saved['version'], setting['version'] + 1)
        self.assertEqual(saved['customization'], rules)
        self.assertEqual(self.req(route, companyId=company), saved)
        self.assertEqual(self.req(profile_path, companyId=company, documentTypeId=doc_type)['customization'], rules)
        self.req(route, 'PUT', {**write, 'customization': {}}, expected=409, companyId=company)

        preview = {**context, 'parties': [*self.sales_parties(), *self.company_parties('RECIPIENT')], 'lines': [], 'view': 'PUBLIC'}
        for path in ('structure/sales/preview', 'structure/preview'):
            missing = self.req(path, 'POST', preview, 400, companyId=company)
            self.assertEqual((missing['code'], missing['field']), ('document_customization_required', 'externalReference'))
            hidden = self.req(path, 'POST', {**preview, 'externalReference': 'Valido', 'internalNotes': 'Nascosto'}, 400, companyId=company)
            self.assertEqual((hidden['code'], hidden['field']), ('document_customization_hidden', 'internalNotes'))
            missing_party = self.req(path, 'POST', {**preview, 'externalReference': 'Valido', 'parties': self.sales_parties()}, 400, companyId=company)
            self.assertEqual((missing_party['code'], missing_party['field']), ('document_customization_required', 'parties'))
            result = self.req(path, 'POST', {**preview, 'externalReference': 'Valido'}, companyId=company)
            self.assertEqual(result['header']['externalReference'], 'Valido')

        retained = self.req(route, 'PUT', {**write, 'expectedVersion': saved['version']}, companyId=company)
        self.assertEqual(retained['customization'], rules)
        cleared = self.req(route, 'PUT', {**write, 'expectedVersion': retained['version'], 'customization': {}}, companyId=company)
        self.assertEqual(cleared['customization'], {})
        self.assertIsNone(self.req('structure/sales/preview', 'POST', preview, companyId=company)['header']['externalReference'])
        self.assertEqual(self.req('document-allocations', companyId=company)['total'], 0)
        self.assertEqual(self.req('document-sequences', companyId=company)['total'], 0)

    def test_company_customization_reference_choices_and_permissions(self):
        company, sister, tenant = self.company['id'], self.sister['id'], self.tenant_id
        active, inactive, foreign = [str(uuid4()) for _ in range(3)]
        self.fixture.sql(f"""
            INSERT INTO foundation.site(id,tenant_id,company_id,code,name,address,city,province,postal_code,country_code,is_enabled)
            VALUES ('{active}','{tenant}','{company}','MAIN','Sede principale','Via Prova 1','Napoli','NA','80100','IT',true),
                   ('{inactive}','{tenant}','{company}','OLD','Sede chiusa','Via Prova 2','Napoli','NA','80100','IT',false),
                   ('{foreign}','{tenant}','{sister}','SISTER','Sede altra azienda','Via Prova 3','Napoli','NA','80100','IT',true);
            UPDATE foundation.currency SET is_enabled=false WHERE code='USD';
        """)
        setup = 'document-company-settings'
        try:
            editor, role, _ = self.actor([setup + '.create'])
            self.assign_companies(role, [self.company])
            for kind, q, ids in (('sites', 'Sede', [active]), ('currencies', 'Euro EUR', ['EUR']), ('currencies', 'USD', [])):
                result = self.req('options', section=setup, kind=kind, q=q, pageSize=1, companyId=company, client=editor)
                self.assertEqual(result['total'], len(ids), (kind, q, result))
                self.assertEqual([row['id'] for row in result['items']], ids)
                self.req('options', section=setup, kind=kind, companyId=sister, client=editor, expected=403)
            doc_type = self.types()['WORKSHOP_ORDER']
            profile = 'structure/sales/profile'
            self.req(profile, companyId=company, documentTypeId=doc_type, client=editor, expected=403)
            write = {'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': None, 'numberingTrigger': None,
                     'allowManualNumbering': False, 'internalRegistrationEnabled': False, 'isActive': True}

            def choices(site, currency):
                return {'fields': {'siteId': {'mode': 'OPTIONAL', 'defaultValue': site},
                                   'currencyCode': {'mode': 'REQUIRED', 'defaultValue': currency}}}

            for site, currency, field in ((inactive, 'EUR', 'siteId'), (foreign, 'EUR', 'siteId'),
                                          (' ' + active, 'EUR', 'siteId'),
                                          (active, 'USD', 'currencyCode'), (active, 'ZZZ', 'currencyCode')):
                denied = self.req(setup, 'POST', {**write, 'customization': choices(site, currency)}, 400, client=editor)
                self.assertEqual((denied['code'], denied['field']),
                                 ('document_invalid_field', f'customization.fields.{field}.defaultValue'))
            self.assertEqual(self.req(setup, companyId=company)['total'], 0)
            saved = self.req(setup, 'POST', {**write, 'customization': choices(active.upper(), 'EUR')}, 201, client=editor)
            self.assertEqual(saved['customization'], choices(active, 'EUR'))
            references = saved['customizationReferences']
            self.assertEqual(references['siteId'], {'id': active, 'name': 'Sede principale', 'code': 'MAIN'})
            self.assertEqual((references['currencyCode']['id'], references['currencyCode']['code']), ('EUR', 'EUR'))
            self.assertTrue(references['currencyCode']['name'])
            self.assertEqual(self.req(profile, companyId=company, documentTypeId=doc_type), {
                'customization': choices(active, 'EUR'), 'customizationReferences': references,
            })
            self.req('structure/purchases/profile', companyId=company, documentTypeId=doc_type, expected=400)
            self.assertEqual(self.req(profile, companyId=sister, documentTypeId=doc_type), {'customization': {}})
            self.fixture.sql(f"UPDATE foundation.site SET is_enabled=false WHERE id='{active}';")
            self.assertEqual(self.req(profile, companyId=company, documentTypeId=doc_type), {
                'customization': choices(active, 'EUR'), 'customizationReferences': {'currencyCode': references['currencyCode']},
            })
            self.assertEqual(self.req(f'{setup}/{saved["id"]}', companyId=company)['customizationReferences'], references)
        finally:
            self.fixture.sql("UPDATE foundation.currency SET is_enabled=true WHERE code='USD';")

    def test_company_customization_rejects_malformed_input_and_audits_changes(self):
        company, setup = self.company['id'], 'document-company-settings'
        doc_type = self.types()['STOCK_TRANSFER']
        write = {'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': None, 'numberingTrigger': None,
                 'allowManualNumbering': False, 'internalRegistrationEnabled': False, 'isActive': True}
        original = {'fields': {'externalReference': {'mode': 'OPTIONAL', 'defaultValue': 'Prima'}}, 'requiredPartyRoles': ['ISSUER']}
        saved = self.req(setup, 'POST', {**write, 'customization': original}, 201)
        route = f"{setup}/{saved['id']}"
        update = {key: value for key, value in write.items() if key != 'documentTypeId'} | {'expectedVersion': saved['version']}

        malformed = [None, [], {'fields': None}, {'requiredPartyRoles': None}, {'unknown': {}},
                     {'requiredPartyRoles': ['ISSUER', 'ISSUER']}, {'requiredPartyRoles': ['CARRIER_X']},
                     {'requiredPartyRoles': [0]}, {'fields': {'externalReference': {}}},
                     {'fields': {'siteId': {'mode': 'OPTIONAL', 'defaultValue': str(uuid4()).replace('-', '')}}}]
        for field in ('companyId', 'documentDate', 'salesOrganizationId', 'purchasingOrganizationId', 'documentTypeId'):
            malformed.append({'fields': {field: {'mode': 'HIDDEN'}}})
        for mode, value in (('HIDDEN', 'incompatibile'), ('required', 'minuscolo'), ('REQUIRED', None),
                            ('OPTIONAL', ' '), ('OPTIONAL', 12), ('OPTIONAL', '\0'), ('OPTIONAL', '\ud800'),
                            ('OPTIONAL', 'x' * 256)):
            malformed.append({'fields': {'externalReference': {'mode': mode, 'defaultValue': value}}})
        malformed.append({'fields': {'externalDocumentNumber': {'mode': 'OPTIONAL', 'defaultValue': 'Non ammesso'}}})
        for value in malformed:
            with self.subTest(customization=repr(value)[:100]):
                denied = self.req(route, 'PUT', {**update, 'customization': value}, 400, companyId=company)
                self.assertEqual(denied['code'], 'document_invalid_field')

        from json import dumps, loads
        from urllib.error import HTTPError
        from urllib.request import Request
        token = self.root.request('/api/auth/csrf')[1]['token']
        raw = dumps(update)[:-1] + ',"customization":{"fields":{"externalReference":{"mode":"OPTIONAL","mode":"HIDDEN"}}}}'
        request = Request(self.fixture.ORIGIN + f'/api/document/{route}?' + urlencode({'tenantId': self.tenant_id, 'companyId': company}),
                          data=raw.encode(), method='PUT', headers={'Origin': self.fixture.ORIGIN, 'X-CSRF-TOKEN': token,
                                                                     'Content-Type': 'application/json'})
        with self.assertRaises(HTTPError) as error:
            self.root.opener.open(request, timeout=20)
        with error.exception as response:
            self.assertEqual(response.code, 400)
            self.assertEqual(loads(response.read())['code'], 'document_invalid_field')

        self.assertEqual(self.req(route, companyId=company), saved)

        def audit():
            rows = self.fixture.sql(f"SELECT details FROM foundation.audit_event WHERE record_id='{saved['id']}' ORDER BY created_at;")
            return [loads(row) for row in rows.stdout.splitlines()]

        self.assertEqual(len(audit()), 1)
        candidate = {**update, 'customization': {'fields': {'externalReference': {'mode': 'OPTIONAL', 'defaultValue': '  Dopo  '}}}}
        self.fixture.sql(f"""
            CREATE FUNCTION public.document_test_reject_customization_audit() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.record_id='{saved['id']}' THEN RAISE EXCEPTION 'fixture-only rollback'; END IF;
                RETURN NEW;
            END $$;
            CREATE CONSTRAINT TRIGGER document_test_reject_customization_audit AFTER INSERT ON foundation.audit_event
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.document_test_reject_customization_audit();
        """)
        try:
            self.req(route, 'PUT', candidate, 500, companyId=company)
            self.assertEqual(self.req(route, companyId=company), saved)
            self.assertEqual(len(audit()), 1)
        finally:
            self.fixture.sql('DROP TRIGGER document_test_reject_customization_audit ON foundation.audit_event; '
                             'DROP FUNCTION public.document_test_reject_customization_audit();')
        edited = self.req(route, 'PUT', candidate, companyId=company)
        self.assertEqual(edited['customization'], {'fields': {'externalReference': {'mode': 'OPTIONAL', 'defaultValue': 'Dopo'}}})
        create, modified = audit()
        self.assertEqual(create['after']['customization'], original)
        self.assertEqual(modified['before']['customization'], original)
        self.assertEqual(modified['after']['customization'], edited['customization'])
        self.assertEqual(modified['changedFields'], ['customization'])

    def test_retired_subject_is_ignored_in_saved_rules_and_rejected_in_new_input(self):
        company, setup = self.company['id'], 'document-company-settings'
        context = self.sales_structure_context()
        doc_type = context['documentTypeId']
        setting, = self.req(setup, companyId=company)['items']
        detail = f"{setup}/{setting['id']}"
        self.fixture.sql(f"""
            UPDATE document.company_document_settings
            SET customization='{{"fields":{{"subject":{{"mode":"REQUIRED","defaultValue":"Obsoleto"}},"externalReference":{{"mode":"REQUIRED"}}}}}}'
            WHERE id='{setting['id']}';
        """)
        rules = {'fields': {'externalReference': {'mode': 'REQUIRED'}}}
        self.assertEqual(self.req(detail, companyId=company)['customization'], rules)
        self.assertEqual(self.req(setup, companyId=company)['items'][0]['customization'], rules)
        self.assertEqual(self.req('structure/sales/profile', companyId=company, documentTypeId=doc_type)['customization'], rules)
        for path in ('structure/preview', 'structure/sales/preview'):
            for view in ('OPERATIONAL', 'PUBLIC'):
                body = {**context, 'view': view, 'externalReference': 'Rif. 1', 'parties': self.sales_parties(), 'lines': []}
                actual = self.req(path, 'POST', body, companyId=company)
                self.assertNotIn('subject', actual['header'])
                denied = self.req(path, 'POST', {**body, 'subject': 'Non accettato'}, 400, companyId=company)
                self.assertEqual(denied['code'], 'validation_error')
        denied = self.req(detail, 'PUT', {
            'expectedVersion': setting['version'], 'companyId': company, 'defaultSeriesId': None,
            'numberingTrigger': 'ON_ISSUE', 'allowManualNumbering': False, 'internalRegistrationEnabled': False, 'isActive': True,
            'customization': {'fields': {'subject': {'mode': 'OPTIONAL'}}},
        }, 400, companyId=company)
        self.assertEqual((denied['code'], denied['field']), ('document_invalid_field', 'customization.fields'))

    def test_document_languages_use_supported_codes_and_tolerate_legacy_defaults(self):
        company, section = self.company['id'], 'document-company-settings'
        body = {**self.sales_structure_context(), 'view': 'PUBLIC', 'parties': self.sales_parties(), 'lines': []}
        path = 'structure/sales/preview'
        for code in ('it', 'en', None):
            data = self.req(path, 'POST', {**body, 'languageCode': code}, companyId=company)
            self.assertEqual(data['header']['languageCode'], code)
        denied = self.req(path, 'POST', {**body, 'languageCode': 'fr'}, 400, companyId=company)
        self.assertEqual((denied['code'], denied['field']), ('document_invalid_field', 'languageCode'))
        setting, = self.req(section, companyId=company)['items']
        update = {key: setting[key] for key in ('companyId', 'defaultSeriesId', 'numberingTrigger', 'allowManualNumbering',
                                                'internalRegistrationEnabled', 'isActive')}
        update['expectedVersion'] = setting['version']
        profile = {'fields': {'languageCode': {'mode': 'OPTIONAL', 'defaultValue': 'fr'}}}
        denied = self.req(f"{section}/{setting['id']}", 'PUT', {**update, 'customization': profile}, 400, companyId=company)
        self.assertEqual((denied['code'], denied['field']), ('document_invalid_field', 'customization.fields.languageCode.defaultValue'))
        self.fixture.sql(f"""
            UPDATE document.company_document_settings
            SET customization='{{"fields":{{"languageCode":{{"mode":"OPTIONAL","defaultValue":"fr"}}}}}}'
            WHERE id='{setting['id']}';
        """)
        self.assertEqual(self.req(path, 'POST', {**body, 'languageCode': 'en'}, companyId=company)['header']['languageCode'], 'en')
        profile['fields']['languageCode']['defaultValue'] = 'it'
        saved = self.req(f"{section}/{setting['id']}", 'PUT', {**update, 'customization': profile}, companyId=company)
        self.assertEqual(saved['customization'], profile)

    def test_company_customization_purchase_profile_is_fresh_and_company_scoped(self):
        company, sister = self.company['id'], self.sister['id']
        doc_type = self.types()['PURCHASE_ORDER']
        setup, route = 'document-company-settings', 'structure/purchases/profile'
        write = {'companyId': company, 'documentTypeId': doc_type, 'defaultSeriesId': None, 'numberingTrigger': None,
                 'allowManualNumbering': False, 'internalRegistrationEnabled': False, 'isActive': True}
        rules = {'fields': {'externalDocumentNumber': {'mode': 'HIDDEN'}, 'currencyCode': {'mode': 'REQUIRED'}},
                 'requiredPartyRoles': ['SUPPLIER']}
        setting = self.req(setup, 'POST', {**write, 'customization': rules}, 201)
        actor, preview, _ = self.actor(['document-structure.preview'])
        self.assign_companies(preview, [self.company])
        self.assertEqual(self.req(route, companyId=company, documentTypeId=doc_type, client=actor), {'customization': rules})
        self.req(route, companyId=sister, documentTypeId=doc_type, client=actor, expected=403)
        self.req(setup, companyId=company, client=actor, expected=403)
        self.req('structure/sales/profile', companyId=company, documentTypeId=doc_type, client=actor, expected=400)
        other_tenant = 'doc-other-' + uuid4().hex[:12]
        status, other = self.root.request('/api/data/tenants', 'POST', {'code': other_tenant, 'name': other_tenant})
        self.assertEqual(status, 201, other)
        self.req(route, tenantId=other['id'], companyId=company, documentTypeId=doc_type, expected=403)
        self.req(f"{setup}/{setting['id']}", 'PUT', {**write, 'isActive': False, 'expectedVersion': setting['version']}, companyId=company)
        self.assertEqual(self.req(route, companyId=company, documentTypeId=doc_type, client=actor), {'customization': {}})
        self.assign_companies(preview, [])
        self.req(route, companyId=company, documentTypeId=doc_type, client=actor, expected=403)

    @contextmanager
    def browser_page(self):
        from playwright.sync_api import sync_playwright
        from browser_tax_proof import TaxBrowser

        def forward(route):
            request = route.request
            url = urlsplit(request.url)
            self.assertEqual(url.netloc, urlsplit(self.fixture.ORIGIN).netloc)
            port = self.state['apiPort' if url.path.startswith('/api/') else 'webPort']
            response = route.fetch(url=f'http://127.0.0.1:{port}' + url.path + ('?' + url.query if url.query else ''),
                                   headers={**request.all_headers(), 'host': url.netloc},
                                   max_retries=2 if request.method == 'GET' else 0)
            route.fulfill(response=response)

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM'), args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            context.route(self.fixture.ORIGIN + '/**', forward)
            self.page, self.case = context.new_page(), self
            try:
                TaxBrowser.login(self)
                yield
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()

    def test_browser_native_scrollbars_appear_only_during_scroll(self):
        from playwright.sync_api import expect

        with self.browser_page():
            page = self.page
            page.evaluate('''() => {
                const table = document.createElement('div');
                table.id = 'scrollbar-proof';
                table.tabIndex = 0;
                table.style.cssText = 'position:fixed;top:80px;left:300px;width:180px;overflow-x:auto;z-index:2';
                const row = table.appendChild(document.createElement('div'));
                row.style.cssText = 'width:940px;height:40px';
                const spacer = document.createElement('div');
                spacer.style.height = '180vh';
                document.body.append(table, spacer);
            }''')
            root = page.locator('html')
            table = page.locator('#scrollbar-proof')
            hidden = 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)'
            expect(root).to_have_css('scrollbar-color', hidden)
            expect(table).to_have_css('scrollbar-color', hidden)

            table.hover()
            page.mouse.wheel(250, 0)
            expect(table).not_to_have_css('scrollbar-color', hidden)
            self.assertGreater(table.evaluate('el => el.scrollLeft'), 0)
            expect(root).to_have_css('scrollbar-color', hidden)
            expect(table).to_have_css('scrollbar-color', hidden)

            table.blur()
            page.keyboard.press('PageDown')
            expect(root).not_to_have_css('scrollbar-color', hidden)
            self.assertGreater(page.evaluate('window.scrollY'), 0)
            expect(root).to_have_css('scrollbar-color', hidden)

    def test_browser_sidebar_collapses_to_icons_on_desktop_only(self):
        from playwright.sync_api import expect

        with self.browser_page():
            page = self.page
            trigger = page.locator('[data-sidebar="trigger"]')
            sidebar = page.locator('[data-slot="sidebar"][data-state]')
            nav = page.get_by_role('navigation', name=self.messages['app']['menu'])
            sales = nav.get_by_role('button', name='Vendite', exact=True)
            rail = sidebar.locator('[data-slot="sidebar-container"]')
            expect(sales).to_be_in_viewport(ratio=1)

            trigger.click()
            expect(sidebar).to_have_attribute('data-state', 'collapsed')
            expect(sales).to_be_in_viewport(ratio=1)
            expect(rail).to_have_css('width', '48px')
            expect(sales.locator('svg')).to_be_visible()
            expect(sales.locator('span')).to_be_hidden()
            expect(sidebar.get_by_role('img', name='Enginia360')).to_be_in_viewport(ratio=1)
            sales.hover()
            expect(page.get_by_role('tooltip', name='Vendite')).to_be_visible()
            sales.focus()
            sales.press('Enter')
            expect(sales).to_have_attribute('aria-current', 'page')
            expect(page.locator('#main').get_by_role('button', name='Nuovo documento', exact=True)).to_be_visible()

            page.keyboard.press('Control+b')
            expect(sidebar).to_have_attribute('data-state', 'expanded')
            expect(sales.locator('span')).to_be_visible()
            expect(rail).to_have_css('width', '256px')
            expect(page.locator('html')).to_have_css('scrollbar-width', 'thin')
            page.set_viewport_size({'width': 1440, 'height': 320})
            menu_scroll = sidebar.locator('[data-sidebar="content"]')
            menu_viewport = menu_scroll.locator('[data-slot="scroll-area-viewport"]')
            thumb = menu_scroll.locator('[data-slot="scroll-area-thumb"]')
            self.assertTrue(menu_viewport.evaluate('el => el.scrollHeight > el.clientHeight'))
            expect(thumb).to_be_hidden()
            menu_viewport.hover()
            page.mouse.wheel(0, 100)
            expect(thumb).to_be_visible()
            self.assertGreater(menu_viewport.evaluate('el => el.scrollTop'), 0)
            expect(thumb).to_be_hidden()

            page.set_viewport_size({'width': 390, 'height': 844})
            expect(nav).to_have_count(0)
            trigger.click()
            drawer = page.get_by_role('dialog', name=self.messages['app']['menu'])
            expect(drawer.get_by_role('button', name='Vendite', exact=True).locator('span')).to_be_visible()
            drawer.get_by_role('button', name='Vendite', exact=True).click()
            expect(drawer).to_have_count(0)
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))

    def test_browser_company_customization_pages_and_operational_profile(self):
        from playwright.sync_api import expect

        company = self.company['id']
        doc_type = self.types()['SALES_ORDER']
        status, sales = self.root.request(self.scope('/api/data/sales-organizations/save'), 'POST', {
            'values': {'name': 'Vendite personalizzazione', 'company_id': company},
        })
        self.assertEqual(status, 201, sales)
        partner, address, alternate, standalone, single, single_address = (str(uuid4()) for _ in range(6))
        self.fixture.sql(f"""BEGIN;
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name)
                VALUES ('{partner}','{self.tenant_id}','ORGANIZATION','ACTIVE','VETT-WIZ','Vettore wizard'),
                       ('{standalone}','{self.tenant_id}','ORGANIZATION','ACTIVE','VETT-BASE','Vettore senza indirizzi'),
                       ('{single}','{self.tenant_id}','ORGANIZATION','ACTIVE','VETT-UNO','Vettore con sede unica');
            INSERT INTO masterdata.business_partner_tax_identifier(tenant_id,business_partner_id,country_code,identifier_type,value,normalized_value)
                VALUES ('{self.tenant_id}','{partner}','IT','VAT','12345678903','12345678903');
            INSERT INTO masterdata.business_partner_address(id,tenant_id,business_partner_id,label,street,postal_code,city,country_code)
                VALUES ('{address}','{self.tenant_id}','{partner}','Deposito','Via Prova','80100','Napoli','IT'),
                       ('{alternate}','{self.tenant_id}','{partner}','Magazzino','Via Nuova','20100','Milano','IT'),
                       ('{single_address}','{self.tenant_id}','{single}','Sede unica','Via Unica','10100','Torino','IT');
            INSERT INTO masterdata.business_partner_contact_channel(tenant_id,business_partner_id,channel_type,value,is_primary)
                VALUES ('{self.tenant_id}','{partner}','EMAIL','vettore@example.invalid',true),
                       ('{self.tenant_id}','{partner}','PHONE','+390810000123',true);
            INSERT INTO foundation.city(country_id,name,postal_code,province)
                SELECT id,'Prova menu città lunga ' || n, '2910' || n, 'PC'
                FROM foundation.country CROSS JOIN generate_series(1,5) n WHERE iso_code='IT';
            COMMIT;""")
        with self.browser_page():
            labels, s, app = (self.messages[key] for key in ('documents', 'documentStructure', 'app'))
            page = self.page
            nav, main = page.locator('nav'), page.locator('#main')
            nav.get_by_role('button', name='Impostazioni', exact=True).click()
            main.get_by_role('button', name='Documenti', exact=True).click()
            main.get_by_role('button', name='Configurazioni aziendali', exact=True).click()
            main.locator('#document-company').get_by_role('combobox').fill(self.company['name'])
            page.get_by_role('option', name=self.company['name'], exact=True).click()
            main.get_by_role('button', name=app['new'], exact=True).click()
            editor = page.locator('[data-document-company-settings-editor]')
            expect(editor).to_be_visible(timeout=5000)
            expect(page.get_by_role('dialog')).to_have_count(0)
            expect(main.get_by_role('table')).to_have_count(0)
            general = editor.get_by_role('tab', name=labels['general'], exact=True)
            custom = editor.get_by_role('tab', name=labels['customization'], exact=True)
            expect(general).to_have_attribute('aria-selected', 'true')
            editor.locator('#document-documentTypeId').get_by_role('combobox').fill('SALES_ORDER')
            page.get_by_role('option', name='SALES_ORDER · ' + labels['SALES_ORDER'], exact=True).click()
            general.focus()
            general.press('ArrowRight')
            expect(custom).to_have_attribute('aria-selected', 'true')
            fixed = editor.get_by_role('group', name=labels['fixedFields'], exact=True)
            for name in ('companyId', 'documentDate', 'salesOrganizationId'):
                expect(fixed.get_by_text(labels[name], exact=True)).to_be_visible()
            expect(fixed.locator('input,button,select')).to_have_count(0)
            language_default = editor.locator('#document-customization-default-languageCode')
            expect(language_default).to_have_text(labels['followSystemLanguage'])
            language_default.click()
            page.get_by_role('option', name='English', exact=True).click()
            expect(language_default).to_have_text('English')
            editor.locator('#document-customization-mode-languageCode').click()
            page.get_by_role('option', name=labels['REQUIRED'], exact=True).click()
            expect(editor.locator('#document-customization-mode-subject')).to_have_count(0)
            notes = editor.locator('#document-customization-default-publicNotes')
            editor.locator('#document-customization-mode-publicNotes').click()
            page.get_by_role('option', name=labels['REQUIRED'], exact=True).click()
            notes.fill('Controllo programmato')
            editor.locator('#document-customization-mode-externalReference').click()
            page.get_by_role('option', name=labels['HIDDEN'], exact=True).click()
            editor.locator('#document-required-party-CARRIER').check()
            for role in ('ISSUER', 'SOLD_TO', 'SHIP_TO', 'BILL_TO', 'PAYER'):
                fixed = editor.locator(f'#document-required-party-{role}')
                expect(fixed).to_be_checked()
                expect(fixed).to_be_disabled()
            page.reload()
            expect(custom).to_have_attribute('aria-selected', 'true')
            expect(notes).to_have_value('Controllo programmato')
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.set_viewport_size({'width': 1440, 'height': 1000})
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-company-customization-it.png'))
            editor.get_by_role('button', name=app['save'], exact=True).click()
            expect(editor).to_have_count(0)
            row = main.get_by_role('row').filter(has_text='SALES_ORDER')
            row.get_by_role('button', name=re.compile('^' + re.escape(app['edit']) + ' ')).click()
            expect(general).to_have_attribute('aria-selected', 'true')
            expect(editor.locator('#document-documentTypeId').get_by_role('combobox')).to_be_disabled()
            custom.click()
            expect(notes).to_have_value('Controllo programmato')
            expect(editor.locator('#document-required-party-ISSUER')).to_be_checked()
            notes.fill('Intervento programmato')
            editor.get_by_role('button', name=app['save'], exact=True).click()
            expect(editor).to_have_count(0)
            row.get_by_role('button', name=re.compile('^' + re.escape(app['details']) + ' ')).click()
            custom.click()
            expect(notes).to_be_disabled()
            expect(notes).to_have_value('Intervento programmato')
            expect(editor.get_by_role('button', name=app['save'], exact=True)).to_have_count(0)
            nav.get_by_role('button', name='Vendite', exact=True).click()
            main.get_by_role('button', name='Nuovo documento', exact=True).click()
            main.get_by_role('button', name=labels['SALES_ORDER'], exact=True).click()
            work = page.locator('[data-document-structure]')
            wizard = page.get_by_role('dialog', name=s['wizardTitle'], exact=True)
            expect(wizard).to_be_visible()
            expect(wizard.get_by_role('listitem')).to_have_count(2)
            heading = wizard.get_by_role('heading', name=s['wizardHeader'], exact=True)
            company_box = wizard.locator('#structure-companies').get_by_role('combobox')
            expect(heading).to_be_focused()
            expect(wizard.get_by_text(labels['documentTypeId'], exact=True)).to_have_count(0)
            expect(wizard.get_by_text('Altre informazioni', exact=True)).to_have_count(0)
            expect(wizard.locator('[data-document-header-separator]')).to_be_visible()
            expect(company_box).to_have_attribute('aria-expanded', 'false')
            date = wizard.locator('#structure-date')
            site = wizard.locator('#structure-sites').get_by_role('combobox')
            sales_org = wizard.locator('#structure-sales-organizations').get_by_role('combobox')
            notes = wizard.locator('#structure-header-publicNotes')
            for field in (date, site, sales_org, notes):
                expect(field).to_be_visible()
                expect(field).to_be_disabled()
            expect(wizard.locator('details')).to_have_count(0)
            expect(date).to_have_attribute('required', '')
            expect(company_box).to_have_attribute('aria-required', 'true')
            expect(sales_org).to_have_attribute('aria-required', 'true')
            for label in ('#structure-companies label', '#structure-sales-organizations label', 'label[for="structure-date"]'):
                expect(wizard.locator(f'{label} > span[aria-hidden="true"]')).to_have_text('*')
            expect(wizard.locator('label[for="structure-header-internalNotes"]')).not_to_contain_text('*')
            expect(wizard.get_by_text('Campi obbligatori da compilare:', exact=False)).to_have_count(0)
            self.assertTrue(wizard.evaluate('''modal => {
                const header = modal.querySelector('[data-slot=dialog-header]');
                const footer = modal.querySelector('[data-slot=dialog-footer]');
                const steps = modal.querySelectorAll('ol li');
                const connector = steps[0].lastElementChild.getBoundingClientRect();
                return connector.width >= 24 && connector.width <= 72 && connector.height <= 1 &&
                    getComputedStyle(header).borderBottomWidth === '1px' &&
                    getComputedStyle(footer).borderTopWidth === '1px' &&
                    getComputedStyle(steps[0].firstElementChild).borderTopStyle === 'dashed';
            }'''))
            company_rect, org_rect, site_rect, date_rect = [field.bounding_box() for field in (company_box, sales_org, site, date)]
            self.assertLess(company_rect['x'], org_rect['x'])
            self.assertLessEqual(abs(company_rect['y'] - org_rect['y']), 3)
            self.assertGreater(site_rect['y'], company_rect['y'])
            self.assertLess(site_rect['x'], date_rect['x'])
            self.assertLessEqual(abs(site_rect['y'] - date_rect['y']), 3)
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-unselected-it.png'))
            heading.press('Tab')
            expect(company_box).to_be_focused()
            expect(work.locator('#document-header-pane section[aria-label]')).to_have_count(1)
            current = wizard.locator('[aria-current="step"]')
            expect(current).to_contain_text(s['wizardHeader'])
            next_step = wizard.get_by_role('button', name=s['wizardNext'], exact=True)
            apply = wizard.get_by_role('button', name=s['apply'], exact=True)
            previous = wizard.get_by_role('button', name=s['wizardBack'], exact=True)
            expect(next_step).to_be_disabled()
            requests = []
            page.on('request', lambda request: requests.append(request.url)
                    if request.method == 'POST' and urlsplit(request.url).path.endswith('/structure/sales/preview') else None)
            wizard.locator('#structure-companies').get_by_role('combobox').fill(self.company['name'])
            page.get_by_role('option', name=self.company['name'], exact=True).click()
            work_notes = wizard.locator('#structure-header-publicNotes')
            expect(work_notes).to_have_value('Intervento programmato')
            expect(work_notes).to_have_attribute('required', '')
            expect(wizard.locator('#structure-header-languageCode')).to_have_attribute('aria-required', 'true')
            for field in ('publicNotes', 'languageCode'):
                expect(wizard.locator(f'label[for="structure-header-{field}"] > span[aria-hidden="true"]')).to_have_text('*')
            for field in (date, site, sales_org, work_notes):
                expect(field).to_be_enabled()
            expect(wizard.locator('#structure-subject')).to_have_count(0)
            expect(wizard.locator('#structure-header-externalReference')).to_have_count(0)
            expect(next_step).to_be_disabled()
            wizard.locator('#structure-sales-organizations').get_by_role('combobox').fill('Vendite personalizzazione')
            page.get_by_role('option', name='Vendite personalizzazione', exact=True).click()
            preview = work.get_by_role('button', name=s['customerView'], exact=True)
            expect(preview).to_have_count(0)
            work_notes.fill('')
            page.reload()
            expect(work_notes).to_have_value('')
            expect(next_step).to_be_disabled()
            work_notes.fill('Nota corretta')
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-header-it.png'))
            page.set_viewport_size({'width': 390, 'height': 690})
            expect(next_step).to_be_in_viewport()
            self.assertTrue(wizard.evaluate('''modal => {
                const body = modal.querySelector('[data-slot=scroll-area-viewport]');
                const box = modal.getBoundingClientRect();
                return body.scrollHeight > body.clientHeight && box.left >= 0 && box.right <= innerWidth &&
                    box.top >= 0 && box.bottom <= innerHeight;
            }'''))
            work_notes.scroll_into_view_if_needed()
            expect(work_notes).to_be_in_viewport()
            expect(next_step).to_be_in_viewport()
            next_step.press('Enter')
            expect(current).to_contain_text(s['partnerRoles'])
            expect(current).to_be_focused()
            expect(work_notes).to_have_count(0)
            expect(apply).to_be_disabled()
            expect(wizard.get_by_role('heading', name=s['partnerRoles'], exact=True)).to_have_count(1)
            expect(wizard.get_by_role('heading', name=s['parties'], exact=True)).to_have_count(0)
            primary = wizard.get_by_role('table', name=s['partnerRoles'], exact=True)
            party_table = wizard.get_by_role('table', name=s['otherPartnerRoles'], exact=True)
            accordion = wizard.locator('[data-partner-roles-accordion]')
            toggle = accordion.locator('summary')
            expect(accordion).to_have_js_property('open', False)
            expect(primary.get_by_role('combobox', name=s['salesCustomer'], exact=True)).to_have_attribute('aria-required', 'true')
            expect(party_table).to_have_count(0)
            self.assertAlmostEqual(accordion.bounding_box()['width'], primary.bounding_box()['width'], delta=2)
            expect(wizard.locator('label').filter(has_text='*')).to_have_count(0)
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-accordion-closed-it.png'))
            toggle.press('Enter')
            expect(accordion).to_have_js_property('open', True)
            expect(primary.locator('tbody tr')).to_have_count(2)
            expect(party_table.locator('tbody tr')).to_have_count(4)
            expect(wizard.locator('#wizard-party-SUPPLIER')).to_have_count(0)
            expect(party_table.get_by_role('columnheader', name=s['partyOverview'], exact=True)).to_have_count(1)
            issuer_field = party_table.locator('#wizard-party-ISSUER').get_by_role('combobox', name=s['ISSUER'], exact=True)
            carrier_field = party_table.locator('#wizard-party-CARRIER').get_by_role('combobox', name=s['CARRIER'], exact=True)
            expect(issuer_field).to_have_attribute('aria-required', 'true')
            expect(carrier_field).to_have_attribute('aria-required', 'true')
            expect(party_table.locator('label').filter(has_text='*')).to_have_count(0)
            expect(party_table.get_by_role('rowheader', name=s['ISSUER'], exact=True)).to_have_text(s['ISSUER'])
            expect(wizard.get_by_role('button', name=re.compile('^' + re.escape(s['partyRoleHelp'].split('{')[0])))).to_have_count(6)
            issuer_help = party_table.get_by_role('button', name=s['partyRoleHelp'].format(role=s['ISSUER']), exact=True)
            issuer_help.focus()
            expect(page.get_by_role('tooltip')).to_have_text(s['partyRoleExamples']['ISSUER'])
            page.keyboard.press('Escape')
            expect(page.get_by_role('tooltip')).to_have_count(0)
            expect(wizard).to_be_visible()
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            self.assertTrue(party_table.evaluate('''table => {
                const row = table.tBodies[0].rows[0];
                return row.cells.length === 3 && row.getBoundingClientRect().height >= 40 &&
                    getComputedStyle(table.parentElement).borderTopWidth === '1px' &&
                    getComputedStyle(row).borderBottomWidth === '1px' &&
                    row.cells[0].getBoundingClientRect().right <= row.cells[1].getBoundingClientRect().left;
            }'''))
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-parties-mobile-it.png'))
            company_option = s['COMPANY'] + ' · ' + self.company['name']
            expect(party_table.locator('tbody tr').first.locator('#wizard-party-ISSUER')).to_be_visible()
            expect(issuer_field).to_have_value(company_option)
            primary.locator('#wizard-party-SHIP_TO').get_by_role('combobox').click()
            page.get_by_role('option', name=company_option, exact=True).click()
            for role in ('SOLD_TO', 'BILL_TO', 'PAYER'):
                expect(wizard.locator(f'#wizard-party-{role}').get_by_role('combobox')).to_have_value(company_option)
            carrier_row = party_table.locator('tr').filter(has=page.locator('#wizard-party-CARRIER'))
            details = carrier_row.locator('[data-party-details]')
            expect(carrier_row.get_by_role('combobox')).to_have_count(1)
            address_dialog = page.get_by_role('dialog', name=s['partyAddresses'], exact=True)
            reopen = carrier_row.get_by_role('button', name=s['partyAddressesForRole'].format(role=s['CARRIER']), exact=True)
            deposit = address_dialog.get_by_role('button', name='Deposito · Via Prova · Napoli', exact=True)
            warehouse = address_dialog.get_by_role('button', name='Magazzino · Via Nuova · Milano', exact=True)
            selected = 'VETT-WIZ · Vettore wizard'
            carrier_field.fill('VETT')
            expect(page.get_by_role('option', name=selected, exact=True)).to_be_visible()
            expect(page.get_by_role('option', name=re.compile('Deposito|Magazzino|Via Unica'))).to_have_count(0)
            page.get_by_role('option', name='VETT-BASE · Vettore senza indirizzi', exact=True).click()
            expect(details).to_contain_text('Codice: VETT-BASE')
            expect(address_dialog).to_have_count(0)
            reopen.click()
            expect(address_dialog.get_by_role('status')).to_have_text(s['noPartyAddresses'])
            page.keyboard.press('Escape')
            expect(reopen).to_be_focused()
            carrier_field.fill('VETT-UNO')
            with page.expect_response(lambda r: '/party-summary?' in r.url and f'sourceAddressId={single_address}' in r.url) as single_summary:
                page.get_by_role('option', name='VETT-UNO · Vettore con sede unica', exact=True).click()
            self.assertEqual(single_summary.value.status, 200)
            expect(details).to_contain_text('Via Unica, 10100 Torino, IT')
            expect(address_dialog).to_have_count(0)
            carrier_field.fill('it 123.456-78903')
            expect(page.get_by_role('option', name=selected, exact=True)).to_be_visible()
            carrier_field.press('Enter')
            expect(address_dialog).to_be_visible()
            expect(deposit).to_be_focused()
            expect(warehouse).to_be_visible()
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-party-addresses-mobile-it.png'))
            deposit.press('Enter')
            expect(address_dialog).to_have_count(0)
            expect(reopen).to_be_focused()
            expect(carrier_field).to_have_value(selected)
            expect(details).to_contain_text('Via Prova, 80100 Napoli, IT')
            expect(details).to_contain_text('vettore@example.invalid')
            expect(details).to_contain_text('+390810000123')
            carrier_field.fill('VETT-BASE')
            page.get_by_role('option', name='VETT-BASE · Vettore senza indirizzi', exact=True).click()
            expect(details).to_contain_text('Codice: VETT-BASE')
            expect(details).not_to_contain_text('vettore@example.invalid')
            advanced_label = 'Ricerca avanzata Business Partner'
            advanced_trigger = carrier_row.get_by_role('button', name=advanced_label, exact=True)
            advanced = page.get_by_role('dialog', name=advanced_label, exact=True)
            advanced_trigger.click()
            expect(advanced).to_be_visible()
            page.keyboard.press('Escape')
            expect(advanced).to_have_count(0)
            expect(wizard).to_be_visible()
            expect(advanced_trigger).to_be_focused()
            expect(carrier_field).to_have_value('VETT-BASE · Vettore senza indirizzi')
            advanced_trigger.press('Enter')
            expect(advanced).to_be_visible()
            advanced.locator('[data-partner-search-field="taxId"]').fill('it 123.456-78903')
            city = advanced.locator('[data-partner-geography="city"] input')
            city.fill('Prova menu città')
            cities = page.get_by_role('listbox', name=app['addressSuggestions']).get_by_role('option')
            expect(cities).to_have_count(5)
            cities.last.click()
            expect(city).to_have_value('Prova menu città lunga 5')
            expect(city).to_be_focused()
            expect(page.locator('[data-document-wizard]')).to_be_visible()
            city.fill('Milano')
            with page.expect_response(lambda response: '/structure/sales/options?' in response.url and 'bpCity=Milano' in response.url) as advanced_result:
                advanced.get_by_role('button', name=app['search'], exact=True).click()
            self.assertEqual(advanced_result.value.status, 200)
            self.assertEqual(advanced_result.value.json()['total'], 1)
            result = advanced.get_by_role('button', name=re.compile(re.escape(selected)))
            expect(result).to_be_visible()
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-advanced-mobile-it.png'))
            result.click()
            expect(advanced).to_have_count(0)
            expect(address_dialog).to_be_visible()
            warehouse.click()
            expect(details).to_contain_text('Via Nuova, 20100 Milano, IT')
            expect(details).not_to_contain_text('Via Prova')
            reopen.click()
            expect(warehouse).to_have_attribute('aria-current', 'true')
            page.keyboard.press('Escape')
            expect(wizard).to_be_visible()
            expect(details).to_contain_text('Via Nuova, 20100 Milano, IT')
            reopen.click()
            deposit.click()
            page.reload()
            expect(current).to_contain_text(s['partnerRoles'])
            expect(accordion).to_have_js_property('open', False)
            toggle.click()
            expect(issuer_field).to_have_value(company_option)
            expect(carrier_field).to_have_value(selected)
            expect(details).to_contain_text('Via Prova, 80100 Napoli, IT')
            expect(details).to_contain_text('vettore@example.invalid')
            self.assertTrue(carrier_row.evaluate('''row => {
                const cells = [...row.cells].map(cell => cell.getBoundingClientRect());
                return cells[2].top >= cells[1].bottom && cells[2].width >= cells[0].width + cells[1].width - 1;
            }'''))
            expect(apply).to_be_in_viewport()
            details.scroll_into_view_if_needed()
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-party-overview-mobile-it.png'))
            expect(work.get_by_text(s['requiredParty'], exact=True)).to_have_count(0)
            page.set_viewport_size({'width': 1440, 'height': 1000})
            expect(party_table.get_by_role('columnheader', name=s['partyOverview'], exact=True)).to_be_in_viewport()
            self.assertTrue(carrier_row.evaluate('''row => {
                const cells = [...row.cells].map(cell => cell.getBoundingClientRect());
                return Math.abs(cells[2].top - cells[1].top) < 2 && cells[2].left >= cells[1].right - 1 &&
                    getComputedStyle(row.cells[2]).borderLeftWidth === '1px' && cells[2].width >= 200;
            }'''))
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-wizard-parties-desktop-it.png'))
            previous.click()
            expect(work_notes).to_have_value('Nota corretta')
            next_step.click()
            expect(accordion).to_have_js_property('open', False)
            expect(apply).to_be_enabled()
            apply.click()
            expect(wizard).to_have_count(0)
            header_panel = work.locator('section[aria-label="' + s['header'] + '"]')
            expect(header_panel.locator('#structure-header-publicNotes')).to_have_value('Nota corretta')
            header_panel.locator('#structure-header-publicNotes').fill('Modifica diretta')
            partner_tab = work.get_by_role('tab', name=s['partnerTab'], exact=True)
            partner_tab.click()
            partner_panel = work.get_by_role('tabpanel', name=s['partnerTab'], exact=True)
            partner_table = partner_panel.get_by_role('table')
            expect(partner_table).to_have_count(1)
            expect(partner_table).to_have_accessible_name(s['partnerTab'])
            expect(partner_table.get_by_role('columnheader')).to_have_text([s['role'], s['partySelection'], s['partyOverview']])
            expect(partner_table.get_by_role('rowheader')).to_have_text([s['salesCustomer'], *(s[role] for role in ('SHIP_TO', 'ISSUER', 'BILL_TO', 'PAYER', 'CARRIER'))])
            expect(partner_panel.get_by_role('heading')).to_have_count(0)
            expect(partner_panel.locator('[data-partner-roles-accordion]')).to_have_count(0)
            edit_dialog = page.get_by_role('dialog', name=s['editParties'], exact=True)
            expect(edit_dialog).to_have_count(0)
            expect(partner_panel.get_by_role('button', name=s['apply'], exact=True)).to_have_count(0)
            edit_issuer = partner_panel.locator('#workspace-party-ISSUER').get_by_role('combobox', name=s['ISSUER'], exact=True)
            edit_carrier_row = partner_panel.locator('tr').filter(has=page.locator('#workspace-party-CARRIER'))
            edit_details = edit_carrier_row.locator('[data-party-details]')
            expect(edit_issuer).to_have_value(company_option)
            expect(edit_issuer).to_have_attribute('aria-required', 'true')
            expect(edit_details).to_contain_text('Via Prova')
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-tab-desktop-it.png'))
            edit_carrier_row.get_by_role('button', name=s['partyAddressesForRole'].format(role=s['CARRIER']), exact=True).click()
            expect(deposit).to_have_attribute('aria-current', 'true')
            warehouse.click()
            expect(edit_details).to_contain_text('Via Nuova, 20100 Milano, IT')
            expect(edit_carrier_row.get_by_role('button', name=s['partyAddressesForRole'].format(role=s['CARRIER']), exact=True)).to_be_focused()
            page.set_viewport_size({'width': 390, 'height': 844})
            page.reload()
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            expect(partner_table).to_have_count(1)
            expect(edit_details).to_contain_text('Via Nuova, 20100 Milano, IT')
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            expect(preview).to_be_in_viewport()
            partner_tab.scroll_into_view_if_needed()
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-tab-mobile-it.png'))
            expect(header_panel.locator('#structure-header-publicNotes')).to_have_value('Modifica diretta')
            page.set_viewport_size({'width': 1440, 'height': 1000})
            expect(preview).to_be_enabled()
            self.assertEqual(requests, [])
            with page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path.endswith('/structure/sales/preview')) as received:
                preview.click()
            self.assertEqual(received.value.status, 200, received.value.text())
            self.assertEqual(received.value.request.post_data_json['documentTypeId'], doc_type)
            self.assertEqual(received.value.request.post_data_json['languageCode'], 'en')
            self.assertEqual(received.value.request.post_data_json['publicNotes'], 'Modifica diretta')
            self.assertCountEqual(received.value.request.post_data_json['parties'], [
                {'role': 'CARRIER', 'sourceType': 'BUSINESS_PARTNER', 'businessPartnerId': partner, 'sourceAddressId': alternate},
                *self.sales_parties(),
            ])
            self.assertNotIn('externalReference', received.value.request.post_data_json)

            widget = work.locator('[data-document-partner-widget]')
            widget_action = widget.get_by_role('link', name=s['openPartnerTab'].format(role=s['salesCustomer']), exact=True)
            expect(widget).to_have_count(0)
            work.get_by_role('button', name=s['operationalView'], exact=True).click()
            expect(preview).to_be_enabled()
            expect(work.get_by_role('tab', name=s['linesTab'], exact=True)).to_have_attribute('aria-selected', 'true')
            widget_action.press('Enter')
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            sold_to = partner_panel.locator('#workspace-party-SOLD_TO').get_by_role('combobox')
            sold_to.fill('it 123.456-78903')
            page.get_by_role('option', name=selected, exact=True).click()
            warehouse.click()
            full = widget.locator('[data-partner-widget-full]')
            compact = widget.locator('[data-partner-widget-compact]')
            expect(widget_action).to_have_attribute('data-slot', 'item')
            expect(widget_action).to_have_attribute('href', '#document-partner-tabs')
            self.assertIsNone(widget_action.get_attribute('target'))
            expect(widget_action.locator('[data-slot="item-actions"] svg')).to_be_visible()
            pane = work.locator('[data-structure-widgets]')
            viewport = pane.locator('[data-slot="scroll-area-viewport"]')
            divider = work.get_by_role('separator', name=s['resizeWidgets'])

            def drag_divider(delta):
                rect = divider.bounding_box()
                x, y = rect['x'] + rect['width'] / 2, rect['y'] + rect['height'] / 2
                page.mouse.move(x, y)
                page.mouse.down()
                page.mouse.move(x, y + delta, steps=8)
                page.mouse.up()

            expect(full).to_contain_text('vettore@example.invalid')  # Attendi i dettagli anche se il widget è compatto.
            with self.subTest(layout='default minimo'):
                self.assertAlmostEqual(work.locator('#document-widgets-pane').bounding_box()['height'], 64, delta=2)
                expect(compact).to_be_visible()
                expect(full).to_be_hidden()
                self.assertTrue(viewport.evaluate('el => el.scrollHeight <= el.clientHeight + 1'))
            with self.subTest(layout='cornice e spazio del widget'):
                expect(pane).to_have_css('border-top-width', '0px')
                expect(pane).to_have_css('border-radius', '0px')
                self.assertGreaterEqual(widget_action.bounding_box()['width'], 352)

            drag_divider(-180)
            expect(compact).to_be_visible()
            expect(compact).to_contain_text('VETT-WIZ')
            expect(full).to_be_hidden()
            reduced = widget_action.bounding_box()
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-widget-min-it.png'))
            drag_divider(30)
            expect(full).to_be_visible()
            expect(compact).to_be_hidden()
            for value in ('Vettore wizard', 'VETT-WIZ', '12345678903', 'Via Nuova, 20100 Milano, IT', 'vettore@example.invalid', '+390810000123'):
                expect(full).to_contain_text(value)
            self.assertLessEqual(pane.bounding_box()['height'], 96)
            self.assertGreater(widget_action.bounding_box()['width'], reduced['width'])
            self.assertGreater(widget_action.bounding_box()['height'], reduced['height'])
            expect(full.get_by_text('Vettore wizard', exact=True)).to_be_in_viewport()
            viewport.hover()
            page.mouse.wheel(0, 180)
            expect(pane.locator('[data-slot="scroll-area-thumb"]')).to_be_visible()
            page.wait_for_function("document.querySelector('[data-structure-widgets] [data-slot=scroll-area-viewport]').scrollTop > 0")
            phone = full.get_by_text('+390810000123', exact=False)
            expect(phone).to_be_in_viewport()
            visible_bottom = phone.bounding_box()['y'] + phone.bounding_box()['height']
            pane_bottom = viewport.bounding_box()['y'] + viewport.bounding_box()['height']
            self.assertLessEqual(visible_bottom, pane_bottom + 1)
            drag_divider(65)
            self.assertTrue(viewport.evaluate('el => el.scrollHeight <= el.clientHeight + 1'))
            details_status = partner_panel.locator('[data-party-details]').get_by_role('status')
            expect(details_status).to_have_count(0)
            lines_tab = work.get_by_role('tab', name=s['linesTab'], exact=True)
            lines_tab.click()
            edit_requests = requests.copy()
            origin = page.url
            widget_action.click()
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            expect(partner_tab).to_be_focused()
            expect(details_status).to_have_count(0)
            self.assertEqual(page.url, origin)
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-widget-desktop-it.png'))

            drag_divider(-65)
            page.set_viewport_size({'width': 1440, 'height': 650})
            expect(divider).to_be_visible()
            expect(compact).to_be_visible()
            expect(full).to_be_hidden()
            page.set_viewport_size({'width': 390, 'height': 844})
            expect(compact).to_be_visible()
            expect(compact).to_contain_text('VETT-WIZ')
            expect(full).to_be_hidden()
            expect(details_status).to_have_count(0)
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-partner-widget-compact-it.png'))
            lines_tab.click()
            widget_action.press('Enter')
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            expect(partner_tab).to_be_focused()
            expect(details_status).to_have_count(0)
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            self.assertEqual(requests, edit_requests)

    def test_browser_document_language_follows_interface_for_new_drafts(self):
        from playwright.sync_api import expect

        self.sales_structure_context()
        with self.browser_page():
            page = self.page
            nav, main = page.locator('nav'), page.locator('#main')
            work = main.locator('[data-document-structure]')
            wizard = page.locator('[data-document-wizard]')
            language = wizard.locator('#structure-header-languageCode')

            def open_new(sales, menu, doc_type):
                if page.locator('[data-slot="sidebar"][data-state="collapsed"]').count():
                    page.locator('[data-sidebar="trigger"]').click()
                nav.get_by_role('button', name=sales, exact=True).click()
                main.get_by_role('button', name=menu, exact=True).click()
                main.get_by_role('button', name=doc_type, exact=True).click()
                expect(wizard.locator('#structure-document-type')).to_have_count(0)
                wizard.locator('#structure-companies').get_by_role('combobox').fill(self.company['name'])
                page.get_by_role('option', name=self.company['name'], exact=True).click()


            def switch(ui_label, option):
                page.get_by_role('combobox', name=ui_label, exact=True).click()
                page.get_by_role('option', name=option, exact=True).click()

            def check_reference_help(surface, fields, *, hover=False):
                for field, help_name, example, meaning in fields:
                    textbox = surface.get_by_role('textbox', name=field, exact=True)
                    help_button = surface.get_by_role('button', name=help_name, exact=True)
                    expect(textbox).to_have_value('')
                    if hover:
                        help_button.hover()
                    else:
                        help_button.focus()
                    tooltip = page.get_by_role('tooltip')
                    expect(tooltip).to_contain_text(meaning)
                    expect(tooltip).to_contain_text(example)
                    page.keyboard.press('Escape')
                    expect(tooltip).to_have_count(0)
                    expect(surface).to_be_visible()
                    expect(textbox).to_have_value('')

            open_new('Vendite', 'Nuovo documento', 'Ordine di vendita')
            expect(language).to_have_text('Italiano')
            check_reference_help(wizard, (
                ('Riferimento esterno', 'Informazioni su: Riferimento esterno', 'RFQ-42', 'richiesta del cliente'),
                ('Numero documento esterno', 'Informazioni su: Numero documento esterno', 'FT-128/2026', 'fattura del fornitore'),
            ), hover=True)
            wizard.locator('#structure-sales-organizations').get_by_role('combobox').fill('Vendite struttura')
            page.get_by_role('option', name='Vendite struttura', exact=True).click()
            wizard.get_by_role('button', name='Avanti', exact=True).click()
            wizard.locator('#wizard-party-SOLD_TO').get_by_role('combobox').click()
            page.get_by_role('option', name=f"{self.messages['documentStructure']['COMPANY']} · {self.company['name']}", exact=True).click()
            wizard.get_by_role('button', name=self.messages['documentStructure']['apply'], exact=True).click()
            switch('Lingua', 'English')
            expect(work.get_by_text('More information', exact=True)).to_have_count(0)
            expect(work.locator('[data-document-header-separator]')).to_be_visible()
            expect(work.get_by_role('tab', name='Lines', exact=True)).to_have_attribute('aria-selected', 'true')
            expect(work.get_by_role('tab', name='Partner', exact=True)).to_have_attribute('aria-selected', 'false')
            expect(main.get_by_role('heading', name='Sales order', exact=True)).to_be_visible()
            expect(page.locator('[data-document-breadcrumb]').get_by_role('link', name='Document types', exact=True)).to_be_visible()
            expect(work.locator('#structure-header-languageCode')).to_have_text('Italiano')
            check_reference_help(work, (
                ('External reference', 'About: External reference', 'RFQ-42', 'customer’s request'),
                ('External document number', 'About: External document number', 'FT-128/2026', 'supplier’s invoice'),
            ))
            open_new('Sales', 'New document', 'Sales order')
            expect(language).to_have_text('English')
            switch('Document language', 'No language')
            page.reload()
            expect(language).to_have_text('No language')
            switch('Document language', 'Italiano')
            wizard.locator('#structure-sales-organizations').get_by_role('combobox').fill('Vendite struttura')
            page.get_by_role('option', name='Vendite struttura', exact=True).click()
            wizard.get_by_role('button', name='Next', exact=True).click()
            wizard.locator('#wizard-party-SOLD_TO').get_by_role('combobox').click()
            page.get_by_role('option', name=f"Document company · {self.company['name']}", exact=True).click()
            wizard.get_by_role('button', name='Apply', exact=True).click()
            expect(page.get_by_role('combobox', name='Language', exact=True)).to_have_text('English')
            with page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path.endswith('/structure/sales/preview')) as received:
                work.get_by_role('button', name='Customer view', exact=True).click()
            self.assertEqual(received.value.status, 200, received.value.text())
            self.assertEqual(received.value.json()['header']['languageCode'], 'it')
            expect(work.get_by_text('Italiano', exact=True)).to_be_visible()

    def test_browser_structure_layout_and_customer_preview(self):
        from playwright.sync_api import expect

        self.sales_structure_context()
        with self.browser_page():
            page = self.page
            labels = self.messages['documentStructure']
            nav = page.locator('nav')
            main_entry = nav.get_by_role('button', name='Vendite', exact=True)
            expect(nav.get_by_role('button', name='Documenti', exact=True)).to_have_count(0)
            main = page.locator('#main')
            main_entry.click()
            new_document = main.get_by_role('button', name='Nuovo documento', exact=True)
            expect(new_document).to_be_visible(timeout=5000)
            expect(new_document.locator('svg.lucide-file-plus')).to_be_visible()
            new_document.click()
            expect(main_entry).to_have_attribute('aria-current', 'page')
            expect(main.get_by_role('button', name='Vendite', exact=True)).to_be_visible()
            workspace = page.locator('[data-document-structure]')
            wizard = page.locator('[data-document-wizard]')

            def assert_header_order(surface, area):
                fields = surface.locator(f'#structure-companies, #structure-{area}-organizations, #structure-sites, #structure-date')
                expect(fields).to_have_count(4)
                self.assertEqual(fields.evaluate_all('(fields) => fields.map(field => field.id)'), [
                    'structure-companies', f'structure-{area}-organizations', 'structure-sites', 'structure-date',
                ])

            desktop_sidebar = page.locator('[data-slot="sidebar"][data-side="left"]')
            menu_toggle = page.locator('[data-sidebar="trigger"]')
            breadcrumb = page.locator('[data-document-breadcrumb]')
            types_link = breadcrumb.locator('a')
            expect(desktop_sidebar).to_have_attribute('data-state', 'expanded')
            expect(page.locator('.tenant-bar')).to_be_visible()
            expect(page.locator('.app-footer')).to_have_count(1)
            types = self.req('document-types')['items']
            sales_labels = [self.messages['documents'][row['code']] for row in types
                            if row['isActive'] and (row['domain'] == 'SALES' or row['code'] == 'WORKSHOP_ORDER')]
            purchase_labels = [self.messages['documents'][row['code']] for row in types if row['domain'] == 'PURCHASE' and row['isActive']]
            tiles = main.locator('[data-document-type-list]').get_by_role('button')
            expect(tiles).to_have_count(len(sales_labels))
            self.assertCountEqual(tiles.all_text_contents(), sales_labels)
            expect(workspace).to_have_count(0)
            page.screenshot(path=str(self.fixture.EVIDENCE / 'new-document-type-tiles-it.png'))
            main.get_by_role('button', name=self.messages['documents']['SALES_ORDER'], exact=True).click()
            expect(workspace).to_be_visible()
            expect(desktop_sidebar).to_have_attribute('data-state', 'collapsed')
            expect(breadcrumb.locator('[aria-current="page"]')).to_have_text('Ordine di vendita')
            expect(main.locator('h1')).to_have_text('Ordine di vendita')
            expect(types_link).to_have_attribute('href', '?view=sales-documents')
            expect(page.locator('.tenant-bar, .app-footer')).to_have_count(0)
            expect(main.locator('.eyebrow, #structure-document-type')).to_have_count(0)
            expect(wizard.locator('#structure-document-type')).to_have_count(0)
            company = self.company['name']
            wizard.locator('#structure-companies').get_by_role('combobox').fill(company)
            page.get_by_role('option', name=company, exact=True).click()
            assert_header_order(wizard, 'sales')
            expect(workspace.locator('#structure-types')).to_have_count(0)
            wizard.locator('#structure-sales-organizations').get_by_role('combobox').fill('Vendite struttura')
            page.get_by_role('option', name='Vendite struttura', exact=True).click()
            expect(workspace.locator('#structure-subject')).to_have_count(0)
            wizard.locator('#structure-header-externalReference').fill('Collaudo struttura')
            wizard.get_by_role('button', name=labels['wizardNext'], exact=True).click()
            wizard.locator('#wizard-party-SOLD_TO').get_by_role('combobox').click()
            page.get_by_role('option', name=f"{labels['COMPANY']} · {company}", exact=True).click()
            wizard.get_by_role('button', name=labels['apply'], exact=True).click()
            expect(wizard).to_have_count(0)
            for text in ('Intervento programmato', 'Appunto non destinato al cliente'):
                workspace.get_by_role('button', name=labels['addText'], exact=True).click()
                dialog = page.get_by_role('dialog')
                for field in ('visibility', 'line-description'):
                    expect(dialog.locator(f'label[for="structure-{field}"] > span[aria-hidden="true"]')).to_have_text('*')
                dialog.get_by_label(labels['description'], exact=False).fill(text)
                if text.startswith('Appunto'):
                    dialog.locator('#structure-visibility').click()
                    page.get_by_role('option', name=labels['INTERNAL'], exact=True).click()
                dialog.get_by_role('button', name=labels['apply'], exact=True).click()
                expect(dialog).not_to_be_visible()
            page.reload()
            expect(workspace.get_by_text('Appunto non destinato al cliente', exact=True)).to_be_visible()
            expect(desktop_sidebar).to_have_attribute('data-state', 'collapsed')
            expect(breadcrumb.get_by_role('link', name=labels['chooseAnotherType'], exact=True)).to_be_visible()
            expect(main.locator('#structure-document-type')).to_have_count(0)
            assert_header_order(workspace, 'sales')
            header_panel = workspace.get_by_role('region', name=labels['header'], exact=True)
            expect(workspace.get_by_role('region', name=labels['parties'], exact=True)).to_have_count(0)
            widgets_panel = workspace.locator('[data-structure-widgets]')
            tabs = workspace.get_by_role('tablist', name=labels['documentSections'])
            lines_tab = tabs.get_by_role('tab', name=labels['linesTab'], exact=True)
            partner_tab = tabs.get_by_role('tab', name='Partner', exact=True)
            lines_panel = workspace.get_by_role('tabpanel', name=labels['linesTab'], exact=True)
            expect(tabs).to_have_attribute('data-variant', 'line')
            expect(lines_tab).to_have_attribute('aria-selected', 'true')
            widget = widgets_panel.locator('[data-document-partner-widget]')
            expect(widget.get_by_role('link', name=labels['openPartnerTab'].format(role=labels['salesCustomer']), exact=True)).to_be_visible()
            expect(widget).to_contain_text(company)
            expect(header_panel.get_by_role('heading', name=labels['header'], exact=True)).to_have_count(0)
            expect(header_panel.get_by_text('Altre informazioni', exact=True)).to_have_count(0)
            expect(header_panel.locator('[data-document-header-separator]')).to_be_visible()
            expect(header_panel).to_have_css('border-top-width', '0px')
            expect(header_panel).to_have_css('border-radius', '0px')
            expect(header_panel.locator('details')).to_have_count(0)
            expect(header_panel.locator('[data-slot="item"][data-variant="muted"]')).to_have_count(0)
            expect(header_panel.locator('[data-slot="item"] #structure-companies')).to_be_visible()
            expect(header_panel.locator('[data-slot="item"] #structure-header-externalReference')).to_have_value('Collaudo struttura')
            width_deltas = header_panel.evaluate('''panel => {
                const width = panel.clientWidth;
                const selectors = ['#structure-companies [data-slot=command-input-wrapper]', '#structure-date', '#structure-header-languageCode', '[data-document-header-separator]'];
                return Object.fromEntries(selectors.map(selector => [selector, Math.abs(panel.querySelector(selector).getBoundingClientRect().width - width)]));
            }''')
            for selector, delta in width_deltas.items():
                self.assertLess(delta, 2, f'{selector}: {width_deltas}')
            header, lines = [panel.bounding_box() for panel in (header_panel, lines_panel)]
            self.assertLess(header['x'], lines['x'])

            widgets = widgets_panel.bounding_box()
            self.assertEqual(round(widgets['x']), round(workspace.locator('#document-lines-pane [data-slot="tabs"]').bounding_box()['x']))
            self.assertLess(widgets['y'] + widgets['height'], tabs.bounding_box()['y'])

            column_handle = workspace.get_by_role('separator', name=labels['resizeHeader'])
            row_handle = workspace.get_by_role('separator', name=labels['resizeWidgets'])
            header_split = workspace.locator('#document-header-pane')
            layout_width = workspace.locator('[data-structure-layout]').bounding_box()['width']
            self.assertAlmostEqual(header_split.bounding_box()['width'], max(256, layout_width * 0.17), delta=3)
            expect(column_handle).to_have_attribute('aria-orientation', 'vertical')
            expect(row_handle).to_have_attribute('aria-orientation', 'horizontal')
            box = column_handle.bounding_box()
            x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 54, y, steps=6)
            page.mouse.up()
            new_width = header_panel.bounding_box()['width']
            self.assertGreater(new_width, header['width'] + 30)
            row_handle.press('ArrowDown')
            new_height = widgets_panel.bounding_box()['height']
            self.assertGreater(new_height, widgets['height'])

            lines_tab.press('ArrowRight')
            expect(partner_tab).to_be_focused()
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            partner_panel = workspace.get_by_role('tabpanel', name='Partner', exact=True)
            partner_table = partner_panel.get_by_role('table')
            expect(partner_table).to_have_count(1)
            expect(partner_table).to_have_accessible_name(labels['partnerTab'])
            expect(workspace.get_by_role('table', name=labels['lines'])).to_have_count(0)
            saved_split = column_handle.get_attribute('aria-valuenow')
            split_width = header_split.bounding_box()['width']
            page.reload()
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            expect(header_panel.locator('#structure-header-externalReference')).to_have_value('Collaudo struttura')
            expect(column_handle).to_have_attribute('aria-valuenow', saved_split)
            self.assertAlmostEqual(header_split.bounding_box()['width'], split_width, delta=3)
            self.assertAlmostEqual(header_panel.bounding_box()['width'], new_width, delta=3)
            self.assertAlmostEqual(widgets_panel.bounding_box()['height'], new_height, delta=3)
            partner_tab.press('ArrowLeft')
            expect(lines_tab).to_have_attribute('aria-selected', 'true')
            expect(workspace.get_by_text('Appunto non destinato al cliente', exact=True)).to_be_visible()

            table = workspace.get_by_role('table', name=labels['lines'])
            self.assertTrue(table.evaluate("table => table.scrollWidth <= table.parentElement.clientWidth"))
            summary = workspace.get_by_label(labels['summary'], exact=True)
            expect(summary).to_be_in_viewport()
            expect(summary.get_by_role('button', name=labels['operationalView'], exact=True)).to_be_in_viewport()
            expect(summary.get_by_role('button', name=self.messages['documents']['preview'], exact=True)).to_be_in_viewport()
            self.assertGreater(summary.bounding_box()['y'], lines['y'])
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-structure-it.png'))
            page.set_viewport_size({'width': 1440, 'height': 680})
            header_scroll = workspace.locator('#document-header-pane [data-slot="scroll-area"]').first
            header_viewport = header_scroll.locator('[data-slot="scroll-area-viewport"]')
            header_viewport.hover()
            page.mouse.wheel(0, 420)
            expect(header_scroll.locator('[data-slot="scroll-area-thumb"]')).to_be_visible()
            page.wait_for_function("document.querySelector('#document-header-pane [data-slot=scroll-area-viewport]').scrollTop > 0")
            expect(summary).to_be_in_viewport()
            self.assertTrue(table.evaluate("table => getComputedStyle(table.parentElement).scrollbarWidth === 'thin'"))
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-header-scroll-it.png'))
            page.set_viewport_size({'width': 1440, 'height': 1000})
            with page.expect_response(lambda response: response.request.method == 'POST' and urlsplit(response.url).path.endswith('/structure/sales/preview')) as received:
                workspace.get_by_role('button', name=labels['customerView'], exact=True).click()
            self.assertEqual(received.value.status, 200, received.value.text())
            self.assertEqual(received.value.request.post_data_json['documentTypeId'], self.types()['SALES_ORDER'])
            self.assertNotIn('subject', received.value.json()['header'])
            self.assertNotIn('Appunto non destinato al cliente', received.value.text())
            expect(workspace.get_by_text('Intervento programmato', exact=True)).to_be_visible()
            expect(workspace.get_by_text('Appunto non destinato al cliente', exact=True)).to_have_count(0)
            expect(widget).to_have_count(0)
            partner_tab.click()
            expect(partner_panel.get_by_role('listitem')).to_have_count(5)
            expect(partner_panel.get_by_role('listitem').get_by_text(company, exact=True)).to_have_count(5)
            expect(partner_panel.get_by_role('combobox')).to_have_count(0)
            lines_tab.click()
            page.set_viewport_size({'width': 390, 'height': 844})
            expect(column_handle).to_have_count(0)
            expect(row_handle).to_have_count(0)
            self.assertGreater(widgets_panel.bounding_box()['y'], header_panel.bounding_box()['y'])
            self.assertGreater(tabs.bounding_box()['y'], widgets_panel.bounding_box()['y'])
            expect(types_link).to_be_in_viewport()
            expect(summary.get_by_role('button', name=labels['customerView'], exact=True)).to_be_in_viewport()
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-workspace-compact-mobile-it.png'))
            page.set_viewport_size({'width': 1440, 'height': 1000})
            menu_toggle.click()
            expect(desktop_sidebar).to_have_attribute('data-state', 'expanded')
            nav.get_by_role('button', name='Acquisti', exact=True).click()
            new_document.click()
            expect(tiles).to_have_count(len(purchase_labels))
            self.assertCountEqual(tiles.all_text_contents(), purchase_labels)
            expect(workspace).to_have_count(0)
            page.set_viewport_size({'width': 390, 'height': 844})
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.set_viewport_size({'width': 1440, 'height': 1000})
            main.get_by_role('button', name=self.messages['documents']['PURCHASE_ORDER'], exact=True).press('Enter')
            expect(desktop_sidebar).to_have_attribute('data-state', 'collapsed')
            expect(main.locator('h1')).to_have_text('Ordine di acquisto')
            expect(types_link).to_have_attribute('href', '?view=purchase-documents')
            expect(wizard.locator('#structure-date')).to_be_disabled()
            expect(wizard.locator('#structure-purchasing-organizations').get_by_role('combobox')).to_be_disabled()
            wizard.locator('#structure-companies').get_by_role('combobox').fill(company)
            page.get_by_role('option', name=company, exact=True).click()
            expect(wizard.locator('#structure-document-type')).to_have_count(0)
            expect(wizard.locator('#structure-purchasing-organizations')).to_be_visible()
            expect(wizard.locator('#structure-sales-organizations')).to_have_count(0)
            assert_header_order(wizard, 'purchasing')
            expect(wizard.locator('#structure-subject')).to_have_count(0)
            wizard.get_by_role('button', name=self.messages['app']['cancel'], exact=True).click()
            expect(wizard).to_have_count(0)
            supplier_widget = widget.get_by_role('link', name=labels['openPartnerTab'].format(role=labels['SUPPLIER']), exact=True)
            expect(supplier_widget).to_be_visible()
            expect(supplier_widget.locator('[data-partner-widget-compact]')).to_have_text('—')
            expect(workspace.locator('#structure-purchasing-organizations')).to_have_count(0)
            workspace.locator('#structure-companies').get_by_role('combobox').fill(company)
            page.get_by_role('option', name=company, exact=True).click()
            direct_org = workspace.locator('#structure-purchasing-organizations')
            expect(direct_org.get_by_role('combobox')).to_have_attribute('aria-required', 'true')
            assert_header_order(workspace, 'purchasing')
            expect(tabs.get_by_role('tab', name=labels['linesTab'], exact=True)).to_have_attribute('aria-selected', 'true')
            expect(column_handle).to_be_visible()
            required_mark = direct_org.locator('label[data-slot="label"] > span[aria-hidden="true"]')
            expect(required_mark).to_have_text('*')
            expect(workspace.locator('label[for="structure-date"] > span[aria-hidden="true"]')).to_have_text('*')
            expect(workspace.get_by_text('Campi obbligatori da compilare:', exact=False)).to_have_count(0)
            expect(workspace.get_by_text('Soggetti obbligatori mancanti:', exact=False)).to_have_count(0)
            expect(workspace.get_by_role('button', name=self.messages['documents']['preview'], exact=True)).to_be_disabled()
            expect(supplier_widget.locator('[data-partner-widget-compact]')).to_have_text('—')
            page.screenshot(path=str(self.fixture.EVIDENCE / 'document-direct-edit-it.png'))
            supplier_widget.press('Enter')
            expect(partner_tab).to_be_focused()
            expect(partner_tab).to_have_attribute('aria-selected', 'true')
            expect(partner_table).to_have_count(1)
            expect(partner_table.get_by_role('rowheader')).to_have_text([labels['SUPPLIER'], labels['ISSUER']])
            expect(partner_panel.locator('#workspace-party-SUPPLIER').get_by_role('combobox')).to_have_attribute('aria-required', 'true')
            purchase_issuer = partner_table.locator('#workspace-party-ISSUER').get_by_role('combobox')
            expect(purchase_issuer).to_have_attribute('aria-required', 'true')
            expect(partner_table.locator('label').filter(has_text='*')).to_have_count(0)
            expect(purchase_issuer).to_have_value(f"{labels['COMPANY']} · {company}")
            expect(supplier_widget.locator('[data-partner-widget-compact]')).to_have_text('—')
            partner_panel.locator('#workspace-party-SUPPLIER').get_by_role('combobox').click()
            page.get_by_role('option', name=f"{labels['COMPANY']} · {company}", exact=True).click()
            expect(supplier_widget.locator('[data-partner-widget-compact]')).to_contain_text(company)
            lines_tab.click()
            page.go_back()
            expect(tiles).to_have_count(len(purchase_labels))
            expect(page.locator('.tenant-bar')).to_be_visible()
            page.go_back()
            expect(main.get_by_role('heading', name='Acquisti', exact=True)).to_be_visible()
            page.go_back()
            expect(wizard).to_have_count(0)
            expect(workspace.locator('#structure-header-externalReference')).to_have_value('Collaudo struttura')
            expect(workspace.get_by_text('Appunto non destinato al cliente', exact=True)).to_be_visible()
            expect(desktop_sidebar).to_have_attribute('data-state', 'collapsed')
            menu_toggle.click()
            main_entry.click()
            new_document.click()
            expect(tiles).to_have_count(len(sales_labels))
            expect(workspace).to_have_count(0)
            main.get_by_role('button', name=self.messages['documents']['SALES_ORDER'], exact=True).click()
            expect(wizard).to_be_visible()
            expect(wizard.locator('#structure-date')).to_be_disabled()
            wizard.press('Escape')
            expect(workspace.get_by_role('button', name=labels['chooseAnotherType'], exact=True)).to_have_count(0)
            empty_customer = widget.get_by_role('link', name=labels['openPartnerTab'].format(role=labels['salesCustomer']), exact=True)
            expect(empty_customer).to_be_visible()
            expect(empty_customer.locator('[data-partner-widget-compact]')).to_have_text('—')
            page.set_viewport_size({'width': 390, 'height': 844})
            expect(empty_customer).to_be_visible()
            self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            page.set_viewport_size({'width': 1440, 'height': 1000})
            types_link.press('Enter')
            expect(tiles).to_have_count(len(sales_labels))
            expect(workspace).to_have_count(0)
            expect(desktop_sidebar).to_have_attribute('data-state', 'expanded')
            expect(page.locator('.app-footer')).to_have_count(1)
            page.goto(self.fixture.ORIGIN + '/?view=sales-documents&documentType=' + self.types()['PURCHASE_ORDER'])
            expect(tiles).to_have_count(len(sales_labels))
            expect(workspace).to_have_count(0)
            workshop_label = self.messages['documents']['WORKSHOP_ORDER']
            main.get_by_role('button', name=workshop_label, exact=True).click()
            expect(wizard.get_by_role('heading', name=labels['wizardHeader'], exact=True)).to_be_visible()
            expect(wizard.locator('#structure-document-type')).to_have_count(0)
            expect(main.locator('h1')).to_have_text(workshop_label)
            wizard.locator('#structure-companies').get_by_role('combobox').fill(company)
            page.get_by_role('option', name=company, exact=True).click()
            expect(wizard.locator('#structure-sales-organizations')).to_be_visible()
            expect(wizard.locator('#structure-purchasing-organizations')).to_have_count(0)
            expect(wizard.locator('#structure-subject')).to_have_count(0)

    def test_browser_menu_and_types(self):
            from playwright.sync_api import expect

            with self.browser_page():
                self.page.locator('nav').get_by_role('button', name=self.messages['resources']['settings'], exact=True).click()
                document = self.messages['resources']['documents']
                types = self.messages['resources']['document-types']
                self.page.locator('#main').get_by_role('button', name=document, exact=True).click()
                self.page.get_by_role('button', name=types, exact=True).click()
                expect(self.page.get_by_role('heading', name=types, exact=True)).to_be_visible()
                expect(self.page.get_by_role('cell', name='SALES_INVOICE', exact=True)).to_be_visible()
                for code, label in (('SALES_DEBIT_NOTE', 'Nota di addebito di vendita'),
                                    ('PURCHASE_DEBIT_NOTE', 'Nota di addebito di acquisto')):
                    row = self.page.get_by_role('row').filter(has=self.page.get_by_role('cell', name=code, exact=True))
                    expect(row.get_by_role('cell', name=label, exact=True).first).to_be_visible()
                self.page.reload()
                expect(self.page.get_by_role('cell', name='SALES_INVOICE', exact=True)).to_be_visible()
                self.page.screenshot(path=str(self.fixture.EVIDENCE / 'types-it.png'))
                self.page.set_viewport_size({'width': 390, 'height': 844})
                expect(self.page.get_by_role('heading', name=types, exact=True)).to_be_visible()
                self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
                self.page.set_viewport_size({'width': 1440, 'height': 1000})
                self.page.locator('#main').get_by_role('button', name=document, exact=True).first.click()
                sections = self.messages['resources']
                labels = self.messages['documents']
                app = self.messages['app']
                self.page.get_by_role('button', name=sections['document-series'], exact=True).click()
                company = next(row for row in self.req('companies', section='document-series')['items'] if row['id'] == self.company['id'])
                self.page.locator('#document-company').get_by_role('combobox').fill(company['name'])
                self.page.get_by_role('option', name=company['name'], exact=True).click()
                self.page.get_by_role('button', name=app['new'], exact=True).click()
                dialog = self.page.get_by_role('dialog')
                dialog.locator('#document-documentTypeId').get_by_role('combobox').fill('STOCK_TRANSFER')
                self.page.get_by_role('option', name='STOCK_TRANSFER · ' + labels['STOCK_TRANSFER'], exact=True).click()
                dialog.locator('#document-name').fill('Sezionale browser')
                dialog.locator('#document-code').fill('BROWSER')
                dialog.get_by_role('tab', name=labels['preview'], exact=True).click()
                dialog.locator('#document-preview-date').fill('2026-12-01')
                dialog.get_by_role('button', name=labels['preview'], exact=True).click()
                expect(dialog.get_by_text('BROWSER/2026/00001', exact=True)).to_be_visible()
                self.page.reload()
                expect(dialog.get_by_role('tab', name=labels['preview'], exact=True)).to_have_attribute('aria-selected', 'true')
                self.assertEqual(self.req('document-series', companyId=self.company['id'])['total'], 0)
                with self.page.expect_response(lambda response: response.request.method == 'POST' and urlsplit(response.url).path == '/api/document/document-series') as creation:
                    dialog.get_by_role('button', name=app['save'], exact=True).click()
                self.assertEqual(creation.value.status, 201, creation.value.text())
                expect(dialog).not_to_be_visible()
                expect(self.page.get_by_role('cell', name='BROWSER', exact=True)).to_be_visible()
                saved = self.req('document-series', companyId=company['id'])['items']
                self.assertEqual([(row['code'], row['name']) for row in saved], [('BROWSER', 'Sezionale browser')])
                self.page.get_by_role('combobox', name='Lingua', exact=True).click()
                self.page.get_by_role('option', name='English', exact=True).click()
                expect(self.page.get_by_role('heading', name='Document series', exact=True)).to_be_visible()
                self.page.locator('#main').get_by_role('button', name='Documents', exact=True).first.click()
                self.page.get_by_role('button', name='Document types', exact=True).click()
                for code, label in (('SALES_DEBIT_NOTE', 'Sales debit note'), ('PURCHASE_DEBIT_NOTE', 'Purchase debit note')):
                    row = self.page.get_by_role('row').filter(has=self.page.get_by_role('cell', name=code, exact=True))
                    expect(row.get_by_role('cell', name=label, exact=True).first).to_be_visible()
