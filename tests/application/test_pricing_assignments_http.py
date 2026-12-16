"""Prove autenticate Fase 4, nella sola fixture Pricing effimera."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from uuid import uuid4
from urllib.parse import urlsplit
import os
import unittest

import test_pricing_http as foundation


class PricingAssignmentsHttp(foundation.PricingHttp):
    lists = 'price-list-assignments'
    policies = 'policy-assignments'

    def setUp(self):
        super().setUp()
        self.today = date.fromisoformat(self.fixture.sql("SELECT (now() AT TIME ZONE 'UTC')::date").stdout.strip())
        self.target = self.command(self.create(), 'activate')

    def day(self, offset):
        return (self.today + timedelta(days=offset)).isoformat()

    def values(self, code='ASSIGN', policy=False, **overrides):
        result = dict(company_id=self.company['id'], code=code, name=code, priority=10,
                      valid_from=self.day(-1), valid_to=None, business_partner_id=None)
        result.update(dict(direction='SALE', assignment_mode='NO_POLICY', pricing_policy_id=None) if policy else
                      dict(price_list_id=self.target['id'], fallback_allowed=False, brand_id=None,
                           item_category_id=None, item_id=None, item_nature=None))
        return dict(result, **overrides)

    def action(self, route, row, action, status=200, client=None, **body):
        return self.req(f"{route}/{row['id']}/{action}", 'POST', dict(expectedVersion=row['version'], **body), status, client)

    def test_assignment_browser_publish_and_audit(self):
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
            browser = playwright.chromium.launch(executable_path=os.environ.get('ENGINIA360_CHROMIUM', '/root/.hermes/tools/chromium-1208/chrome-linux64/chrome'), headless=True, args=['--no-sandbox'])
            context = browser.new_context(locale='it-IT', viewport={'width': 1440, 'height': 1000})
            try:
                context.route(self.fixture.ORIGIN + '/**', forward)
                self.page, self.case = context.new_page(), self
                self.page.set_default_timeout(12000)
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                main = self.page.locator('#main')
                main.get_by_role('button', name='Assegnazioni', exact=True).click()
                main.get_by_role('button', name='Assegnazioni politiche', exact=True).click()
                status = main.get_by_role('combobox', name='Stato', exact=True)
                expect(status).to_have_text('Tutti gli stati')
                status.click()
                self.page.get_by_role('option', name='Pubblicata', exact=True).click()
                main.get_by_role('button', name='Nuova assegnazione').click()
                dialog = self.page.get_by_role('dialog', name='Nuova assegnazione')
                dialog.get_by_role('textbox', name='Nome', exact=True).fill('Nettissimo browser')
                dialog.get_by_role('textbox', name='Codice', exact=True).fill('E2E-NET')
                dialog.get_by_role('combobox', name='Modalità politica').click()
                self.page.get_by_role('option', name='Nessuna politica commerciale', exact=True).click()
                dialog.locator('input[type=date]').first.fill(self.day(-1))
                self.page.reload()
                expect(dialog.get_by_role('textbox', name='Codice', exact=True)).to_have_value('E2E-NET')
                with self.page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path.endswith('/policy-assignments')) as creation:
                    dialog.get_by_role('button', name='Salva', exact=True).click()
                    self.page.get_by_role('alertdialog').get_by_role('button', name='Salva come bozza', exact=True).click()
                self.assertEqual(creation.value.status, 201)
                draft = creation.value.json()
                self.assertEqual(draft['assignment_mode'], 'NO_POLICY')
                expect(main.locator(f'[data-assignment-id="{draft["id"]}"]')).to_have_count(0)
                status.click()
                self.page.get_by_role('option', name='Bozza', exact=True).click()
                row = main.locator(f'[data-assignment-id="{draft["id"]}"]')
                row.get_by_role('button', name='Pubblica assegnazione — E2E-NET').click()
                confirmation = self.page.get_by_role('dialog', name='Pubblica assegnazione')
                with self.page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path.endswith('/publish')) as publication:
                    confirmation.get_by_role('button', name='Pubblica assegnazione', exact=True).click()
                self.assertEqual(publication.value.status, 200)
                expect(confirmation).to_have_count(0)
                status.click()
                self.page.get_by_role('option', name='Pubblicata', exact=True).click()
                row.get_by_role('button', name='Dettagli assegnazione — E2E-NET').click()
                details = self.page.get_by_role('dialog', name='Dettagli assegnazione')
                details.get_by_role('button', name='Audit', exact=True).click()
                expect(details.get_by_role('row').filter(has_text='Pubblicazione')).to_be_visible()
                self.assertEqual(self.req(f'{self.policies}/{draft["id"]}')['status'], 'PUBLISHED')
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()

    def test_assignment_lifecycle_and_transactional_replacement(self):
        for route in (self.lists, self.policies):
            with self.subTest(route=route):
                draft = self.req(route, 'POST', self.values(policy=route == self.policies), 201)
                self.assertEqual((draft['status'], draft['version'], draft['context_kind']), ('DRAFT', 1, 'COMPANY'))
                active = self.action(route, draft, 'publish')
                self.assertEqual((active['status'], active['validity']), ('PUBLISHED', 'CURRENT'))
                self.assertTrue(active['published_by'] and active['published_at'])
                self.req(f"{route}/{active['id']}", 'DELETE', status=409, version=active['version'])
                copy = self.action(route, active, 'clone', 201, code='CLONE', name='Successore')
                self.action(route, copy, 'publish', 409)
                edited = self.req(f"{route}/{copy['id']}", 'PUT', self.values('CLONE', route == self.policies,
                                  expectedVersion=copy['version'], name='Successore', valid_from=self.day(1)))
                self.action(route, active, 'replace', 409, replacement_id=copy['id'], replacement_version=copy['version'])
                self.assertIsNone(self.req(f"{route}/{active['id']}")['valid_to'])
                self.action(route, active, 'replace', replacement_id=edited['id'], replacement_version=edited['version'])
                old, new = (self.req(f"{route}/{r['id']}") for r in (active, edited))
                self.assertEqual((old['valid_to'], new['valid_from'], new['status']), (self.day(1), self.day(1), 'PUBLISHED'))
                cancelled = self.action(route, new, 'cancel')
                self.assertEqual(cancelled['status'], 'CANCELLED')
                self.req(f"{route}/{new['id']}", 'DELETE', status=409, version=cancelled['version'])
                audit = self.req(f"{route}/{old['id']}/audit")
                self.assertTrue(any(c['field'] == 'valid_to' and c['before'] is None and c['after'] == self.day(1)
                                    for event in audit['items'] for c in event['changes']))
                self.assertTrue(all(x['actor_name'] and 'details' not in x for x in audit['items']))
                disposable = self.req(route, 'POST', self.values('REMOVE', route == self.policies), 201)
                disposal = f"{route}/{disposable['id']}"
                self.req(disposal, 'DELETE', status=204, version=disposable['version'])
                self.req(disposal, status=404)
                deleted = next(event for event in self.req(disposal+'/audit')['items'] if event['action'] == 'delete')
                self.assertTrue(all(c['after'] is None for c in deleted['changes']))

    def test_assignment_exact_action_and_company_scope(self):
        root = self.req(self.lists, 'POST', self.values(), 201)
        client, reader, credentials = self.actor(['pricing.price_list_assignments.read'])
        self.assign_companies(reader, [self.company])
        _, publisher, _ = self.actor(['pricing.price_list_assignments.publish'])
        self.assign_companies(publisher, [self.sister])
        user = self.fixture.sql(f"SELECT id FROM foundation.\"user\" WHERE tenant_id='{self.tenant_id}' AND username='{credentials['username']}'").stdout.strip()
        self.assertEqual(self.root.request(self.scope(f'/api/links/user-roles/{user}'), 'PUT',
                                           {'ids':[reader['id'], publisher['id']]})[0], 204)
        self.assertEqual(self.req(self.lists, client=client)['total'], 1)
        self.req(self.policies, client=client, status=403)
        self.action(self.lists, root, 'publish', 403, client)
        self.req(self.lists+'/options', client=client, status=403, companyId=self.company['id'], direction='SALE', kind='target', action='create')
        self.assign_companies(publisher, [self.company])
        self.assertEqual(self.action(self.lists, root, 'publish', client=client)['status'], 'PUBLISHED')
        self.assign_companies(reader, [])
        self.req(f"{self.lists}/{root['id']}", client=client, status=403)

    def test_equivalent_publish_race_and_target_guard(self):
        drafts = [self.req(self.lists, 'POST', self.values(f'RACE-{i}', valid_from=self.day(1)), 201) for i in range(2)]
        with ThreadPoolExecutor(2) as pool:
            paths = [f"/api/pricing/{self.lists}/{row['id']}/publish?tenantId={self.tenant_id}" for row in drafts]
            results = list(pool.map(lambda p: self.root.request(p, 'POST', {'expectedVersion':1}), paths))
        self.assertEqual(sorted(status for status, _ in results), [200, 409], results)
        self.command(self.target, 'deactivate', 409)
        self.command(self.target, 'archive', 409)
        published = [r for s, r in results if s == 200][0]
        self.action(self.lists, published, 'cancel')
        self.assertEqual(self.command(self.target, 'deactivate')['status'], 'INACTIVE')

    def test_lookup_and_business_partner_context_do_not_resolve_winner(self):
        partner = str(uuid4())
        link = str(uuid4())
        self.fixture.sql(f"""
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name)
            VALUES('{partner}','{self.tenant_id}','ORGANIZATION','ACTIVE','P4-BP','Cliente Fase 4');
            INSERT INTO masterdata.business_partner_tax_identifier(tenant_id,business_partner_id,country_code,identifier_type,value,normalized_value)
            VALUES('{self.tenant_id}','{partner}','IT','VAT','12345678903','12345678903');
            INSERT INTO masterdata.company_business_partner(id,tenant_id,company_id,business_partner_id)
            VALUES('{link}','{self.tenant_id}','{self.company['id']}','{partner}');
            INSERT INTO masterdata.company_business_partner_role(tenant_id,company_business_partner_id,role_code)
            VALUES('{self.tenant_id}','{link}','CUSTOMER');
        """)
        options = dict(companyId=self.company['id'], kind='partners', action='create', search='P4-BP')
        self.assertEqual(self.req(self.lists+'/options', direction='SALE', **options)['items'],
                         [{'id':partner,'code':'P4-BP','name':'Cliente Fase 4'}])
        self.assertEqual(self.req(self.lists+'/options', direction='PURCHASE', **options)['total'], 0)
        for route in (self.lists, self.policies):
            policy = route == self.policies
            for code, bp in (('DIRECT', partner), ('COMPANY', None)):
                self.req(route, 'POST', self.values(code, policy, business_partner_id=bp), 201)
            filtered = self.req(route, businessPartnerId=partner)
            self.assertEqual({r['context_kind'] for r in filtered['items']}, {'DIRECT','COMPANY'})
            self.assertEqual(self.req(route, businessPartnerId=partner, direction='PURCHASE')['total'], 0)
            matched = self.req(route, search='it 123.456-78903')
            self.assertEqual(matched['total'], 1)
            self.assertEqual(matched['items'][0]['business_partner_id'], partner)
        self.req(self.policies, 'POST', self.values('WRONG-DIRECTION', True, direction='PURCHASE', business_partner_id=partner), 409)

    def test_assignment_input_and_csrf_refusals(self):
        for bad in (dict(priority=-1), dict(valid_to=self.day(-1)), dict(fallback_allowed='false'), dict(item_nature='GOODS'),
                    dict(business_partner_group_id=str(uuid4())), dict(direction='SALE')):
            with self.subTest(bad=bad):
                self.req(self.lists, 'POST', self.values(**bad), 400)
        for bad in (dict(assignment_mode='APPLY_POLICY'), dict(pricing_policy_id=str(uuid4()))):
            self.req(self.policies, 'POST', self.values(policy=True, **bad), 400)
        self.assertEqual(self.root.request(self.scope('/api/pricing/'+self.lists), 'POST', self.values(), csrf=False)[0], 400)
        self.assertEqual(self.req(self.lists)['total'], 0)

    def test_policy_target_scope_direction_and_history(self):
        policy = self.req('policies', 'POST', dict(company_id=self.company['id'], code='P4', name='Policy', direction='SALE'), 201)
        target = f"policies/{policy['id']}"
        apply = dict(policy=True, assignment_mode='APPLY_POLICY', pricing_policy_id=policy['id'])
        self.req(self.policies, 'POST', self.values(**apply), 409)
        policy = self.req(target+'/activate', 'POST', {'expected_version':policy['version']})
        for overrides in (dict(direction='PURCHASE'), dict(company_id=self.sister['id'])):
            self.req(self.policies, 'POST', self.values(**apply, **overrides), 409)
        draft = self.req(self.policies, 'POST', self.values(**apply, valid_from=self.day(2)), 201)
        published = self.action(self.policies,draft,'publish')
        self.assertEqual((published['validity'], published['target_name']), ('FUTURE','Policy'))
        self.req(target+'/deactivate','POST',{'expected_version':policy['version']},409)
        self.req(target+'/archive','POST',{'expected_version':policy['version']},409)
        self.assertEqual([x['id'] for x in self.req(self.policies,policyId=policy['id'])['items']],[draft['id']])
        self.req(target,'PUT',dict(code='P4',name='Renamed',direction='SALE',expected_version=policy['version']))
        audit = self.req(f"{self.policies}/{draft['id']}/audit")
        create = next(event for event in audit['items'] if event['action'] == 'create')
        self.assertEqual(next(c['after'] for c in create['changes'] if c['field']=='target_name'), 'Policy')

    def test_deferred_audit_failure_rolls_back_both_replacement_records(self):
        old = self.action(self.lists,self.req(self.lists,'POST',self.values(),201),'publish')
        new = self.req(self.lists,'POST',self.values('NEXT',valid_from=self.day(1)),201)
        self.fixture.sql(f"""
            CREATE FUNCTION pricing.reject_assignment_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.record_id='{new['id']}' AND NEW.action='publish' THEN
                    RAISE check_violation USING MESSAGE='Fixture audit failure';
                END IF;
                RETURN NEW;
            END $$;
            CREATE CONSTRAINT TRIGGER reject_assignment_fixture AFTER INSERT ON foundation.audit_event
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pricing.reject_assignment_fixture();
        """)
        try:
            self.action(self.lists,old,'replace',400,replacement_id=new['id'],replacement_version=new['version'])
            for entry, count in ((old,2),(new,1)):
                path = f"{self.lists}/{entry['id']}"
                self.assertEqual(self.req(path),entry)
                self.assertEqual(self.req(path+'/audit')['total'],count)
        finally:
            self.fixture.sql('DROP TRIGGER reject_assignment_fixture ON foundation.audit_event; DROP FUNCTION pricing.reject_assignment_fixture();')


def suite(root, credentials, fixture, state):
    PricingAssignmentsHttp.root, PricingAssignmentsHttp.credentials = root, credentials
    PricingAssignmentsHttp.fixture, PricingAssignmentsHttp.state = fixture, state
    tests = unittest.defaultTestLoader.getTestCaseNames(PricingAssignmentsHttp)
    return unittest.TestSuite(PricingAssignmentsHttp(name) for name in tests if name in PricingAssignmentsHttp.__dict__)


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(PricingAssignmentsHttp(name) for name in loader.getTestCaseNames(PricingAssignmentsHttp)
                              if name in PricingAssignmentsHttp.__dict__)
