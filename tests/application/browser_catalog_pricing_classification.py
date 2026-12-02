"""Collaudo Chromium della classificazione dal dettaglio articolo su fixture isolata."""
import os
from urllib.parse import urlencode, urlsplit
import unittest
from uuid import uuid4

import test_pricing_items_http as pricing


class CatalogPricingBrowser(pricing.PricingItemsHttp):
    def test_commercial_codes_save_with_item_identity(self):
        if not self.state.get('webPort'):
            self.skipTest('Fornire --frontend-image per la verifica Chromium')
        from playwright.sync_api import expect, sync_playwright
        from browser_tax_proof import TaxBrowser

        brand = str(uuid4())
        self.fixture.sql(f"""
            INSERT INTO masterdata.catalog_brand (id,tenant_id,code,name)
            VALUES ('{brand}','{self.tenant_id}','SCANIA','Scania');
            UPDATE masterdata.catalog_item SET brand_id='{brand}',version=version+1
            WHERE tenant_id='{self.tenant_id}' AND id='{self.article}';""")
        endpoint = f'/api/catalog/items/{self.article}'
        scoped = endpoint + '?' + urlencode({'tenantId': self.tenant_id})
        mutations = []

        def forward(route):
            request = route.request
            url = urlsplit(request.url)
            self.assertEqual(url.netloc, urlsplit(self.fixture.ORIGIN).netloc)
            port = self.state['apiPort' if url.path.startswith('/api/') else 'webPort']
            if request.method not in ('GET', 'HEAD') and url.path.startswith('/api/catalog/'):
                mutations.append((request.method, url.path))
            response = route.fetch(url=f'http://127.0.0.1:{port}' + url.path + ('?' + url.query if url.query else ''),
                                   headers={**request.all_headers(), 'host': url.netloc},
                                   max_retries=2 if request.method == 'GET' else 0)
            route.fulfill(response=response)

        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM', '/root/.hermes/tools/chromium-1208/chrome-linux64/chrome'), headless=True, args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            try:
                context.route(self.fixture.ORIGIN + '/**', forward)
                self.page, self.case = context.new_page(), self
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name=self.messages['resources']['catalog'], exact=True).click()
                self.page.get_by_role('button', name=self.messages['resources']['catalog-items'], exact=True).click()
                row = self.page.locator('#catalog-item-table').get_by_role('row').filter(has_text='PRICEITEM')
                row.get_by_role('button', name=self.messages['app']['edit'] + ' Articolo di prova', exact=True).click()
                dialog = self.page.get_by_test_id('catalog-item-editor')
                dialog.locator('#item-name').fill('Ricambio classificato')
                category = dialog.get_by_role('textbox', name='Categoria commerciale', exact=True)
                family = dialog.get_by_role('textbox', name='Famiglia commerciale', exact=True)
                category.fill(' 056 ')
                family.fill(' f01 ')
                self.page.reload(wait_until='networkidle')
                self.assertEqual(category.input_value().strip(), '056')
                self.assertEqual(family.input_value().strip(), 'f01')
                expect(dialog.locator('#item-name')).to_have_value('Ricambio classificato')
                self.assertEqual(mutations, [])
                status, before = self.root.request(scoped)
                self.assertEqual(status, 200)
                self.assertIsNone(before['commercial_category_code'])
                save = dialog.locator('#item-save')
                with self.page.expect_response(lambda r: r.request.method == 'PUT' and urlsplit(r.url).path == endpoint) as write:
                    save.click()
                self.assertEqual(write.value.status, 200, write.value.text())
                expect(dialog).to_have_count(0)
                status, saved = self.root.request(scoped)
                self.assertEqual(status, 200)
                self.assertEqual((saved['name'], saved['commercial_category_code'], saved['commercial_family_code'], saved['version']),
                                 ('Ricambio classificato', '056', 'f01', before['version'] + 1))
                self.assertEqual(mutations, [('PUT', endpoint)])
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()
