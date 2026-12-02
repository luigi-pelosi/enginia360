"""Determinazione Pricing su PostgreSQL effimero con cookie e CSRF reali."""
from concurrent.futures import ThreadPoolExecutor
import os
import subprocess
import time
import unittest
from urllib.parse import urlsplit
from uuid import uuid4

import test_pricing_items_http as items


class PricingDeterminationHttp(items.PricingItemsHttp):
    def setUp(self):
        super().setUp()
        self.list = self.command(self.list, 'activate')
        self.set_defaults(0, sale=self.list['id'])
        self.price = self.mutate(self.add_item(self.period(-1)), 'publish')
        self.partner, self.link = str(uuid4()), str(uuid4())
        self.fixture.sql(f"""
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name)
            VALUES('{self.partner}','{self.tenant_id}','ORGANIZATION','ACTIVE','P5-BP','Cliente Fase 5');
            INSERT INTO masterdata.company_business_partner(id,tenant_id,company_id,business_partner_id)
            VALUES('{self.link}','{self.tenant_id}','{self.company['id']}','{self.partner}');
            INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
            VALUES('{self.tenant_id}','{self.link}','CUSTOMER');
        """)

    def line(self, **overrides):
        return dict(item_id=self.article, unit_of_measure_id=self.unit, quantity='10.125001') | overrides

    def request_body(self, **overrides):
        return dict(company_id=self.company['id'], business_partner_id=self.partner, direction='SALE',
                    currency_code='EUR', pricing_date=self.today.isoformat()) | self.line() | overrides

    def determine(self, suffix='', status=200, client=None, **overrides):
        return self.req('determination'+suffix, 'POST', self.request_body(**overrides), status, client)

    def test_browser_simulation_trace_and_invalidation(self):
        if not self.state.get('webPort'):
            self.skipTest('Fornire --frontend-image per la verifica Chromium')
        from playwright.sync_api import expect, sync_playwright
        from browser_tax_proof import TaxBrowser

        def forward(route):
            url = urlsplit(route.request.url)
            self.assertEqual(url.netloc, urlsplit(self.fixture.ORIGIN).netloc)
            port = self.state['apiPort' if url.path.startswith('/api/') else 'webPort']
            target = f'http://127.0.0.1:{port}{url.path}' + ('?' + url.query if url.query else '')
            route.fulfill(response=route.fetch(url=target, headers={**route.request.all_headers(), 'host': url.netloc}))

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM', '/root/.hermes/tools/chromium-1208/chrome-linux64/chrome'), args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            try:
                context.route(self.fixture.ORIGIN + '/**', forward)
                self.page, self.case = context.new_page(), self
                self.page.set_default_timeout(12000)
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                main = self.page.locator('#main')
                main.get_by_role('button', name='Simulatore pricing', exact=True).click()
                form = main.locator('form')
                t = self.messages['pricingSimulator']

                def option(field, value):
                    form.get_by_role('combobox', name=t[field], exact=True).click()
                    self.page.get_by_role('option').and_(self.page.locator(f'[data-value="{value}"]')).click()

                option('company_id', self.company['id'])
                currencies = form.get_by_role('combobox', name=t['currency_code'], exact=True).locator('..').locator('..')
                currency = form.get_by_role('combobox', name=t['currency_code'], exact=True)
                expect(currency).to_be_enabled()
                expect(currencies.get_by_role('button', name=self.messages['app']['next'], exact=True)).to_have_count(0)
                currency.click()
                self.page.locator('[data-slot="select-search"]').fill('EUR')
                self.page.get_by_role('option').and_(self.page.locator('[data-value="EUR"]')).click()
                expect(currency).to_contain_text('EUR')
                for field, query, label in (('business_partner_id', 'P5-BP', 'Cliente Fase 5'),
                                             ('item_id', 'Alt-987-P', 'Articolo di prova')):
                    form.get_by_role('combobox', name=t[field], exact=True).fill(query)
                    self.page.get_by_role('option').filter(has_text=label).click()
                option('unit_of_measure_id', self.unit)
                quantity = form.get_by_role('textbox', name=t['quantity'], exact=True)
                quantity.fill('10.125001')
                form.locator('input[type=date]').fill(self.today.isoformat())
                form.get_by_role('switch', name=t['includeTrace']).click()
                with self.page.expect_response(lambda response: response.request.method == 'POST' and urlsplit(response.url).path.endswith('/determination/simulate')) as simulation:
                    form.get_by_role('button', name=t['simulate'], exact=True).click()
                self.assertEqual(simulation.value.status, 200)
                self.assertEqual(simulation.value.json()['base_price']['price'], '35.123456')
                expect(main.get_by_text('35,123456 EUR', exact=True)).to_be_visible()
                expect(main.get_by_role('heading', name=t['traceTitle'])).to_be_visible()
                calculation = form.get_by_role('button', name=t['simulateCalculation'], exact=True)
                if os.environ.get('ENGINIA360_PRICING_CALCULATION_PROOF') == '1':
                    expect(calculation).to_be_enabled()
                if calculation.count():
                    with self.page.expect_response(lambda response: response.request.method == 'POST' and urlsplit(response.url).path.endswith('/calculation/simulate')) as response:
                        calculation.click()
                    self.assertEqual(response.value.status, 200, response.value.text())
                    self.assertEqual(response.value.json()['commercial']['commercial_amount'], '3.56')
                    expect(main.get_by_role('heading', name=t['calculationTitle'])).to_be_visible()
                    expect(main.get_by_text(t['snapshot'], exact=True)).to_be_visible()
                self.page.set_viewport_size({'width': 390, 'height': 844})
                self.page.wait_for_function('document.documentElement.scrollWidth <= window.innerWidth')
                quantity.fill('1')
                expect(main.get_by_role('heading', name=t['calculationTitle'])).to_have_count(0)
                expect(main.get_by_role('heading', name=t['result'])).to_have_count(0)
                self.page.reload()
                expect(quantity).to_have_value('1')
                expect(currency).to_contain_text('EUR')
                expect(main.get_by_role('heading', name=t['result'])).to_have_count(0)
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()

    def test_exact_published_price_and_ordered_batch(self):
        single = self.determine()
        self.assertEqual(single['status'], 'RESOLVED')
        price = single['base_price']
        self.assertEqual((price['price_list_id'], price['price_list_item_version_id']),
                         (self.list['id'], self.price['version']['id']))
        self.assertEqual((price['price'], price['price_quantity'], price['minimum_quantity']),
                         ('35.123456', '100', '10.125001'))
        self.assertNotIn('trace', single)
        self.assertEqual(single['pricing_policy']['resolution_mode'], 'NO_POLICY_ASSIGNED')
        common = {key: value for key, value in self.request_body().items() if key not in self.line()}
        payload = dict(common, lines=[self.line(quantity='0.5'), self.line(unit_of_measure_id=str(uuid4())), self.line()])
        rows = self.req('determination/batch', 'POST', payload)['items']
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0]['base_price']['price'], '0')
        self.assertEqual((rows[1]['status'], rows[1]['code']), ('UNRESOLVED', 'INVALID_ITEM_UOM'))
        self.assertEqual(rows[2], single)
        for count in (0, 101):
            self.req('determination/batch', 'POST', dict(common, lines=[self.line()] * count), 400)
        self.assertEqual(len(self.req('determination/batch', 'POST', dict(common, lines=[self.line()] * 100))['items']), 100)

    def test_direction_eligibility_and_errors(self):
        for changes, code in ((dict(direction='PURCHASE'), 'BUSINESS_PARTNER_NOT_ELIGIBLE'),
                              (dict(item_id=str(uuid4())), 'INVALID_PRICING_CONTEXT'),
                              (dict(unit_of_measure_id=str(uuid4())), 'INVALID_ITEM_UOM'),
                              (dict(currency_code='USD'), 'PRICE_LIST_NOT_RESOLVED')):
            with self.subTest(changes=changes):
                result = self.determine(status=422, **changes)
                self.assertEqual((result['status'], result['code']), ('UNRESOLVED', code))
        for changes in (dict(pricing_date=None), dict(quantity='0'), dict(quantity=5), dict(quantity='1e1'),
                        dict(price_list_id=self.list['id']), dict(company_id=' '+self.company['id'])):
            self.determine(status=400, **changes)
        self.determine(status=403, tenant_id=str(uuid4()))
        self.assertEqual(self.root.request(self.scope('/api/pricing/determination'), 'POST', self.request_body(), csrf=False)[0], 400)
        self.fixture.sql(f"UPDATE masterdata.company_business_partner_role SET status='BLOCKED' WHERE company_business_partner_id='{self.link}'")
        self.assertEqual(self.determine(status=422)['code'], 'BUSINESS_PARTNER_NOT_ELIGIBLE')

    def test_permission_and_company_must_come_from_same_role(self):
        client, executor, credentials = self.actor(['pricing.determination.execute'])
        _, simulator, _ = self.actor(['pricing.determination.simulate', 'pricing.determination.trace'])
        self.assign_companies(executor, [self.company])
        self.assign_companies(simulator, [self.sister])
        user = self.fixture.sql(f"SELECT id FROM foundation.\"user\" WHERE tenant_id='{self.tenant_id}' AND username='{credentials['username']}'").stdout.strip()
        status, _ = self.root.request(self.scope(f'/api/links/user-roles/{user}'), 'PUT', {'ids':[executor['id'], simulator['id']]})
        self.assertEqual(status, 204)
        self.determine(client=client)
        self.determine(client=client, status=403, include_trace=True)
        self.determine('/simulate', client=client, status=403)
        self.determine(client=client, status=403, company_id=self.sister['id'])
        self.req('determination/lookups', client=client, status=403, kind='items', companyId=self.company['id'], direction='SALE')
        self.assign_companies(simulator, [self.company])
        self.assign_companies(executor, [])
        self.determine(client=client, status=403)
        trace = self.determine('/simulate', client=client, include_trace=True)['trace']
        self.assertTrue(trace)
        self.assertTrue(all(set(entry) <= {'stage', 'code', 'reference'} for entry in trace))
        self.req('price-lists', client=client, status=403)
        self.req('determination/lookups', client=client, status=403, kind='companies', tenantId=str(uuid4()))
        self.assign_companies(simulator, [])
        self.determine('/simulate', client=client, status=403)

    def test_lookup_uses_live_catalog_and_partner_eligibility(self):
        path = 'determination/lookups'
        scope = dict(companyId=self.company['id'], direction='SALE')
        self.assertEqual(self.req(path, kind='items', search='alt-987-p', **scope)['items'][0]['id'], self.article)
        self.assertEqual(self.req(path, kind='partners', search='P5-BP', **scope)['items'][0]['id'], self.partner)
        self.assertEqual(self.req(path, kind='partners', companyId=self.company['id'], direction='PURCHASE')['total'], 0)
        self.assertEqual(self.req(path, kind='units', itemId=self.article, **scope)['items'][0]['id'], self.unit)
        self.assertEqual(self.req(path, kind='currencies', search='EUR', **scope)['items'][0]['id'], 'EUR')
        companies = self.req(path, kind='companies')['items']
        self.assertEqual({row['id'] for row in companies}, {self.company['id'], self.sister['id']})
        self.req(path, kind='items', **scope, status=400, unknown='1')
        self.req(path, kind='units', **scope, status=400)

    def test_published_policy_matches_the_actual_fallback_list(self):
        alternative = self.command(self.create(code='DIRECT'), 'activate')
        assignment = self.req('price-list-assignments', 'POST', dict(company_id=self.company['id'],
            code='DIRECT', name='Direct', price_list_id=alternative['id'], business_partner_id=self.partner,
            priority=1, fallback_allowed=True, valid_from=self.period(-1)['valid_from']), 201)
        self.req(f"price-list-assignments/{assignment['id']}/publish", 'POST', {'expectedVersion': assignment['version']})
        policy = self.req('policies', 'POST', dict(company_id=self.company['id'], code='P5', name='Policy', direction='SALE'), 201)
        route = f"policies/{policy['id']}"
        group = self.req(route+'/groups', 'POST', dict(code='TRADE', name='Trade', sequence=10,
            selection_strategy='EXCLUSIVE', calculation_base='RUNNING_PRICE'), 201)
        self.req(route+'/activate', 'POST', {'expected_version': policy['version']})
        for label, target in (('WIN', self.list), ('WRONG-LIST', alternative)):
            condition = self.req(route+'/conditions', 'POST', dict(code=label, name=label, pricing_condition_group_id=group['id'],
                initial_version=dict(condition_type='DISCOUNT', calculation_type='PERCENTAGE', value='13.000001', priority=100,
                    valid_from=self.period(-1)['valid_from'], valid_to=None, criteria=[{'price_list_id': target['id']}])), 201)
            version_path = route+f"/conditions/{condition['id']}/versions"
            version, = self.req(version_path)['items']
            self.req(version_path+f"/{version['id']}/publish", 'POST', {'expected_version': condition['version']})
        policy_assignment = self.req('policy-assignments', 'POST', dict(company_id=self.company['id'], code='P5', name='Policy',
            direction='SALE', assignment_mode='APPLY_POLICY', pricing_policy_id=policy['id'], priority=1,
            valid_from=self.period(-1)['valid_from']), 201)
        self.req(f"policy-assignments/{policy_assignment['id']}/publish", 'POST', {'expectedVersion': policy_assignment['version']})

        def audit_count():
            return self.fixture.sql(f"SELECT count(*) FROM foundation.audit_event WHERE tenant_id='{self.tenant_id}'").stdout.strip()

        before = audit_count()
        actual = self.determine('/simulate', include_trace=True)
        self.assertEqual(actual['base_price']['price_list_id'], self.list['id'])
        self.assertEqual((actual['pricing_policy']['policy_id'], actual['pricing_policy']['assignment_id']),
                         (policy['id'], policy_assignment['id']))
        condition, = actual['resolved_conditions']
        self.assertEqual((condition['condition_code'], condition['value'], condition['calculation_base']), ('WIN', '13.000001', 'RUNNING_PRICE'))
        self.assertTrue(condition['matched_criteria_id'])
        self.assertIn('FALLBACK_ALLOWED', {event['code'] for event in actual['trace']})
        self.assertEqual(audit_count(), before)

    def test_batch_keeps_one_snapshot_during_concurrent_default_change(self):
        # La policy e il lock esistono soltanto nel DB effimero: il reader si ferma
        # dopo avere iniziato la lettura del vecchio prezzo, senza fermare il writer.
        key = 50794051
        self.fixture.sql(f"""
            CREATE FUNCTION pricing.fixture_tier_barrier() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
            BEGIN PERFORM pg_advisory_xact_lock_shared({key}); RETURN true; END $$;
            ALTER TABLE pricing.price_list_item_tiers ENABLE ROW LEVEL SECURITY;
            CREATE POLICY fixture_tier_barrier ON pricing.price_list_item_tiers FOR SELECT TO enginia360_app
                USING (pricing.fixture_tier_barrier());
        """)
        old = self.list['id']
        empty = self.command(self.create(code='EMPTY'), 'activate')['id']
        common = {k: v for k, v in self.request_body().items() if k not in self.line()}
        payload = dict(common, lines=[self.line(quantity='0.5'), self.line()])
        try:
            with subprocess.Popen(['docker', 'exec', '-i', self.fixture.DB, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                                   '-U', 'postgres', '-d', 'enginia360'], stdin=subprocess.PIPE, text=True) as holder:
                try:
                    holder.stdin.write(f'BEGIN; SELECT pg_advisory_xact_lock({key});\n')
                    holder.stdin.flush()
                    self.wait_for_advisory(key, held=True)
                    with ThreadPoolExecutor(1) as pool:
                        response = pool.submit(self.req, 'determination/batch', 'POST', payload)
                        try:
                            self.wait_for_advisory(key, held=False)
                            self.fixture.sql(f"""
                                UPDATE pricing.company_pricing_settings SET default_sale_price_list_id='{empty}',version=version+1
                                WHERE tenant_id='{self.tenant_id}' AND company_id='{self.company['id']}';
                            """)
                            self.assertFalse(response.done())
                        finally:
                            holder.stdin.write('COMMIT;\n\\q\n')
                            holder.stdin.flush()
                        self.assertEqual([row['base_price']['price_list_id'] for row in response.result()['items']], [old, old])
                finally:
                    holder.stdin.close()
                    self.assertEqual(holder.wait(timeout=5), 0)
            self.assertEqual([row['code'] for row in self.req('determination/batch', 'POST', payload)['items']],
                             ['BASE_PRICE_NOT_FOUND', 'BASE_PRICE_NOT_FOUND'])
        finally:
            self.fixture.sql("""
                DROP POLICY fixture_tier_barrier ON pricing.price_list_item_tiers;
                ALTER TABLE pricing.price_list_item_tiers DISABLE ROW LEVEL SECURITY;
                DROP FUNCTION pricing.fixture_tier_barrier();
            """)

    def wait_for_advisory(self, key, *, held):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            result = self.fixture.sql(f"SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=0 "
                                      f"AND objid={key} AND granted IS {'TRUE' if held else 'FALSE'})")
            if result.stdout.strip() == 't':
                return
            time.sleep(0.05)
        self.fail(f"Nessun lock advisory {'acquisito' if held else 'in attesa'} per la barriera di lettura")


def suite(root, credentials, fixture, state):
    cls = PricingDeterminationHttp
    cls.root, cls.credentials, cls.fixture, cls.state = root, credentials, fixture, state
    return unittest.TestSuite(cls(name) for name in sorted(vars(cls)) if name.startswith('test_'))
