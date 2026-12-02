"""Exercise generic list status filtering against an isolated API and PostgreSQL."""
import argparse
from types import SimpleNamespace
import unittest
from uuid import uuid4

import run_business_partner_proof as fixture
from tax_helpers import install_transport, login_root


class CrudStatusHttp(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root, _ = login_root()

    def listing(self, path, status, expected, total):
        code, result = self.root.request(f'{path}&status={status}')
        self.assertEqual(code, 200, result)
        self.assertEqual(result['total'], total, result)
        self.assertEqual([row['id'] for row in result['items']], expected)

    def test_company_status_combines_scope_search_and_paging(self):
        def create(path, body):
            code, row = self.root.request(path, 'POST', body)
            self.assertEqual(code, 201, row)
            return row['id']

        tenant, other = (create('/api/data/tenants', {'name': name, 'code': name + uuid4().hex[:8]}) for name in ('qa1', 'qa2'))
        path = f'/api/data/companies?tenantId={tenant}'
        inactive = create(path, {'name': 'Target inactive', 'is_enabled': False})
        active = create(path, {'name': 'Target active'})
        create(path, {'name': 'Other name'})
        create(f'/api/data/companies?tenantId={other}', {'name': 'Target other tenant'})
        page = path + '&search=Target&pageSize=1'
        self.listing(page, 'ACTIVE', [active], 1)
        self.listing(page, 'INACTIVE', [inactive], 1)
        self.listing(page + '&page=2', 'ALL', [active], 2)
        self.assertEqual(self.root.request(page)[1]['total'], 2)

    def test_geography_filters_before_paging_without_changing_country_lookup(self):
        code, country = self.root.request('/api/data/countries?search=GB')
        self.assertEqual(code, 200, country)
        country_id = next(row['id'] for row in country['items'] if row['iso_code'] == 'GB')
        code, result = self.root.request(f'/api/data/countries/{country_id}', 'PUT', {'is_enabled': False})
        self.assertEqual(code, 200, result)
        country_path = '/api/data/countries?search=GB&pageSize=1'
        self.listing(country_path, 'INACTIVE', [country_id], 1)
        self.listing(country_path, 'ACTIVE', [], 0)
        self.listing(country_path, 'ALL', [country_id], 1)

        active_ids = []
        for name, enabled in [('Rule25 Á City', False), ('Rule25 B City', True), ('Rule25 C City', True)]:
            code, row = self.root.request('/api/data/cities', 'POST', {'name': name, 'postal_code': 'QA1', 'country_id': country_id, 'is_enabled': enabled})
            self.assertEqual(code, 201, row)
            if enabled:
                active_ids.append(row['id'])
        page = '/api/data/cities?search=Rule25&pageSize=1'
        self.listing(page, 'ACTIVE', active_ids[:1], 2)
        self.listing(page + '&page=2', 'ACTIVE', active_ids[1:], 2)
        self.assertEqual(self.root.request(page + '&status=INACTIVE')[1]['total'], 1)

    def test_invalid_or_repeated_filter_is_rejected(self):
        for query in ('status=', 'status=unknown', 'status=ACTIVE&status=ALL'):
            with self.subTest(query=query):
                self.assertEqual(self.root.request('/api/data/countries?' + query)[0], 400)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend-image', required=True)
    args = parser.parse_args()
    fixture.SCOPE = 'enginia360-crud-status-' + uuid4().hex[:10]
    fixture.DB, fixture.API, fixture.WEB = (fixture.SCOPE + '-' + key for key in ('db', 'api', 'web'))
    fixture.NETWORK, fixture.INGRESS = fixture.SCOPE, fixture.SCOPE + '-ingress'
    fixture.ORIGIN = 'https://crud-status.invalid'
    fixture.EVIDENCE = fixture.EVIDENCE.parent / fixture.SCOPE
    try:
        state = fixture.start(SimpleNamespace(backend_image=args.backend_image, frontend_image=None,
                                             schema=str(fixture.ROOT / 'database/foundation.sql'), migration=[]))
        install_transport(state)
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(CrudStatusHttp)
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1
    finally:
        fixture.cleanup()
        (fixture.EVIDENCE / 'bootstrap.json').unlink(missing_ok=True)


if __name__ == '__main__':
    raise SystemExit(main())
