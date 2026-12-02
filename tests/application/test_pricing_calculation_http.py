"""Pricing Fase 6: calcolo readonly, scope aziendale e snapshot distaccato."""
from decimal import Decimal
from unittest import TestSuite, defaultTestLoader
from uuid import uuid4

import test_pricing_determination_http as determination
import test_tax_calculation_http as fiscal


class PricingCalculationHttp(determination.PricingDeterminationHttp):
    def calculate(self, suffix='/commercial', status=200, client=None, **fields):
        return self.req('calculation' + suffix, 'POST', {'pricing': self.request_body()} | fields, status, client)

    def test_commercial_price_and_detached_snapshot(self):
        result = self.calculate()
        commercial = result['commercial']
        self.assertEqual(result['status'], 'CALCULATED')
        self.assertEqual(commercial['commercial_amount'], '3.56')
        self.assertEqual(Decimal(commercial['base_unit_price']), Decimal('0.351235'))
        self.assertEqual(result['snapshot']['schema_version'], 1)
        self.assertEqual(result['snapshot']['determination']['base_price']['price_list_id'], self.list['id'])
        self.assertIsNone(result['tax'])
        self.assertEqual(self.determine()['base_price'], result['determination']['base_price'])
        brand = uuid4()
        self.fixture.sql(f"""
            INSERT INTO masterdata.catalog_brand(id,tenant_id,code,name)
            VALUES('{brand}','{self.tenant_id}','P6-BRAND','Produttore');
            UPDATE masterdata.catalog_item SET brand_id='{brand}', commercial_category_code='061', version=version+1
            WHERE tenant_id='{self.tenant_id}' AND id='{self.article}';
        """)
        self.assertNotEqual(self.calculate()['snapshot']['item_context']['commercial_category_code'],
                            result['snapshot']['item_context']['commercial_category_code'])

    def test_batch_uses_input_order_and_reports_invalid_line(self):
        common = {key: value for key, value in self.request_body().items() if key not in self.line()}
        batch = self.calculate('/batch', pricing=dict(common, lines=[self.line(quantity='0.5'), self.line()]))
        self.assertEqual([row['commercial']['commercial_amount'] for row in batch['items']], ['0.00', '3.56'])
        problem = self.calculate('/batch', status=422, pricing=dict(common, lines=[self.line(), self.line(unit_of_measure_id=str(uuid4()))]))
        self.assertEqual((problem['code'], problem['line_index']), ('INVALID_ITEM_UOM', 1))

    def test_simulation_and_breakdown_have_independent_company_scope(self):
        client, simulator, _ = self.actor(['pricing.determination.simulate', 'pricing.calculation.simulate'])
        self.assign_companies(simulator, [self.company])
        response = self.calculate('/simulate', client=client)
        self.assertIsNone(response['snapshot'])
        self.assertNotIn('applied_conditions', response['commercial'])
        self.assertEqual(response['determination']['resolved_conditions'], [])
        self.calculate(status=403, client=client)
        self.calculate('/simulate', status=403, client=client, pricing=self.request_body(company_id=self.sister['id']))

    def test_full_calculation_rejects_missing_or_foreign_tax_context(self):
        self.calculate('', status=400)
        self.calculate('', status=400, tax_context={'company_id': str(uuid4()), 'tax_type_id': str(uuid4()),
                                                   'tax_date': self.today.isoformat()})

    def test_net_gross_and_zero_use_real_tax_calculation(self):
        tax = fiscal.TaxCalculationHttp()
        tax.root, tax.fixture = self.root, self.fixture
        tax.setUp()
        facts = tax.core()
        self.tenant_id, self.company = tax.tenant_id, tax.company
        self.partner, self.article = facts['business_partner_id'], facts['item_id']
        self.unit = tax.items['GOOD']['base_uom_id']
        self.settings = f"companies/{self.company['id']}/settings"
        link = uuid4()
        self.fixture.sql(f"""
            INSERT INTO masterdata.company_business_partner(id,tenant_id,company_id,business_partner_id)
            VALUES('{link}','{self.tenant_id}','{self.company['id']}','{self.partner}');
            INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
            VALUES('{self.tenant_id}','{link}','CUSTOMER');
            INSERT INTO masterdata.catalog_item_company(tenant_id,company_id,item_id,is_sellable,is_purchasable,track_stock)
            VALUES('{self.tenant_id}','{self.company['id']}','{self.article}',true,false,false);
        """)
        for revision, (basis, price, expected) in enumerate([
            ('NET', '100', ('100.00', '22.00', '122.00')),
            ('GROSS', '122', ('100.00', '22.00', '122.00')),
            ('NET', '0', ('0.00', '0.00', '0.00')),
        ]):
            with self.subTest(basis=basis, price=price):
                price_list = self.command(self.create(code=f'F6-{revision}', price_basis=basis), 'activate')
                self.set_defaults(revision, sale=price_list['id'])
                self.route = f"price-lists/{price_list['id']}/items"
                self.mutate(self.add_item(self.period(-1, tiers=[{'minimum_quantity':'0','price':price,'price_quantity':'1'}])), 'publish')
                result = self.calculate('', pricing=self.request_body(quantity='1'), tax_context=facts)
                line, = result['tax']['lines']
                self.assertEqual((line['taxableAmount'], line['taxAmount'], line['grossAmount']), expected)
                self.assertEqual(result['snapshot']['tax']['tax_code_version_id'], line['taxCodeVersionId'])


def suite(root, credentials, fixture, state):
    cls = PricingCalculationHttp
    cls.root, cls.credentials, cls.fixture, cls.state = root, credentials, fixture, state
    return TestSuite(cls(name) for name in defaultTestLoader.getTestCaseNames(cls) if name in cls.__dict__)
