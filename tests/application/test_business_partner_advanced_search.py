"""Prova HTTP/PostgreSQL isolata, con Chromium opzionale (--frontend-image)."""
import argparse
import json
import os
from types import SimpleNamespace
import unittest
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

import run_business_partner_proof as fixture
from tax_helpers import install_transport, login_root


@unittest.skipUnless(__name__ == '__main__', 'Run with an isolated --backend-image')
class AdvancedBusinessPartnerSearch(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        def tenant(code):
            status, row = cls.root.request('/api/data/tenants', 'POST', {'code': code, 'name': code})
            if status != 201:
                raise AssertionError((status, row))
            return row['id']

        cls.code = 'bp-search-' + uuid4().hex[:8]
        cls.tenant, foreign_tenant = tenant(cls.code), tenant('bp-search-' + uuid4().hex[:8])
        cls.foreign_tenant = foreign_tenant
        cls.tenant_id = cls.tenant  # Shared actor helper convention.
        cls.company, cls.sister = str(uuid4()), str(uuid4())
        cls.match, cls.second, cls.blocked, cls.supplier, foreign = (str(uuid4()) for _ in range(5))
        fixture.sql(f"""
            BEGIN;
            INSERT INTO foundation.company(id,tenant_id,code,name) VALUES
                ('{cls.company}','{cls.tenant}','SEARCH','Search Company'),
                ('{cls.sister}','{cls.tenant}','SISTER','Sister Company');
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name) VALUES
                ('{cls.match}','{cls.tenant}','ORGANIZATION','ACTIVE','SH-001','Alpha % Test'),
                ('{cls.second}','{cls.tenant}','ORGANIZATION','ACTIVE','SH-002','Beta Test'),
                ('{cls.blocked}','{cls.tenant}','ORGANIZATION','BLOCKED','SH-003','Blocked Test'),
                ('{cls.supplier}','{cls.tenant}','ORGANIZATION','ACTIVE','SH-004','Supplier Test'),
                ('{foreign}','{foreign_tenant}','ORGANIZATION','ACTIVE','SH-001','Alpha % Test');
            INSERT INTO masterdata.business_partner(tenant_id,kind,status,code,legal_name)
                SELECT '{cls.tenant}','ORGANIZATION','ACTIVE','PG-' || lpad(i::text,2,'0'), 'Pagination test ' || lpad(i::text,2,'0')
                FROM generate_series(1,27) i;
            INSERT INTO foundation.city(country_id,name,postal_code,province)
                SELECT id,'Quarto Catalogo Prova ' || n, '0012' || n, 'RM'
                FROM foundation.country CROSS JOIN generate_series(1,5) n WHERE iso_code='IT';
            INSERT INTO masterdata.business_partner_tax_identifier(tenant_id,business_partner_id,country_code,identifier_type,value,normalized_value) VALUES
                ('{cls.tenant}','{cls.match}','IT','VAT','00123456789','00123456789'),
                ('{cls.tenant}','{cls.match}','IT','FISCAL_CODE','12345678901','12345678901'),
                ('{cls.tenant}','{cls.match}','FR','FOREIGN_TAX_ID','Ab-123','AB123'),
                ('{cls.tenant}','{cls.second}','IT','VAT','00223456789','00223456789'),
                ('{foreign_tenant}','{foreign}','IT','VAT','00123456789','00123456789');
            INSERT INTO masterdata.business_partner_address(tenant_id,business_partner_id,label,street,postal_code,city,country_code) VALUES
                ('{cls.tenant}','{cls.match}','First','Via A','00123','Roma','IT'),
                ('{cls.tenant}','{cls.match}','Second','Rue B','75001','Paris','FR'),
                ('{cls.tenant}','{cls.match}','Third','Via D','00124','Roma','IT'),
                ('{cls.tenant}','{cls.second}','Elsewhere','Via C','20123','Milano','IT'),
                ('{foreign_tenant}','{foreign}','First','Via A','00123','Roma','IT');
            INSERT INTO masterdata.business_partner_contact_channel(tenant_id,business_partner_id,channel_type,value)
                VALUES ('{cls.tenant}','{cls.match}','EMAIL','advanced@example.invalid');
            WITH links AS (
                INSERT INTO masterdata.company_business_partner(tenant_id,company_id,business_partner_id)
                SELECT tenant_id,'{cls.company}',id FROM masterdata.business_partner WHERE tenant_id='{cls.tenant}'
                RETURNING id,tenant_id,business_partner_id
            ) INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
                SELECT tenant_id,id,CASE WHEN business_partner_id='{cls.supplier}' THEN 'SUPPLIER' ELSE 'CUSTOMER' END FROM links;
            COMMIT;
        """)

    def routes(self):
        return {
            'master': ('/api/data/business-partners', {}, 'id', 'search'),
            'relations': ('/api/business-partner-companies', {}, 'business_partner_id', 'search'),
            'company': (f'/api/companies/{self.company}/business-partners', {}, 'business_partner_id', 'search'),
            'sales': ('/api/document/structure/sales/options', {'companyId': self.company, 'kind': 'business-partners'}, 'id', 'q'),
            'purchases': ('/api/document/structure/purchases/options', {'companyId': self.company, 'kind': 'business-partners'}, 'id', 'q'),
            'tax': ('/api/tax/determination-options', {'company_id': self.company, 'kind': 'partner'}, 'id', 'search'),
            'simulation': ('/api/pricing/determination/lookups', {'companyId': self.company, 'kind': 'partners', 'direction': 'SALE'}, 'id', 'search'),
            **{family: (f'/api/pricing/{family}/options', {'companyId': self.company, 'kind': 'partners',
                        'direction': 'SALE', 'action': 'create'}, 'id', 'search')
               for family in ('price-list-assignments', 'policy-assignments')},
        }

    def scope(self, path):
        return f'{path}?tenantId={self.tenant}'

    def request(self, route, *, client=None, expected_status=200, repeat=(), **query):
        path, options, _, _ = self.routes()[route]
        parameters = list({'tenantId': self.tenant, **options, **query}.items()) + list(repeat)
        actual, body = (client or self.root).request(f'{path}?{urlencode(parameters)}')
        self.assertEqual(actual, expected_status, (route, body))
        return body

    def assert_result(self, route, expected, *, total=None, **query):
        body = self.request(route, **query)
        self.assertEqual(body['total'], len(expected) if total is None else total, (route, query))
        self.assertEqual([x[self.routes()[route][2]] for x in body['items']], expected)
        return body

    def test_browser_search_in_master_data_pricing_and_tax(self):
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, expect, sync_playwright
        from browser_tax_proof import TaxBrowser

        def forward(route):
            request = route.request
            url = urlsplit(request.url)
            self.assertEqual(url.netloc, urlsplit(fixture.ORIGIN).netloc)
            port = self.state['apiPort' if url.path.startswith('/api/') else 'webPort']
            target = f'http://127.0.0.1:{port}{url.path}' + ('?' + url.query if url.query else '')
            route.fulfill(response=route.fetch(url=target, headers={**request.all_headers(), 'host': url.netloc},
                                                max_retries=2 if request.method == 'GET' else 0))

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM'), args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            context.set_default_timeout(12000)
            try:
                context.route(fixture.ORIGIN + '/**', forward)
                self.page, self.case, self.fixture = context.new_page(), self, fixture
                TaxBrowser.login(self, locale='en')
                page = self.page
                mutations = []
                page.on('request', lambda req: mutations.append(req.method) if '/api/' in req.url and req.method in ('POST', 'PUT', 'PATCH', 'DELETE') else None)
                title = self.messages['businessPartners']['advancedSearch']['title']
                dialog = page.get_by_role('dialog', name=title, exact=True)

                def geography_field(field):
                    return dialog.locator(f'[data-partner-geography="{field}"]').get_by_role('combobox')

                def search(route, criteria, expect_city=False):
                    trigger = page.get_by_role('button', name=title, exact=True)
                    expect(trigger).to_be_enabled()
                    trigger.press('Enter')
                    expect(dialog).to_be_visible()
                    reset = dialog.get_by_role('button', name=self.messages['businessPartners']['advancedSearch']['reset'], exact=True)
                    expect(reset).to_have_text('')
                    expect(reset.locator('svg')).to_be_visible()
                    expect(dialog.get_by_role('button', name=self.messages['app']['cancel'], exact=True)).to_have_count(0)
                    self.assertTrue(dialog.evaluate('''modal => {
                        const controls = ['code', 'name', 'taxId'].map(key => modal.querySelector(`[data-partner-search-field="${key}"]`));
                        const measure = () => controls.map(control => {
                            const {x, y, width, height} = control.getBoundingClientRect();
                            return [x, y, width, height];
                        });
                        const baseline = measure();
                        return baseline.every(rect => Math.abs(rect[1] - baseline[0][1]) < 1) && controls.every(control => {
                            control.focus();
                            return getComputedStyle(control).boxShadow.includes('inset') &&
                                measure().every((rect, i) => rect.every((value, j) => Math.abs(value - baseline[i][j]) < 1));
                        });
                    }'''))
                    expect(geography_field('city')).to_have_count(int(expect_city))
                    country_field = 'country' if expect_city else 'taxCountry' if route == 'tax' else None
                    if country_field:
                        country = geography_field(country_field)
                        expect(country).to_have_attribute('role', 'combobox')
                        expect(country).to_be_enabled()
                        expect(country).to_have_text('—')
                        country.click()
                        page.get_by_role('option').and_(page.locator('[data-value="IT"]')).click()
                    if expect_city:
                        city = geography_field('city')
                        if route == 'master':
                            # Simula un adornamento inserito dal browser accanto al controllo in focus.
                            with self.subTest(behavior='aligned focus with an injected adornment'):
                                coordinates = dialog.evaluate('''modal => {
                                    const postal = modal.querySelector('[data-partner-search-field="postalCode"]');
                                    const city = modal.querySelector('[data-partner-geography="city"] input');
                                    const country = modal.querySelector('[data-partner-geography="country"] [role=combobox]');
                                    const tops = () => [country, postal, city].map(el => el.getBoundingClientRect().top);
                                    const before = tops();
                                    const decoration = document.createElement('span');
                                    decoration.style.cssText = 'display:block;height:0;pointer-events:none';
                                    postal.focus();
                                    postal.after(decoration);
                                    const focused = tops();
                                    decoration.remove();
                                    return {before, focused};
                                }''')
                                self.assertLess(max(coordinates['focused']) - min(coordinates['focused']), 1, coordinates)
                        with page.expect_response(lambda r: '/addresses/autocomplete?' in r.url and 'text=Quarto' in r.url) as lookup:
                            city.fill('Quarto Catalogo')
                        self.assertEqual(lookup.value.status, 200)
                        self.assertIn('countryCode=IT', lookup.value.url)
                        options = page.get_by_role('listbox').get_by_role('option')
                        expect(options).to_have_count(5)
                        with self.subTest(behavior='last city option is not clipped', route=route):
                            hit = '''item => {
                                const {left, top, width, height} = item.getBoundingClientRect();
                                const target = document.elementFromPoint(left + width / 2, top + height / 2);
                                return {hits: item.contains(target), box: [left, top, width, height], target: target?.getAttribute('data-slot') || target?.tagName};
                            }'''
                            last = options.last.element_handle()
                            try:
                                page.wait_for_function(f'item => ({hit})(item).hits', arg=last, timeout=2500)
                            except PlaywrightTimeoutError:
                                self.fail(f'L’ultima città è coperta: {last.evaluate(hit)}')
                            finally:
                                last.dispose()
                        city.press('Escape')
                        expect(dialog).to_be_visible()
                        expect(options).to_have_count(0)
                        expect(city).to_be_focused()
                        city.fill('Quarto Catalogo Prova')
                        expect(options).to_have_count(5)
                        if route == 'master':
                            options.last.click()
                            expect(city).to_have_value('Quarto Catalogo Prova 5')
                        else:
                            city.press('ArrowDown')
                            city.press('Enter')
                            expect(city).to_have_value('Quarto Catalogo Prova 1')
                    reset.click()
                    expect(dialog.locator('[data-partner-search-field="code"]')).to_be_focused()
                    if expect_city:
                        expect(geography_field('city')).to_have_value('')
                    for field, value in criteria.items():
                        if field == 'taxCountry':
                            control = geography_field(field)
                            expect(control).to_have_text('—')
                            control.click()
                            page.get_by_role('option').and_(page.locator(f'[data-value="{value}"]')).click()
                        else:
                            control = geography_field(field) if field == 'city' else dialog.locator(f'[data-partner-search-field="{field}"]')
                            control.fill(value)
                    path, _, identifier, _ = self.routes()[route]
                    with page.expect_response(lambda response: urlsplit(response.url).path == path and
                                              'bpCode' in parse_qs(urlsplit(response.url).query)) as hit:
                        dialog.get_by_role('button', name=self.messages['app']['search'], exact=True).click()
                    self.assertEqual(hit.value.status, 200)
                    self.assertEqual([row[identifier] for row in hit.value.json()['items']], [self.match])
                    dialog.get_by_role('button', name=r'Select SH-001', exact=False).press('Enter')
                    expect(dialog).to_have_count(0)

                page.goto(fixture.ORIGIN + '/?view=business-partners')
                page.get_by_role('button', name=title, exact=True).click()
                dialog.locator('[data-partner-search-field="code"]').fill('PG-')
                dialog.get_by_role('button', name=self.messages['app']['search'], exact=True).click()
                expect(dialog.locator('tbody tr')).to_have_count(25)
                with page.expect_response(lambda r: urlsplit(r.url).path.endswith('/business-partners') and
                                          parse_qs(urlsplit(r.url).query).get('page') == ['2']) as next_page:
                    dialog.get_by_role('button', name=self.messages['app']['next'], exact=True).click()
                self.assertEqual(next_page.value.json()['total'], 27)
                expect(dialog.locator('tbody tr')).to_have_count(2)
                expect(dialog.get_by_role('button', name=self.messages['app']['next'], exact=True)).to_be_disabled()
                dialog.get_by_role('button', name=self.messages['app']['close'], exact=True).click()
                expect(dialog).to_have_count(0)
                expect(page.get_by_role('button', name=title, exact=True)).to_be_focused()
                search('master', {'code': 'SH-', 'city': 'Roma'}, expect_city=True)
                expect(page.locator('#bp-legal_name')).to_have_value('Alpha % Test')
                page.get_by_role('button', name=self.messages['app']['cancel'], exact=True).click()
                page.get_by_role('button', name=self.messages['businessPartners']['byCompany'], exact=True).click()
                search('relations', {'code': 'SH-', 'city': 'Paris'}, expect_city=True)
                expect(page.locator('#bp-legal_name')).to_have_value('Alpha % Test')

                page.goto(fixture.ORIGIN + '/?view=pricing-simulator')
                pricing = self.messages['pricingSimulator']
                page.get_by_role('combobox', name=pricing['company_id'], exact=True).click()
                page.get_by_role('option').and_(page.locator(f'[data-value="{self.company}"]')).click()
                search('simulation', {'code': 'SH-', 'taxId': 'it 001.234-56789'})
                expect(page.get_by_role('combobox', name=pricing['business_partner_id'], exact=True)).to_have_value('SH-001 · Alpha % Test')

                page.goto(fixture.ORIGIN + '/?view=tax-determination')
                page.locator('#tax-sim-company').click()
                page.get_by_role('option').and_(page.locator(f'[data-value="{self.company}"]')).click()
                page.locator('#tax-sim-choose-partner').click()
                search('tax', {'code': 'SH-', 'taxId': 'it 001.234-56789', 'taxCountry': 'IT'})
                expect(page.locator('#tax-sim-selected-partner')).to_contain_text('Alpha % Test')
                expect(page.locator('#tax-sim-source-search')).to_have_count(0)
                self.assertEqual(mutations, [], 'La selezione da ricerca è di sola lettura')
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()

    def test_01_shared_criteria_and_quick_term(self):
        for route, (_, _, _, quick) in self.routes().items():
            with self.subTest(route=route):
                match = dict(bpCode='sh-00', bpName='AlphA %', bpTaxId='it 001.234-56789')
                self.assert_result(route, [self.match], **match, **{quick: 'Alpha'})
                self.assert_result(route, [], **match, **{quick: 'Beta'})
                self.assert_result(route, [], **match, page=2, pageSize=1, total=1)

    def test_02_address_criteria_share_one_row(self):
        for route in ('master', 'relations', 'company', 'sales', 'purchases'):
            with self.subTest(route=route):
                self.assert_result(route, [self.match], bpCountry='IT', bpCity='roma', bpPostalCode='00123')
                self.assert_result(route, [], bpCountry='FR', bpCity='roma', bpPostalCode='00123')
                self.assert_result(route, [], bpCountry='IT', bpCity='Paris')

    def test_03_tax_criteria_share_one_row_and_remain_private(self):
        result = self.assert_result('tax', [self.match], bpTaxType='FOREIGN_TAX_ID', bpTaxCountry='FR', bpTaxId='ab. 123')
        self.assertEqual(len(result['items'][0]['tax_identifiers']), 3)
        self.assertTrue(all('value' not in row and 'normalized_value' not in row for row in result['items'][0]['tax_identifiers']))
        self.assert_result('tax', [], bpTaxType='VAT', bpTaxCountry='FR')
        self.assert_result('tax', [], bpTaxType='FISCAL_CODE', bpTaxCountry='IT', bpTaxId='00123456789')
        self.assert_result('tax', [], bpTaxId='001234')  # Advanced tax IDs are exact after normalization.

    def test_04_validation_and_unrelated_branches(self):
        for route in self.routes():
            for field, value in (('bpName', ' '), ('bpCode', 'A' * 101), ('bpTaxId', '. -'), ('bpName', 'a\x00b'),
                                 ('bpName', 'a\tb'), ('bpUnknown', 'yes')):
                with self.subTest(route=route, field=field, value=value):
                    error = self.request(route, expected_status=400, **{field: value})
                    self.assertEqual(error['field'], field)
            self.request(route, expected_status=400, bpCode='one', repeat=[('bpCode', 'two')])
            country = 'ZZ' if route in ('master', 'relations', 'company', 'sales', 'purchases') else 'IT'
            self.request(route, expected_status=400, bpCountry=country)
            if route != 'tax':
                self.request(route, expected_status=400, bpTaxType='VAT')
        for fields in (dict(bpTaxType='OTHER'), dict(bpTaxCountry='ITA'), dict(kind='item', bpCode='SH')):
            self.request('tax', expected_status=400, **fields)
        self.request('sales', expected_status=400, kind='items', bpCode='SH')
        self.request('sales', expected_status=400, kind='party-choices', bpCode='SH')
        self.request('simulation', expected_status=400, kind='currencies', bpCode='SH')
        self.request('price-list-assignments', expected_status=400, kind='target', bpCode='SH')

    def test_05_context_eligibility_and_legacy_quick(self):
        self.assert_result('master', [self.match], search='advanced@example.invalid', bpCode='SH-001')
        self.assert_result('master', [], search='advanced@example.invalid', bpCode='SH-002')
        self.assert_result('relations', [], search='advanced@example.invalid', bpCode='SH-001')
        for route in ('sales', 'purchases', 'simulation', 'price-list-assignments', 'policy-assignments'):
            self.assert_result(route, [], bpCode='SH-003')
        for route in ('simulation', 'price-list-assignments', 'policy-assignments'):
            self.assert_result(route, [], bpCode='SH-004')
            self.assert_result(route, [self.supplier], bpCode='SH-004', direction='PURCHASE')
        self.assert_result('company', [], bpCode='SH-004', role='CUSTOMER')
        self.assert_result('master', [], bpCode='SH-003', status='ACTIVE')
        self.assert_result('tax', [self.blocked], bpCode='SH-003')

    def test_06_sql_oracle_matches_page_count_and_distinct_roots(self):
        expected = json.loads(fixture.sql(f"""
            SET ROLE enginia360_app;
            SELECT jsonb_agg(p.id ORDER BY lower(p.legal_name),p.id)
            FROM masterdata.business_partner p
            WHERE p.tenant_id='{self.tenant}' AND p.status='ACTIVE' AND EXISTS (
                SELECT FROM masterdata.business_partner_address a
                WHERE (a.tenant_id,a.business_partner_id)=(p.tenant_id,p.id) AND a.country_code='IT');
        """).stdout)
        self.assertEqual(expected, [self.match, self.second])
        for page, partner in enumerate(expected, 1):
            self.assert_result('sales', [partner], total=len(expected), bpCountry='IT', page=page, pageSize=1)
        self.assert_result('sales', [], total=len(expected), bpCountry='IT', page=3, pageSize=1)

    def test_07_exact_permissions_and_company_scope_still_apply(self):
        for route, grants in {
            'company': ['business-partners.read', 'business-partner-companies.read'],
            'sales': ['document-structure.preview'],
            'tax': ['tax-determination.read', 'business-partners.read'],
            'simulation': ['pricing.determination.simulate'],
            'price-list-assignments': ['pricing.price_list_assignments.create'],
            'policy-assignments': ['pricing.policy_assignments.create'],
        }.items():
            with self.subTest(route=route):
                client, role, _ = self.actor(['companies.read', *grants])
                self.assign_companies(role, [{'id': self.sister}])
                self.request(route, client=client, expected_status=403, bpCode='SH-001')
                self.assign_companies(role, [{'id': self.company}])
                self.assert_result(route, [self.match], client=client, bpCode='SH-001')

    def test_08_search_geography_keeps_editor_permissions_separate(self):
        # Le opzioni provengono dallo stesso catalogo pubblico del tenant, non dagli indirizzi BP.
        def request(client, path, resource, expected, **params):
            query = urlencode({'tenantId': self.tenant, 'resource': resource, **params})
            status, body = client.request(f'/api/addresses/{path}?{query}')
            self.assertEqual(status, expected, (resource, path, body))
            return body

        for resource, perm in (('business-partner-search', 'business-partners.read'),
                               ('document-partner-search', 'document-structure.preview')):
            actor, _, _ = self.actor([perm])
            self.assertEqual(request(actor, 'countries', resource, 200), request(self.root, 'countries', 'business-partners', 200))
            city = {'field': 'city', 'text': 'Roma', 'countryCode': 'IT'}
            self.assertEqual(request(actor, 'autocomplete', resource, 200, **city),
                             request(self.root, 'autocomplete', 'business-partners', 200, **city))
            request(actor, 'autocomplete', resource, 400, **(city | {'field': 'address'}))
            request(actor, 'countries', resource, 403, tenantId=self.foreign_tenant)
            request(actor, 'countries', 'business-partners', 403)
            request(actor, 'autocomplete', 'sites', 403, **city)
        denied, _, _ = self.actor(['companies.read'])
        request(denied, 'countries', 'business-partner-search', 403)
        request(denied, 'autocomplete', 'document-partner-search', 403, field='city', text='Roma')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend-image', required=True)
    parser.add_argument('--frontend-image')
    parser.add_argument('tests', nargs='*')
    args = parser.parse_args()
    image_id = fixture.docker('image', 'inspect', '--format', '{{.Id}}', args.backend_image).stdout.strip()
    print(f'Backend image: {image_id}', flush=True)
    fixture.SCOPE = 'enginia360-bp-advanced-proof-' + uuid4().hex[:10]
    fixture.DB, fixture.API, fixture.WEB = (fixture.SCOPE + '-' + key for key in ('db', 'api', 'web'))
    fixture.NETWORK, fixture.INGRESS = fixture.SCOPE, fixture.SCOPE + '-ingress'
    fixture.ORIGIN = 'https://bp-advanced-search.invalid'
    fixture.EVIDENCE = fixture.EVIDENCE.parent / fixture.SCOPE
    print(f'Proof evidence: {fixture.EVIDENCE}', flush=True)
    try:
        state = fixture.start(SimpleNamespace(backend_image=image_id, frontend_image=args.frontend_image,
                              schema=fixture.ROOT/'database/foundation.sql', migration=[]))
        install_transport(state)
        # These helpers create real cookie sessions and assign company-scoped roles.
        from test_company_tax_http import CompanyTaxHttp
        from test_tax_http import TaxHttp
        AdvancedBusinessPartnerSearch.actor = TaxHttp.actor
        AdvancedBusinessPartnerSearch.assign_companies = CompanyTaxHttp.assign_companies
        AdvancedBusinessPartnerSearch.state = state
        AdvancedBusinessPartnerSearch.root, AdvancedBusinessPartnerSearch.credentials = login_root()
        loader = unittest.defaultTestLoader
        names = args.tests or [name for name in loader.getTestCaseNames(AdvancedBusinessPartnerSearch)
                               if args.frontend_image or not name.startswith('test_browser_')]
        if not args.frontend_image and any(name.startswith('test_browser_') for name in names):
            parser.error('La prova browser richiede --frontend-image')
        suite = unittest.TestSuite(AdvancedBusinessPartnerSearch(name) for name in names)
        outcome = unittest.TextTestRunner(verbosity=2).run(suite)
        return 0 if outcome.wasSuccessful() and not outcome.skipped and outcome.testsRun else 1
    finally:
        try:
            if fixture.verify_target(fixture.API):
                logs = fixture.docker('logs', fixture.API)
                (fixture.EVIDENCE/'api.log').write_text(logs.stdout + logs.stderr)
        finally:
            fixture.cleanup()
            (fixture.EVIDENCE/'bootstrap.json').unlink(missing_ok=True)


if __name__ == '__main__':
    raise SystemExit(main())
