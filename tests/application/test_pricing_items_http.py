"""Contratto HTTP della Fase 2; usa esclusivamente la fixture Pricing isolata."""
from datetime import date, timedelta
import os
from urllib.parse import urlsplit
from uuid import uuid4

import test_pricing_http as foundation


class PricingItemsHttp(foundation.PricingHttp):
    def setUp(self):
        super().setUp()
        self.list = self.create()
        self.route = f"price-lists/{self.list['id']}/items"
        self.today = date.fromisoformat(self.fixture.sql("SELECT (now() AT TIME ZONE 'UTC')::date").stdout.strip())
        self.article, self.unit = self.catalog_article()

    def catalog_article(self):
        tenant, company = self.tenant_id, self.company['id']
        article, category = str(uuid4()), str(uuid4())
        unit = self.fixture.sql(f"SELECT id FROM masterdata.catalog_unit_of_measure WHERE tenant_id='{tenant}' AND dimension='COUNT' AND is_base").stdout.strip()
        kind = self.fixture.sql(f"SELECT id FROM masterdata.catalog_item_type WHERE tenant_id='{tenant}' AND kind='GOOD' ORDER BY id LIMIT 1").stdout.strip()
        self.assertTrue(unit and kind)
        self.fixture.sql(f"""
            BEGIN;
            INSERT INTO masterdata.catalog_category(id,tenant_id,code,name) VALUES ('{category}','{tenant}','PRICING','Pricing');
            INSERT INTO masterdata.catalog_item(id,tenant_id,code,name,item_type_id,category_id,base_uom_id,status,activated_at)
                VALUES ('{article}','{tenant}','PRICEITEM','Articolo di prova','{kind}','{category}','{unit}','ACTIVE',now());
            INSERT INTO masterdata.catalog_item_company(tenant_id,company_id,item_id,is_sellable,is_purchasable,track_stock)
                VALUES ('{tenant}','{company}','{article}',true,false,false);
            INSERT INTO masterdata.catalog_item_identifier(tenant_id,item_id,identifier_type,value,normalized_value)
                VALUES ('{tenant}','{article}','OEM','Alt-987-P','ALT-987-P');
            COMMIT;""")
        return article, unit

    def period(self, first, last=None, tiers=None):
        day = lambda days: (self.today + timedelta(days=days)).isoformat()
        return {'valid_from': day(first), 'valid_to': day(last) if last is not None else None,
                'tiers': tiers if tiers is not None else [{'minimum_quantity':'0','price':'0','price_quantity':'1'},
                   {'minimum_quantity':'10.125001','price':'35.123456','price_quantity':'100'}]}

    def add_item(self, initial=None):
        values = {'item_id':self.article, 'unit_of_measure_id':self.unit}
        if initial is not None:
            values['initial_version'] = initial
        return self.req(self.route, 'POST', values, 201)

    def mutate(self, state, action, status=200, **values):
        return self.req(f"{self.route}/{state['item']['id']}/versions/{state['version']['id']}/{action}",
                        'POST', {'expectedVersion':state['item']['version'], **values}, status)

    def test_price_items_timeline_and_exact_tiers(self):
        created = self.add_item(self.period(-2))
        item = created['item']['id']
        version = created['version']['id']
        self.assertEqual(created['version']['status'],'DRAFT')
        self.assertIsNone(self.req(f'{self.route}/{item}/at-date', date=self.today.isoformat())['version'])
        published = self.mutate(created,'publish')
        self.assertEqual(published['version']['status'],'PUBLISHED')
        actual = self.req(f'{self.route}/{item}/at-date', date=self.today.isoformat())['version']
        self.assertEqual(actual['id'],version)
        self.assertEqual(actual['tiers'][1]['price'],'35.123456')
        page = self.req(self.route, date=self.today.isoformat())
        self.assertEqual(page['total'],1)
        self.assertEqual(page['items'][0]['base_price'],'0')
        self.assertEqual(page['items'][0]['tier_count'],2)
        future = self.req(f'{self.route}/{item}/versions','POST',{'expectedVersion':published['item']['version'],**self.period(1)},201)
        self.mutate(future,'publish',409)
        bound = (self.today+timedelta(days=1)).isoformat()
        closed = self.mutate({'item':future['item'],'version':published['version']},'close',valid_to=bound)
        final = self.mutate({'item':closed['item'],'version':future['version']},'publish')
        self.assertEqual(self.req(f'{self.route}/{item}/at-date', date=bound)['version']['id'], final['version']['id'])
        self.req(f'{self.route}/{item}','DELETE',status=409,expectedVersion=final['item']['version'])
        self.assertGreaterEqual(self.req(self.route+'/audit')['total'],5)
        self.assertEqual(self.req(f"price-lists/{self.list['id']}")['version'],self.list['version'])

    def test_price_items_company_gate_and_bad_scale(self):
        client, role, _ = self.actor(['pricing.price_list_items.read'])
        self.assign_companies(role,[self.company])
        self.assertEqual(self.req(self.route,client=client)['total'],0)
        self.req(self.route,'POST',{'item_id':self.article,'unit_of_measure_id':self.unit},403,client)
        self.assign_companies(role,[])
        self.req(self.route,status=403,client=client)
        invalid = self.period(1,tiers=[{'minimum_quantity':'0','price':'0.0000001','price_quantity':'1'}])
        self.req(self.route,'POST',{'item_id':self.article,'unit_of_measure_id':self.unit,'initial_version':invalid},400)
        self.assertEqual(self.req(self.route)['total'],0)

    def test_price_items_identifier_search(self):
        result = self.req(self.route+'/options',search='alt-987-p')
        self.assertEqual([row['id'] for row in result['items']],[self.article])
        self.add_item(self.period(1))
        result = self.req(self.route,search='ALT-987-P')
        self.assertEqual([row['item_id'] for row in result['items']],[self.article])

    def test_price_items_audit_snapshots_survive_rename_and_removal(self):
        created = self.add_item(self.period(1))
        item, version = created['item'], created['version']
        client, role, credentials = self.actor(['pricing.price_list_items.read', 'pricing.price_list_items.update'])
        self.assign_companies(role, [self.company])
        changed = self.req(f"{self.route}/{item['id']}/versions/{version['id']}/tiers", 'PUT',
                           {'expectedVersion': item['version'], 'tiers': self.period(1)['tiers']}, client=client)
        self.fixture.sql(f"""
            UPDATE foundation."user" SET first_name='Nome nuovo',last_name='Cognome nuovo'
            WHERE tenant_id='{self.tenant_id}' AND username='{credentials['username']}';
            UPDATE masterdata.catalog_item SET name='Nuovo nome articolo'
            WHERE tenant_id='{self.tenant_id}' AND id='{self.article}';
        """)
        self.req(f"{self.route}/{item['id']}", 'DELETE', status=204, expectedVersion=changed['item']['version'])
        self.req(f"{self.route}/{item['id']}", status=404)

        page = self.req(self.route+'/audit', client=client, pageSize=2)
        self.assertEqual((page['total'], page['page'], page['pageSize']), (3, 1, 2))
        deleted, edited = page['items']
        initial, = self.req(self.route+'/audit', client=client, page=2, pageSize=2)['items']
        for event, action, author, article_name in (
            (initial, 'create', 'Amministratore Prova', 'Articolo di prova'),
            (edited, 'replace_tiers', 'Prova Fiscalità', 'Articolo di prova'),
            (deleted, 'delete', 'Amministratore Prova', 'Nuovo nome articolo'),
        ):
            self.assertEqual((event['action'], event['price_list_item_id']), (action, item['id']))
            self.assertEqual((event['actor_name'], event['item_code'], event['item_name']),
                             (author, 'PRICEITEM', article_name))
        self.assertEqual(edited['details']['before']['id'], version['id'])
        self.assertEqual(edited['details']['after']['tiers'], changed['version']['tiers'])
        self.assertEqual(edited['changes'], [])
        deleted_versions, = [c for c in deleted['changes'] if c['field'] == 'versions']
        self.assertIsNone(deleted_versions['after'])
        self.assertEqual(deleted_versions['before'][0]['tiers'], version['tiers'])

    def test_price_items_audit_reads_legacy_snapshots_within_scope(self):
        list_id = self.list['id']
        other = self.create(company_id=self.sister['id'])
        legacy_id, unresolved_id = uuid4(), uuid4()
        self.fixture.sql(f"""
            INSERT INTO pricing.price_list_item_audit_events
                (tenant_id,price_list_id,price_list_item_id,actor_id,action,details,created_at)
            SELECT '{self.tenant_id}',e.list_id,e.item_id,u.id,e.action,e.details,e.logged_at
            FROM foundation."user" u CROSS JOIN (VALUES
                ('{list_id}'::uuid,'{legacy_id}'::uuid,'create',
                    '{{"item": {{"id":"{legacy_id}","item_code":"OLD","item_name":"Articolo rimosso"}}}}'::jsonb, '2020-01-01'::timestamptz),
                ('{list_id}','{legacy_id}','update','{{"after":{{"status":"DRAFT"}}}}', '2020-01-02'),
                ('{list_id}','{unresolved_id}','update','{{}}', '2020-01-03'),
                ('{other['id']}','{unresolved_id}','create',
                    '{{"item": {{"id":"{unresolved_id}","item_code":"OTHER","item_name":"Altra azienda"}}}}', '2020-01-01')
            ) e(list_id,item_id,action,details,logged_at) WHERE u.is_super_admin AND u.tenant_id IS NULL;
        """)
        reader, role, _ = self.actor(['pricing.price_list_items.read'])
        self.assign_companies(role, [self.company])
        page = self.req(self.route+'/audit', client=reader)
        self.assertEqual(page['total'], 3)
        unknown, updated, created = page['items']
        for event in (updated, created):
            self.assertEqual((event['actor_name'], event['item_code'], event['item_name']),
                             ('Amministratore Prova', 'OLD', 'Articolo rimosso'))
        self.assertIsNone(unknown['item_code'])
        self.assertIsNone(unknown['item_name'])
        self.assertIsNone(unknown['changes'])
        self.req(f"price-lists/{other['id']}/items/audit", status=403, client=reader)
        self.assign_companies(role, [])
        self.req(self.route+'/audit', status=403, client=reader)

    def test_price_items_browser(self):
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
            chrome = os.environ.get('ENGINIA360_CHROMIUM','/root/.hermes/tools/chromium-1208/chrome-linux64/chrome')
            browser = playwright.chromium.launch(executable_path=chrome, headless=True, args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            try:
                context.route(self.fixture.ORIGIN + '/**', forward)
                self.page, self.case = context.new_page(), self
                self.page.set_default_timeout(15000)
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                self.page.get_by_role('button', name='Listini', exact=True).click()
                self.page.locator('#pricing-filter-status').click()
                self.page.get_by_role('option', name=self.messages['pricing']['DRAFT'], exact=True).click()
                self.page.get_by_role('button', name=f"{self.messages['app']['edit']} STD", exact=True).click()
                self.page.locator('#price-name').fill('Bozza generale da conservare')
                self.page.get_by_role('tab', name='Articoli', exact=True).click()
                labels = self.messages['pricingItems']
                self.page.get_by_role('button', name=labels['create'], exact=True).click()
                expect(self.page.locator('#pricing-item-initial')).to_have_count(0)
                search = self.page.get_by_role('combobox', name=labels['searchItems'], exact=True)
                expect(search).to_have_attribute('aria-expanded', 'false')
                search.fill('alt-987-p')
                option = self.page.get_by_role('option', name='PRICEITEM · Articolo di prova', exact=True)
                expect(option).to_be_visible()
                for viewport in ({'width': 1440, 'height': 1000}, {'width': 390, 'height': 844}):
                    self.page.set_viewport_size(viewport)
                    geometry = self.page.evaluate('''() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
                      const field = document.querySelector('#pricing-item-option-search [data-slot="command-input-wrapper"]');
                      const list = document.getElementById(field.querySelector('input').getAttribute('aria-controls'));
                      const popup = list.closest('[data-radix-popper-content-wrapper]').firstElementChild;
                      const option = list.querySelector('[role="option"]');
                      const rect = element => { const {left, width} = element.getBoundingClientRect(); return {left, width}; };
                      resolve({field: rect(field), popup: rect(popup), list: rect(list), option: rect(option)});
                    })))''')
                    with self.subTest(viewport=viewport):
                        self.assertAlmostEqual(geometry['popup']['width'], geometry['field']['width'], delta=1, msg=geometry)
                        self.assertAlmostEqual(geometry['popup']['left'], geometry['field']['left'], delta=1, msg=geometry)
                        self.assertAlmostEqual(geometry['option']['width'], geometry['list']['width'], delta=1, msg=geometry)
                self.page.set_viewport_size({'width': 1440, 'height': 1000})
                expect(search).to_have_attribute('aria-expanded', 'true')
                search.press('ArrowDown')
                search.press('Enter')
                dialog = self.page.get_by_role('dialog', name=labels['create'])
                expect(search).to_have_value('PRICEITEM · Articolo di prova')
                expect(search).to_have_attribute('aria-expanded', 'false')
                expect(dialog.get_by_text('PRICEITEM · Articolo di prova', exact=True)).to_have_count(0)
                for field in ('minimum_quantity', 'price_quantity'):
                    header = dialog.get_by_role('columnheader', name=labels[field], exact=False)
                    help_button = header.get_by_role('button', name=f"Informazioni: {labels[field]}", exact=True)
                    help_button.hover()
                    expect(self.page.get_by_role('tooltip')).to_have_text(labels[f'{field}_help'])
                    expect(dialog).to_be_visible()
                    self.page.mouse.move(5, 5)
                    expect(self.page.get_by_role('tooltip')).to_have_count(0)
                    help_button.focus()
                    expect(self.page.get_by_role('tooltip')).to_have_text(labels[f'{field}_help'])
                    dialog.locator('#pricing-version-from').focus()
                    expect(self.page.get_by_role('tooltip')).to_have_count(0)
                self.assertEqual(self.req(self.route)['total'], 0)
                self.page.locator('#pricing-version-from').fill(self.period(1)['valid_from'])
                through = self.period(2)['valid_from']
                self.page.locator('#pricing-version-through').fill(through)
                self.page.get_by_role('textbox',name=f"{labels['price']} 1",exact=True).fill('0,125001')
                dialog.get_by_role('button', name=labels['addTier'], exact=True).click()
                dialog.get_by_role('textbox', name=f"{labels['minimum_quantity']} 2", exact=True).fill('5')
                dialog.get_by_role('textbox', name=f"{labels['price']} 2", exact=True).fill('0,10')
                self.page.reload(wait_until='networkidle')
                expect(self.page.locator('#pricing-version-through')).to_have_value(through)
                expect(search).to_have_value('PRICEITEM · Articolo di prova')
                self.assertEqual(self.req(self.route)['total'],0)
                with self.page.expect_response(lambda res: res.request.method == 'POST' and urlsplit(res.url).path.endswith('/items')) as response:
                    self.page.get_by_role('dialog',name=labels['create']).get_by_role('button',name=self.messages['app']['save'],exact=True).click()
                    self.page.get_by_role('alertdialog').get_by_role('button',name=self.messages['publishOnSave']['draft'],exact=True).click()
                self.assertEqual(response.value.status,201,response.value.text())
                result = response.value.json()
                self.assertEqual(result['version']['valid_to'], self.period(3)['valid_from'])
                self.assertEqual(result['version']['tiers'][0]['price'],'0.125001')
                self.assertEqual(self.req(self.route)['total'],1)
                detail = self.page.locator('[data-pricing-item-detail]')
                expect(detail).to_have_role('dialog')
                expect(detail.get_by_text(labels['history'], exact=True)).to_be_visible()
                numeric = detail.locator('th[data-kind="number"], td[data-kind="number"]')
                expect(numeric).to_have_count(9)
                actions = detail.locator('tbody td[data-kind="actions"]')
                expect(actions).to_have_count(1)
                expect(actions).to_have_attribute('rowspan', '2')
                expect(actions.locator('button svg')).to_have_count(4)
                for action in ('edit', 'clone', 'publish', 'cancel'):
                    button = actions.get_by_role('button', name=labels[action], exact=True)
                    expect(button).to_have_attribute('title', labels[action])
                    expect(button).to_have_text('')
                for cell in numeric.all():
                    self.assertEqual(cell.evaluate('element => getComputedStyle(element).textAlign'), 'right')
                self.page.reload(wait_until='networkidle')
                expect(detail.get_by_text(labels['history'], exact=True)).to_be_visible()
                actions.get_by_role('button', name=labels['edit'], exact=True).click()
                expect(self.page.get_by_role('dialog', name=labels['edit'], exact=True)).to_be_visible()
                self.page.get_by_role('button', name=self.messages['app']['cancel'], exact=True).click()
                expect(detail.get_by_text(labels['history'], exact=True)).to_be_visible()
                detail.get_by_role('button', name=self.messages['app']['close'], exact=True).click()
                expect(detail).to_have_count(0)
                row_details = self.page.get_by_role('button', name=f"{self.messages['app']['details']} PRICEITEM · Articolo di prova · PZ", exact=True)
                row_details.click()
                expect(detail.get_by_text(labels['history'], exact=True)).to_be_visible()
                self.page.keyboard.press('Escape')
                expect(detail).to_have_count(0)
                self.page.get_by_role('tab',name='Audit',exact=True).click()
                expect(self.page.locator('[data-pricing-items=audit]')).to_be_visible()
                expect(self.page.locator('[data-pricing-items=audit]').get_by_text('PRICEITEM · Articolo di prova', exact=True).first).to_be_visible()
                self.page.get_by_role('tab',name='Generale',exact=True).click()
                expect(self.page.locator('#price-name')).to_have_value('Bozza generale da conservare')
                self.assertEqual(self.req(f"price-lists/{self.list['id']}")['name'],self.list['name'])
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()


def suite(root, credentials, fixture, state):
    PricingItemsHttp.root, PricingItemsHttp.credentials = root, credentials
    PricingItemsHttp.fixture, PricingItemsHttp.state = fixture, state
    import unittest
    return unittest.TestSuite(PricingItemsHttp(name) for name in unittest.defaultTestLoader.getTestCaseNames(PricingItemsHttp) if name.startswith('test_price_items_'))
