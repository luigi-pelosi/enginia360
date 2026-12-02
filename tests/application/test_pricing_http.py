"""Accettazione HTTP Pricing; eseguire solo tramite run_pricing_proof.py."""
import unittest
import os
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import test_tax_http
import test_company_tax_http


class PricingHttp(unittest.TestCase):
    actor = test_tax_http.TaxHttp.actor
    assign_companies = test_company_tax_http.CompanyTaxHttp.assign_companies
    company_create = test_company_tax_http.CompanyTaxHttp.company_create
    scope = test_company_tax_http.CompanyTaxHttp.scope

    def setUp(self):
        self.assertTrue(self.fixture.verify_target(self.fixture.API) and self.fixture.verify_target(self.fixture.DB))
        self.code = 'pricing-' + uuid4().hex[:10]
        status, tenant = self.root.request('/api/data/tenants', 'POST', {'code': self.code, 'name': 'Pricing sintetico'})
        self.assertEqual(status, 201, tenant)
        self.tenant_id = tenant['id']
        self.company = self.company_create()
        self.sister = self.company_create()
        self.settings = f"companies/{self.company['id']}/settings"

    def req(self, path, method='GET', body=None, status=200, client=None, **query):
        url = '/api/pricing/' + path + '?' + urlencode({'tenantId': self.tenant_id, **query})
        actual, result = (client or self.root).request(url, method, body)
        self.assertEqual(actual, status, (method, path, result))
        return result

    def payload(self, **changes):
        return {'company_id': self.company['id'], 'name': 'Vendita standard', 'code': 'STD',
                'description': None, 'direction': 'SALE', 'currency_code': 'EUR', **changes}

    def create(self, **changes):
        return self.req('price-lists', 'POST', self.payload(**changes), 201)

    def command(self, row, cmd, status=200, client=None):
        return self.req(f"price-lists/{row['id']}/{cmd}", 'POST', {'expectedVersion': row['version']}, status, client)

    def set_defaults(self, version, sale=None, purchase=None, status=200):
        return self.req(self.settings, 'PUT', {'expectedVersion': version, 'default_sale_price_list_id': sale,
                       'default_purchase_price_list_id': purchase}, status)

    def test_lifecycle_and_settings_no_fallback(self):
        row = self.create()
        route = 'price-lists/' + row['id']
        self.assertEqual((row['status'], row['price_basis'], row['version']), ('DRAFT','NET',1))
        self.assertIsNone(self.req(self.settings)['default_sale_price_list_id'])
        self.req('price-lists','POST', self.payload(code='std'), 409)
        self.create(company_id=self.sister['id'])
        self.req('price-lists','POST', self.payload(code='UNKNOWN',currency_code='ZZZ'), 400)
        self.set_defaults(0, sale=row['id'], status=409)
        active = self.command(row,'activate')
        self.assertIsNotNone(active['first_activated_at'])
        self.assertIsNone(self.req(self.settings)['default_sale_price_list_id'])
        options = self.req(f"companies/{self.company['id']}/default-options", direction='SALE')
        self.assertEqual([p['id'] for p in options['items']], [row['id']])
        self.set_defaults(0, purchase=row['id'], status=409)
        current = self.set_defaults(0, sale=row['id'])
        self.assertEqual(self.req(self.settings)['default_sale_price_list_id'], row['id'])
        for command in ('deactivate','archive'):
            self.command(active, command, 409)
        self.set_defaults(0, status=409)
        self.set_defaults(current['version'])
        inactive = self.command(active,'deactivate')
        self.assertEqual(inactive['first_activated_at'], active['first_activated_at'])
        fields = self.payload(price_basis='GROSS', expectedVersion=inactive['version'])
        fields.pop('company_id')
        self.req(route, 'PUT', fields, 409)
        self.command(active, 'archive', 409)
        archived = self.command(inactive,'archive')
        self.command(archived,'activate',409)
        self.assertEqual(self.req(route), archived)

    def test_scope_and_live_revocation(self):
        row = self.create()
        foreign = self.create(company_id=self.sister['id'])
        client, reader, _ = self.actor(['pricing.price_lists.read', 'pricing.price_lists.activate'])
        self.assign_companies(reader,[self.company])
        self.assertEqual([x['id'] for x in self.req('price-lists', client=client)['items']], [row['id']])
        self.assertEqual([x['id'] for x in self.req('lookups', client=client)['companies']], [self.company['id']])
        self.req('price-lists/'+foreign['id'], status=403, client=client)
        self.req(self.settings, status=403, client=client)
        self.req('price-lists', 'POST', self.payload(code='NO'), 403, client)
        self.assign_companies(reader,[])
        self.command(row,'activate',403,client)
        self.assertEqual(self.req('price-lists/'+row['id'])['status'], 'DRAFT')

    def test_browser_navigation_and_save(self):
        if not self.state.get('webPort'):
            self.skipTest('Fornire --frontend-image per la verifica Chromium')
        from playwright.sync_api import expect, sync_playwright
        from browser_tax_proof import TaxBrowser

        def forward(route):
            url = urlsplit(route.request.url)
            self.assertEqual(url.netloc, urlsplit(self.fixture.ORIGIN).netloc)
            port = self.state['apiPort' if url.path.startswith('/api/') else 'webPort']
            response = route.fetch(url=f'http://127.0.0.1:{port}' + url.path + ('?' + url.query if url.query else ''),
                                   headers={**route.request.all_headers(), 'host': url.netloc})
            route.fulfill(response=response)

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM', '/root/.hermes/tools/chromium-1208/chrome-linux64/chrome'), headless=True, args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            try:
                context.route(self.fixture.ORIGIN + '/**', forward)
                self.page = context.new_page()
                self.case = self
                self.page.set_default_timeout(15000)
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                labels = self.messages['pricing']
                self.page.get_by_role('button', name='Listini', exact=True).click()
                status_filter = self.page.locator('#pricing-filter-status')
                expect(status_filter).to_have_text(labels['allStatuses'])
                self.page.get_by_role('button', name=labels['newList'], exact=True).click()
                editor = self.page.locator('[data-pricing-list-page]')
                expect(self.page.get_by_role('dialog')).to_have_count(0)
                expect(self.page.locator('#main').get_by_role('button', name='Pricing', exact=True)).to_have_count(0)
                expect(editor.get_by_role('button', name=labels['backToLists'], exact=True)).to_be_visible()
                basis = editor.locator('#price-basis')
                help_button = editor.get_by_role('button', name='Informazioni sulla base prezzo', exact=True)
                tooltip = self.page.locator('[data-slot="tooltip-content"]')
                expect(basis).to_have_text(labels['NET'])
                expect(help_button).to_be_visible()
                expect(help_button).to_have_attribute('type', 'button')
                help_button.hover()
                expect(tooltip).to_contain_text('Netto: il prezzo non include le imposte indirette')
                expect(tooltip).to_contain_text('Lordo: il prezzo include le imposte indirette')
                self.page.mouse.move(5, 5)
                expect(tooltip).not_to_be_visible()
                basis.focus()
                self.page.keyboard.press('Shift+Tab')
                expect(help_button).to_be_focused()
                expect(tooltip).to_be_visible()
                self.page.keyboard.press('Escape')
                expect(tooltip).not_to_be_visible()
                expect(basis).to_have_text(labels['NET'])
                self.assertEqual(self.req('price-lists')['total'], 0)
                editor.locator('#price-name').fill('Listino browser')
                editor.locator('#price-code').fill('BROWSER')
                self.page.reload(wait_until='networkidle')
                expect(editor.locator('#price-name')).to_have_value('Listino browser')
                self.assertEqual(self.req('price-lists')['total'], 0)
                with self.page.expect_response(lambda response: response.request.method == 'POST' and urlsplit(response.url).path == '/api/pricing/price-lists') as creation:
                    editor.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                self.assertEqual(creation.value.status, 201, creation.value.text())
                persisted = self.req('price-lists')['items']
                self.assertEqual([(row['code'], row['status'], row['price_basis']) for row in persisted], [('BROWSER','DRAFT','NET')])
                articles = editor.get_by_role('tab', name=self.messages['pricingItems']['items'], exact=True)
                expect(articles).to_have_attribute('aria-selected', 'true')
                expect(editor.get_by_role('heading', name='Listino browser')).to_be_visible()
                add = editor.get_by_role('button', name=self.messages['pricingItems']['create'], exact=True)
                expect(add).to_be_enabled()
                self.page.reload(wait_until='networkidle')
                expect(articles).to_have_attribute('aria-selected', 'true')
                expect(add).to_be_enabled()
                add.click()
                expect(self.page.get_by_role('dialog')).to_be_visible()
                self.page.get_by_role('dialog').get_by_role('button', name=self.messages['app']['cancel'], exact=True).click()
                self.assertEqual(self.req(f"price-lists/{persisted[0]['id']}/items", date='2026-12-01')['total'], 0)
                editor.get_by_role('button', name=labels['backToLists'], exact=True).click()
                expect(status_filter).to_have_text(labels['allStatuses'])
                draft_row = self.page.get_by_role('row').filter(has_text='BROWSER')
                expect(draft_row).to_be_visible()
                status_filter.click()
                self.page.get_by_role('option', name=labels['ACTIVE'], exact=True).click()
                expect(draft_row).to_have_count(0)
                status_filter.click()
                self.page.get_by_role('option', name=labels['DRAFT'], exact=True).click()
                expect(draft_row).to_be_visible()
                self.page.reload(wait_until='networkidle')
                expect(status_filter).to_have_text(labels['DRAFT'])
                expect(draft_row).to_be_visible()
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                self.page.get_by_role('button', name=self.messages['resources']['pricing-settings'], exact=True).click()
                expect(self.page.locator('#pricing-settings-company')).to_be_visible()
                self.page.screenshot(path=str(self.fixture.EVIDENCE/'pricing-settings.png'))
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                self.page.get_by_role('button', name='Listini', exact=True).click()
                expect(status_filter).to_have_text(labels['allStatuses'])
                expect(draft_row).to_be_visible()
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()

    def test_status_filters_persisted_rows_before_count_and_pagination(self):
        self.create(code='A-DRAFT')
        active = self.create(code='B-ACTIVE')
        self.command(active, 'activate')
        def search(state):
            code, result = self.root.request('/api/pricing/price-lists?' + urlencode({'tenantId': self.tenant_id, 'status': state, 'pageSize': 1}), 'GET')
            self.assertEqual(code, 200, result)
            return result

        found = search('ACTIVE')
        self.assertEqual(found['total'], 1)
        self.assertEqual([row['id'] for row in found['items']], [active['id']])
        self.assertEqual(search('ARCHIVED')['total'], 0)
        self.assertEqual(self.req('price-lists')['total'], 2)

    def test_mutation_and_audit_are_atomic(self):
        row = self.create()
        route = 'price-lists/' + row['id']
        self.fixture.sql(f"""
            CREATE FUNCTION pricing.proof_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
            IF NEW.tenant_id='{self.tenant_id}'::uuid THEN RAISE EXCEPTION 'Rifiuto audit sintetico'; END IF; RETURN NEW; END $$;
            CREATE CONSTRAINT TRIGGER proof_reject_pricing_audit AFTER INSERT ON foundation.audit_event
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pricing.proof_reject_audit();""")
        try:
            self.command(row, 'activate', 500)
            self.assertEqual(self.req(route), row)
        finally:
            self.fixture.sql('DROP TRIGGER proof_reject_pricing_audit ON foundation.audit_event; DROP FUNCTION pricing.proof_reject_audit();')
