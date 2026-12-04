"""Prove del contratto documentale con identità sintetiche e CSRF autentico."""
import os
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

    def test_browser_menu_and_types(self):
        from playwright.sync_api import expect, sync_playwright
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
                self.page.locator('nav').get_by_role('button', name=self.messages['resources']['settings'], exact=True).click()
                document = self.messages['resources']['documents']
                types = self.messages['resources']['document-types']
                self.page.get_by_role('button', name=document, exact=True).click()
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
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()
