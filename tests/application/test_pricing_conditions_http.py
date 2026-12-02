"""Prova le API Fase 3 con cookie/CSRF reali nella fixture Pricing isolata."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import os
from urllib.parse import urlencode, urlsplit
from uuid import uuid4
import unittest

from test_pricing_items_http import PricingItemsHttp


class PricingConditionsHttp(PricingItemsHttp):
    def setUp(self):
        super().setUp()
        self.policy = self.req('policies', 'POST', self.policy_input(), 201)
        self.proute = f"policies/{self.policy['id']}"
        self.groups = self.proute + '/groups'
        self.gfields = {'code':'TRADE','name':'Trade','sequence':10,'selection_strategy':'EXCLUSIVE','calculation_base':'BASE_PRICE'}
        self.group = self.req(self.groups,'POST',self.gfields,201)
        self.croute = self.proute + '/conditions'

    def policy_input(self, **patch):
        return {'company_id':self.company['id'],'code':'POL','name':'Policy','description':'Descrizione riservata','direction':'SALE',**patch}

    def draft(self, first=-2, last=None, criteria=None, **patch):
        return {'condition_type':'DISCOUNT','calculation_type':'PERCENTAGE','value':'13.000001','priority':100,
                'valid_from':(self.today+timedelta(days=first)).isoformat(),
                'valid_to':(self.today+timedelta(days=last)).isoformat() if last is not None else None,
                'criteria':criteria if criteria is not None else [{}],**patch}

    def condition(self, draft=None, **patch):
        return self.req(self.croute,'POST',{'code':'DISC','name':'Discount','pricing_condition_group_id':self.group['id'],
            **({'initial_version':draft} if draft is not None else {}),**patch},201)

    def lifecycle(self, route, root, version, action, status=200, client=None, **values):
        return self.req(f"{route}/{version['id']}/{action}",'POST',{'expected_version':root['version'],**values},status,client)

    def test_condition_aggregate_edit(self):
        root = self.condition(self.draft(criteria=[{'price_list_id': self.list['id']}]))
        detail = f"{self.croute}/{root['id']}"
        versions = detail + '/versions'
        first, = self.req(versions)['items']
        version_route = f"{versions}/{first['id']}"
        draft = {'id': first['id'], **self.draft(value='21.5', priority=7, criteria=[{'item_nature':'GOOD'}])}
        identity = {'code':'NEW','name':'Renamed','description':'Edited','expected_version':root['version']}
        saved = self.req(detail, 'PUT', {**identity, 'draft_version':draft})
        self.assertEqual(self.req(detail), saved)
        self.assertEqual((saved['code'], saved['name'], saved['version']), ('NEW', 'Renamed', root['version'] + 1))
        updated = self.req(version_route)
        self.assertEqual((updated['value'], updated['priority'], updated['criteria'][0]['item_nature']), ('21.5', 7, 'GOOD'))
        self.assertIsNone(updated['criteria'][0]['price_list_id'])
        audit = self.req(self.proute+'/audit')['items']
        root_event, = [e for e in audit if e['record_id'] == root['id'] and e['action'] == 'update']
        draft_event, = [e for e in audit if e['record_id'] == first['id'] and e['action'] == 'update']
        self.assertEqual({c['field'] for c in root_event['changes']}, {'code', 'name', 'description'})
        self.assertEqual({c['field'] for c in draft_event['changes']}, {'value', 'priority', 'criteria'})
        self.assertEqual((draft_event['object_code'], draft_event['object_name']), ('NEW', 'Renamed'))
        self.assertEqual(self.fixture.sql(f"""
            SELECT count(*)=2 AND count(DISTINCT xmin::text)=1 AND
                bool_and(details->>'condition_version'='{saved['version']}') FILTER (WHERE record_id='{first['id']}')
            FROM pricing.pricing_policy_audit_events WHERE tenant_id='{self.tenant_id}'
            AND record_id IN ('{root['id']}','{first['id']}') AND action='update';
            """).stdout.strip(), 't')

        stale = self.req(detail, 'PUT', {**identity, 'draft_version':draft}, 409)
        self.assertEqual(stale['code'], 'stale_version')
        other = self.condition(self.draft(), code='OTHER')
        foreign, = self.req(f"{self.croute}/{other['id']}/versions")['items']
        edit = {**identity, 'name':'Refused', 'expected_version':saved['version']}
        invalid = {**draft, 'value':'1', 'criteria':[{'brand_id':str(uuid4())}]}
        cases = (({**draft, 'id':foreign['id']}, 404, 'not_found'),
                 (invalid, 400, 'pricing_invalid_reference'))
        audit_route = self.proute+'/audit'
        total = self.req(audit_route)['total']
        for nested, status, error in cases:
            with self.subTest(error=error):
                self.assertEqual(self.req(detail, 'PUT', {**edit, 'draft_version':nested}, status)['code'], error)
                self.assertEqual(self.req(detail), saved)
                self.assertEqual(self.req(version_route), updated)
                self.assertEqual(self.req(audit_route)['total'], total)

        legacy = self.req(detail, 'PUT', {**edit, 'name':'Legacy'})
        self.assertEqual(legacy['version'], saved['version'] + 1)
        self.assertEqual(self.req(version_route), updated)
        published = self.lifecycle(versions, legacy, updated, 'publish')
        total = self.req(audit_route)['total']
        self.assertEqual(self.req(detail, 'PUT', {**edit, 'expected_version':published['condition']['version'],
                                                 'draft_version':draft}, 409)['code'], 'pricing_version_not_draft')
        self.assertEqual(self.req(detail), published['condition'])
        self.assertEqual(self.req(version_route), published['version'])
        self.assertEqual(self.req(audit_route)['total'], total)

    def test_condition_list_version_summary(self):
        root = self.condition(self.draft(value='25', priority=0))
        route = f"{self.croute}/{root['id']}/versions"
        self.condition(code='EMPTY')

        def listed(code, **filters):
            row, = [item for item in self.req(self.croute, search=code, **filters)['items'] if item['code'] == code]
            return row['has_published_versions'], row.get('version_summary')

        self.assertEqual(listed('EMPTY'), (False, None))
        self.assertEqual(listed('DISC'), (False, {'value':'25','priority':0,'status':'DRAFT'}))
        version, = self.req(route)['items']
        published = self.lifecycle(route, root, version, 'publish')
        self.req(route, 'POST', {**self.draft(first=10,value='5',priority=2),
                                 'expected_version':published['condition']['version']}, 201)
        self.assertEqual(listed('DISC'), (True, {'value':'25','priority':0,'status':'PUBLISHED'}))
        before_publication_period = (self.today - timedelta(days=90)).isoformat()
        historical, fallback = listed('DISC', date=before_publication_period)
        self.assertTrue(historical)
        self.assertEqual(fallback['status'], 'DRAFT')

    def test_policy_audit_projects_changed_business_fields_only(self):
        fields = self.policy_input(name='  Renamed  ', description=None, expected_version=1)
        del fields['company_id']
        updated = self.req(self.proute, 'PUT', fields)
        fields['expected_version'] = updated['version']
        self.req(self.proute, 'PUT', fields)
        page = self.req(self.proute+'/audit', pageSize=2)
        self.assertEqual((page['total'], page['pageSize']), (4, 2))
        noop, update = page['items']
        self.assertEqual(noop['changes'], [])
        self.assertEqual(update['object_name'], 'Renamed')
        self.assertNotIn('details', update)
        self.assertEqual({c['field']:(c['before'],c['after']) for c in update['changes']},
                         {'name':('Policy','Renamed'), 'description':('Descrizione riservata',None)})

    def test_condition_audit_uses_persisted_versions_and_creation_sides(self):
        root = self.condition(self.draft(criteria=[{'price_list_id':self.list['id']}]))
        detail = f"{self.croute}/{root['id']}"
        route = detail+'/versions'
        first, = self.req(route)['items']
        clone = self.lifecycle(route, root, first, 'clone', 201, valid_from=self.draft(2)['valid_from'], valid_to=None)
        self.req(detail, 'DELETE', status=204, expected_version=clone['condition']['version'])
        deleted, copied, created, *_ = self.req(self.proute+'/audit')['items']
        self.assertEqual(copied['object_code'], 'DISC')
        self.assertEqual(copied['object_name'], 'Discount')
        self.assertTrue(all(c['before'] is None for c in copied['changes']))
        criteria = next(c['after'] for c in created['changes'] if c['field']=='initial_version')['criteria']
        self.assertEqual(criteria[0]['price_list'], {'code':self.list['code'], 'name':self.list['name']})
        self.assertNotIn('price_list_id', criteria[0])
        self.assertEqual({v['valid_from'] for v in next(c['before'] for c in deleted['changes'] if c['field']=='versions')},
                         {first['valid_from'], clone['version']['valid_from']})
        clone_id = clone['version']['id']
        for table in ('pricing.pricing_policy_audit_events', 'foundation.audit_event'):
            self.assertEqual(self.fixture.sql(f"""
                SELECT count(*) FROM {table} WHERE tenant_id='{self.tenant_id}'
                  AND record_id='{clone_id}' AND action='clone'
                  AND details->>'before' IS NULL AND details#>>'{{after,id}}'='{clone_id}';
                """).stdout.strip(), '1')

    def test_policy_audit_economics_require_condition_read_for_the_policy_company(self):
        self.condition(self.draft(value='27.654321', criteria=[{'price_list_id':self.list['id']}]))
        reader, policy_role, credentials = self.actor(['pricing.policies.read'])
        self.assign_companies(policy_role, [self.company])
        _, condition_role, _ = self.actor(['pricing.conditions.read'])
        self.assign_companies(condition_role, [self.sister])
        user = self.fixture.sql(f"""
            SELECT id FROM foundation."user" WHERE tenant_id='{self.tenant_id}' AND username='{credentials['username']}';
            """).stdout.strip()
        status, _ = self.root.request(self.scope(f'/api/links/user-roles/{user}'), 'PUT',
                                      {'ids':[policy_role['id'], condition_role['id']]})
        self.assertEqual(status, 204)
        audit = self.proute+'/audit'
        for companies, expected in ((None, 2), ([self.company], 3), ([], 2)):
            if companies is not None:
                self.assign_companies(condition_role, companies)
            page = self.req(audit, client=reader)
            self.assertEqual(page['total'], expected)
            sensitive = [e for e in page['items'] if e['resource']=='pricing.conditions']
            self.assertTrue(all('details' not in e for e in page['items']))
            if expected == 2:
                self.assertEqual(sensitive, [])
            else:
                price, = [c['after'] for c in sensitive[0]['changes'] if c['field']=='initial_version']
                self.assertEqual(price['value'], '27.654321')
                self.assertEqual(price['criteria'][0]['price_list']['code'], self.list['code'])
                self.assertNotIn('price_list_id',price['criteria'][0])

    def catalog(self, method='GET', body=None, status=200, client=None, item=None, csrf=True):
        path = '/api/catalog/items' + ('/' + (item or self.article) if method != 'POST' else '')
        actual, result = (client or self.root).request(path+'?'+urlencode({'tenantId':self.tenant_id}), method, body, csrf=csrf)
        self.assertEqual(actual,status,(method,path,result))
        return result

    def brand(self, code='BRAND'):
        brand = str(uuid4())
        self.fixture.sql(f"INSERT INTO masterdata.catalog_brand(id,tenant_id,code,name) VALUES ('{brand}','{self.tenant_id}','{code}','{code}');")
        return brand

    def edit_article(self, state, status=200, client=None, csrf=True, **values):
        return self.catalog('PUT', {'values':values,'expectedVersion':state['version']}, status, client, state['id'], csrf)

    def test_commercial_codes_identity_save(self):
        brand = self.brand()
        root = self.catalog()
        values = {k:root[k] for k in ('item_type_id','category_id','base_uom_id')}
        values.update(name='New article',brand_id=brand,commercial_category_code='  005a  ',commercial_family_code='  ')
        created = self.catalog('POST', {'status':'SUSPENDED','values':values}, 201)
        self.assertEqual((created['commercial_category_code'],created['commercial_family_code']),('005a',None))
        self.assertEqual(self.catalog(item=created['id']),created)

    def test_commercial_codes_identity_permissions_revision_validation_and_audit(self):
        brand = self.brand()
        editor, _, _ = self.actor(['catalog-items.update'])
        reader, _, _ = self.actor(['catalog-items.read'])
        root = self.catalog(client=reader)
        values = {'brand_id':brand,'commercial_category_code':' \u00a0005a ','commercial_family_code':'😀'*50}
        self.edit_article(root,403,reader,**values)
        self.edit_article(root,400,editor,csrf=False,**values)
        saved = self.edit_article(root,client=editor,**values)
        self.assertEqual((saved['version'],saved['commercial_category_code'],saved['commercial_family_code']),
                         (root['version']+1,'005a','😀'*50))
        self.edit_article(root,409,editor,**values)
        for invalid, code, field in (
            ({'brand_id':None},'field_required','brand_id'),
            ({'commercial_family_code':'😀'*51},'field_too_long','commercial_family_code'),
            ({'commercial_category_code':1},'invalid_field_value','commercial_category_code'),
            ({'commercial_category_code':'a\0b'},'invalid_field_value','commercial_category_code'),
            ({'commercial_category_code':'\ud800'},'invalid_field_value','commercial_category_code'),
        ):
            with self.subTest(field=field, code=code):
                error = self.edit_article(saved,400,editor,**invalid)
                self.assertEqual((error['code'],error['field']),(code,field))
        self.assertEqual(self.catalog(client=reader),saved)
        self.assertEqual(self.fixture.sql(f"""
            SELECT count(*) FROM foundation.audit_event WHERE tenant_id='{self.tenant_id}' AND record_id='{self.article}'
              AND resource='catalog-items' AND action='update' AND details->'before'->>'commercial_category_code' IS NULL
              AND details->'after'->>'commercial_category_code'='005a';
            """).stdout.strip(),'1')
        partial = self.edit_article(saved,client=editor,commercial_family_code=None)
        self.assertEqual((partial['commercial_category_code'],partial['commercial_family_code']),('005a',None))
        cleared = self.edit_article(partial,client=editor,brand_id=None,commercial_category_code='  ')
        self.assertIsNone(cleared['commercial_category_code'])
        self.assertIsNone(cleared['brand_id'])
        self.assertEqual(self.catalog(client=reader),cleared)

    def test_commercial_suggestions_are_brand_scoped_distinct_paged_and_write_authorized(self):
        brand, other_brand = self.brand(), self.brand('OTHER')
        root = self.catalog()
        category = 'commercial_category_code'
        self.edit_article(root,brand_id=brand,commercial_category_code='00a',commercial_family_code='Family')
        required = {k:root[k] for k in ('item_type_id','category_id','base_uom_id')}
        for code, selected_brand in [('00a',brand),('00A',brand),('00Z',other_brand)]:
            self.catalog('POST',{'status':'SUSPENDED','values':{**required,'name':code,'brand_id':selected_brand,category:code}},201)
        path = self.proute+'/options'
        query = {'brandId':brand,'kind':'commercial-categories','search':'00a','pageSize':1}
        for action in ('create','update'):
            writer, role, _ = self.actor([f'pricing.conditions.{action}'])
            self.assign_companies(role,[self.sister])
            self.req(path,status=403,client=writer,**query)
            self.assign_companies(role,[self.company])
            for page, code in enumerate(['00A','00a'],1):
                result = self.req(path,client=writer,page=page,**query)
                self.assertEqual((result['total'],result['page'],result['pageSize']),(2,page,1))
                self.assertEqual(result['items'],[{'id':code,'code':code,'name':code}])
        reader, role, _ = self.actor(['pricing.conditions.read'])
        self.assign_companies(role,[self.company])
        self.req(path,status=403,client=reader,**query)
        self.req(path,status=400,kind='commercial-categories')
        self.req(path,status=400,kind='pricing-categories')
        self.assertEqual(self.req(path,kind='commercial-categories',brandId=brand)['total'],2)
        self.assertEqual(self.req(path,kind='commercial-categories',brandId=str(uuid4()))['total'],0)
        self.assertEqual(self.req(path,kind='commercial-families',brandId=brand)['items'],
                         [{'id':'Family','code':'Family','name':'Family'}])

    def test_retired_commercial_group_routes_and_permissions(self):
        self.req('item-groups',status=404)
        self.req('item-groups','POST',{},404)
        path = f'/api/catalog/items/{self.article}/pricing-classification?'+urlencode({'tenantId':self.tenant_id})
        self.assertEqual(self.root.request(path)[0],404)
        self.assertEqual(self.root.request(path,'PUT',{})[0],404)
        self.assertEqual(self.fixture.sql(f"""
            SELECT count(*) FROM foundation.permission WHERE tenant_id='{self.tenant_id}'
            AND code IN ('pricing.item_groups.read','pricing.item_groups.manage');
            """).stdout.strip(),'0')

    def test_condition_timeline_retains_history_and_freezes_structure(self):
        root = self.condition(self.draft(criteria=[]))
        detail = f"{self.croute}/{root['id']}"
        route = detail+'/versions'
        first, = self.req(route)['items']
        result = self.lifecycle(route,root,first,'publish',400)
        self.assertEqual(result['code'],'pricing_criteria_required')
        self.assertIsNone(self.req(self.groups)['items'][0]['first_published_at'])
        first = self.req(f"{route}/{first['id']}/criteria",'PUT',{'expected_version':root['version'],'criteria':[{}]})
        self.assertNotIn('id',first['version']['criteria'][0])
        root,first = first['condition'],first['version']
        published = self.lifecycle(route,root,first,'publish')
        root,first = published['condition'],published['version']
        self.assertEqual(first['value'],'13.000001')
        group, = self.req(self.groups)['items']
        self.assertIsNotNone(group['first_published_at'])
        self.req(f"{self.groups}/{group['id']}",'PUT',{**self.gfields,'sequence':11,'expected_version':group['version']},409)
        self.req(f"{route}/{first['id']}/criteria",'PUT',{'expected_version':root['version'],'criteria':[]},409)
        clone = self.lifecycle(route,root,first,'clone',201,valid_from=self.draft(2)['valid_from'],valid_to=None)
        self.assertEqual(clone['version']['criteria'],first['criteria'])
        self.lifecycle(route,clone['condition'],clone['version'],'publish',409)
        boundary = self.draft(2)['valid_from']
        closed = self.lifecycle(route,clone['condition'],first,'close',valid_to=boundary)
        second = self.lifecycle(route,closed['condition'],clone['version'],'publish')
        self.assertEqual(self.req(route+'/at-date',date=boundary)['version']['id'],second['version']['id'])
        cancelled = self.lifecycle(route,second['condition'],second['version'],'cancel')
        self.assertIsNone(self.req(route+'/at-date',date=boundary)['version'])
        self.req(detail,'DELETE',status=409,expected_version=cancelled['condition']['version'])
        audit = self.req(self.proute+'/audit')
        self.assertTrue(all(row['actor_name'] for row in audit['items']))
        self.assertEqual(sum(row['action']=='publish' for row in audit['items']),2)
        later, earlier = [row for row in audit['items'] if row['action']=='publish']
        self.assertNotIn('group_first_published_at', {c['field'] for c in later['changes']})
        freeze, = [c for c in earlier['changes'] if c['field']=='group_first_published_at']
        self.assertEqual((freeze['before'], freeze['after']), (None, group['first_published_at']))

    def test_company_pricing_settings_audit_distinguishes_first_write_from_update(self):
        active = self.command(self.list, 'activate')
        first = self.set_defaults(0, sale=active['id'])
        self.set_defaults(first['version'])
        result = self.fixture.sql(f"""
            SELECT details->>'before' IS NULL, details#>>'{{before,default_sale_price_list_id}}',
                details#>>'{{after,default_sale_price_list_id}}'
            FROM foundation.audit_event WHERE tenant_id='{self.tenant_id}'
              AND resource='pricing.settings' AND record_id='{self.company['id']}'
            ORDER BY (details#>>'{{after,version}}')::bigint;
            """).stdout.strip().splitlines()
        self.assertEqual(result, [f"t||{active['id']}", f"f|{active['id']}|"])

    def test_criteria_reject_duplicates_legacy_fields_and_mismatched_list(self):
        other = self.create(code='SIS', company_id=self.sister['id'])
        purchase = self.create(code='BUY', direction='PURCHASE')
        brand = self.brand()
        self.edit_article(self.catalog(),brand_id=brand)
        root = self.condition()
        route = f"{self.croute}/{root['id']}/versions"
        for criteria in ([{}, {'brand_id':None}], [{'item_pricing_family_id':str(uuid4())}], [{'price_list_id':other['id']}],
                         [{'price_list_id':purchase['id']}], [{'minimum_quantity':'1'}], [{'item_nature':'SERVICE','item_id':self.article}]):
            with self.subTest(criteria=criteria):
                self.req(route,'POST',{'expected_version':1,**self.draft(criteria=criteria)},400)
                self.assertEqual(self.req(route)['total'],0)
        missing_brand = self.req(route,'POST',{'expected_version':1,**self.draft(criteria=[{'commercial_family_code':'A'}])},400)
        self.assertEqual((missing_brand['code'],missing_brand['field']),('field_required','brand_id'))
        duplicate = self.req(route,'POST',{'expected_version':1,**self.draft(criteria=[
            {'brand_id':brand,'commercial_category_code':' 005a '},{'brand_id':brand,'commercial_category_code':'005a'}])},400)
        self.assertEqual(duplicate['code'],'pricing_duplicate_criteria')
        self.req(route,'POST',{'expected_version':1,**self.draft(value='100.000001')},400)
        version = self.req(route,'POST',{'expected_version':1,**self.draft(criteria=[{'price_list_id':self.list['id']},
            {'brand_id':brand,'commercial_category_code':'  005a  ','item_id':self.article,'item_nature':'GOOD','minimum_quantity':'10.125001','quantity_uom_id':self.unit}])},201)
        criterion, = (c for c in version['version']['criteria'] if c['minimum_quantity']=='10.125001')
        self.assertEqual(criterion['commercial_category_code'],'005a')
        self.assertIsNone(criterion['commercial_family_code'])
        self.assertNotIn('item_pricing_category_id',criterion)
        replaced = self.req(f"{route}/{version['version']['id']}/criteria",'PUT',{
            'expected_version':version['condition']['version'],'criteria':[{'brand_id':brand,'commercial_family_code':' New Family '}]})
        self.assertEqual(replaced['version']['criteria'][0]['commercial_family_code'],'New Family')
        clone = self.lifecycle(route,replaced['condition'],replaced['version'],'clone',201,valid_from=self.draft(2)['valid_from'],valid_to=None)
        self.assertEqual(clone['version']['criteria'],replaced['version']['criteria'])
        self.req(f"{self.croute}/{root['id']}",'DELETE',status=204,expected_version=clone['condition']['version'])
        self.assertEqual(self.req(self.croute)['total'],0)

    def test_same_role_company_scope_and_condition_only_policy_shell(self):
        sister = self.req('policies','POST',self.policy_input(company_id=self.sister['id']),201)
        client, role, _ = self.actor(['pricing.conditions.read'])
        self.assign_companies(role,[self.company])
        records = self.req('policies',client=client)['items']
        self.assertEqual([r['id'] for r in records],[self.policy['id']])
        self.assertNotIn('description',self.req(self.proute,client=client))
        self.assertEqual(self.req(self.croute,client=client)['total'],0)
        self.req(self.proute+'/audit',status=403,client=client)
        self.req(f"policies/{sister['id']}/conditions",status=403,client=client)
        self.req(self.proute+'/archive','POST',{'expected_version':1},403,client)
        self.assign_companies(role,[])
        self.req(self.croute,status=403,client=client)
        self.req(self.proute+'/activate','POST',{'expected_version':1})
        fields = self.policy_input(direction='PURCHASE',expected_version=2)
        del fields['company_id']
        self.req(self.proute,'PUT',fields,409)
        self.req(self.proute+'/deactivate','POST',{'expected_version':2})
        self.req(self.proute+'/archive','POST',{'expected_version':3})
        self.req(self.croute,'POST',{'name':'Denied','code':'NO','pricing_condition_group_id':self.group['id']},409)

    def test_no_price_version_classification_writes(self):
        legacy = {'pricing_group_ids':[str(uuid4())]}
        draft = self.period(1)
        self.req(self.route,'POST',{'item_id':self.article,'unit_of_measure_id':self.unit,'initial_version':{**draft,**legacy}},400)
        self.assertEqual(self.req(self.route)['total'],0)
        item = self.add_item(draft)
        versions = f"{self.route}/{item['item']['id']}/versions"
        url = f"{versions}/{item['version']['id']}"
        fields = {'expectedVersion':item['item']['version'],**legacy}
        self.req(url+'/pricing-groups','PUT',fields,404)
        self.req(self.route+'/options/pricing-groups',status=404)
        self.req(url,'PUT',{**fields,**draft},400)
        self.req(versions,'POST',{**fields,**self.period(2)},400)
        self.mutate(item,'clone',400,**{k:v for k,v in self.period(2).items() if k!='tiers'},**legacy)
        self.assertEqual(self.req(versions)['items'],[item['version']])
        self.assertEqual(self.req(versions.rsplit('/',1)[0])['version'],item['item']['version'])
        self.assertEqual(self.req(self.route+'/audit')['total'],1)

    def test_draft_classification_tracks_catalog_and_publication_freezes_it(self):
        brand = self.brand()
        initial = self.catalog()
        item = self.add_item(self.period(1,2))
        other_list = self.create(code='SECOND')
        other = self.req(f"price-lists/{other_list['id']}/items",'POST',
            {'item_id':self.article,'unit_of_measure_id':self.unit,'initial_version':self.period(1)},201)
        other_url = f"price-lists/{other_list['id']}/items/{other['item']['id']}/versions/{other['version']['id']}"
        url = f"{self.route}/{item['item']['id']}/versions/{item['version']['id']}"
        def codes(version):
            return version['commercial_category_code'], version['commercial_family_code']
        self.assertEqual(codes(item['version']),(None,None))
        current = self.edit_article(initial,brand_id=brand,commercial_category_code='056',commercial_family_code='F1')
        self.assertEqual(codes(self.req(url)),('056','F1'))
        self.assertEqual(codes(self.req(other_url)),('056','F1'))
        published = self.mutate(item,'publish')
        self.assertEqual(codes(published['version']),('056','F1'))
        self.edit_article(current,commercial_category_code='057')
        self.assertEqual(codes(self.req(url)),('056','F1'))
        self.assertEqual(codes(self.req(other_url)),('057','F1'))
        clone = self.mutate(published,'clone',201,**{k:v for k,v in self.period(2).items() if k!='tiers'})
        self.assertEqual(codes(clone['version']),('057','F1'))
        successor = self.mutate(clone,'publish')
        self.assertEqual(codes(successor['version']),('057','F1'))
        cancelled = self.mutate({'item':successor['item'],'version':published['version']},'cancel')
        self.assertEqual(codes(cancelled['version']),('056','F1'))
        events = self.req(self.route+'/audit')['items']
        first_publish = next(e for e in events if e['action']=='publish' and e['details']['after']['id']==item['version']['id'])
        category, = [c for c in first_publish['changes'] if c['field']=='commercial_category_code']
        self.assertEqual((category['before'], category['after']), (None, '056'))
        self.assertIsNone(first_publish['details']['before']['commercial_category_code'])
        copied, = [e for e in events if e['action']=='clone']
        self.assertIsNone(copied['details']['before'])
        self.assertTrue(all(c['before'] is None for c in copied['changes']))
        self.assertNotIn('commercial_category_code', {c['field'] for c in copied['changes']})

    def test_concurrent_condition_publication_commits_one_winner(self):
        root = self.condition(self.draft())
        route = f"{self.croute}/{root['id']}/versions"
        first, = self.req(route)['items']
        second = self.req(route,'POST',{'expected_version':root['version'],**self.draft()},201)
        path = '/api/pricing/'+route
        query = urlencode({'tenantId':self.tenant_id})
        # Client distinti con lo stesso ruolo; ogni richiesta apre una propria transazione.
        codes = ['pricing.conditions.publish']
        client_a, role_a, _ = self.actor(codes)
        client_b, role_b, _ = self.actor(codes)
        self.assign_companies(role_a,[self.company])
        self.assign_companies(role_b,[self.company])
        targets = [(client_a,first['id']), (client_b,second['version']['id'])]
        def publish(pair):
            client, vid = pair
            return client.request(f'{path}/{vid}/publish?{query}','POST',{'expected_version':second['condition']['version']})
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(publish,targets))
        self.assertEqual(sorted(status for status,_ in results),[200,409])
        self.assertEqual(sum(row['status']=='PUBLISHED' for row in self.req(route)['items']),1)
        self.assertEqual(sum(row['action']=='publish' for row in self.req(self.proute+'/audit')['items']),1)

    def test_condition_browser_create_publish_and_audit(self):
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
                self.page.set_default_timeout(12000)
                TaxBrowser.login(self)
                self.page.locator('nav').get_by_role('button', name='Pricing', exact=True).click()
                self.page.get_by_role('button', name=self.messages['resources']['pricing-policies'], exact=True).click()
                screen = self.page.locator('[data-pricing-phase-three]')
                filters = screen.locator('[data-slot="filter-bar"]')
                table = screen.get_by_role('table')
                table_card = table.locator('xpath=ancestor::*[@data-slot="card"][1]')
                expect(table_card.locator('[data-slot="filter-bar"]')).to_be_visible()
                self.assertGreater(float(table_card.evaluate('node => parseFloat(getComputedStyle(node).borderTopWidth)')), 0)
                refresh = screen.locator('.page-heading').get_by_role('button', name=self.messages['app']['refresh'], exact=True)
                new = screen.locator('.page-heading').get_by_role('button', name=self.messages['app']['new'], exact=True)
                self.assertAlmostEqual(refresh.bounding_box()['y'], new.bounding_box()['y'], delta=1)
                self.assertEqual(refresh.inner_text(), '')
                search = filters.get_by_role('textbox', name=self.messages['app']['search'], exact=True)
                search.fill('MISSING-POLICY')
                empty = table.get_by_role('status').get_by_text(self.messages['app']['empty'], exact=True)
                expect(empty).to_be_visible()
                bounds = empty.bounding_box(), table.bounding_box()
                self.assertAlmostEqual(bounds[0]['x'] + bounds[0]['width']/2, bounds[1]['x'] + bounds[1]['width']/2, delta=2)
                with self.page.expect_response(lambda r: r.request.method == 'GET' and urlsplit(r.url).path == '/api/pricing/policies'):
                    refresh.click()
                expect(search).to_have_value('MISSING-POLICY')
                self.page.set_viewport_size({'width': 390, 'height': 850})
                expect(table_card).to_be_visible()
                self.assertTrue(screen.evaluate('node => node.scrollWidth <= node.clientWidth + 1'))
                self.page.set_viewport_size({'width': 1440, 'height': 1000})
                search.fill('')
                new.click()
                policy = self.page.locator('[data-pricing-policy-editor]')
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_be_editable()
                expect(self.page.get_by_role('dialog')).to_have_count(0)
                expect(table).to_have_count(0)
                policy.get_by_role('textbox', name='Nome', exact=True).fill('Politica di prova')
                self.page.reload(wait_until='networkidle')
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_have_value('Politica di prova')
                back = policy.get_by_role('button', name='Torna alle politiche commerciali', exact=True)
                back.click()
                expect(new).to_be_visible()
                new.click()
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_have_value('')
                policy.get_by_role('textbox', name='Nome', exact=True).fill('Nuova politica browser')
                policy.get_by_role('textbox', name='Codice', exact=True).fill('WEB-NEW')
                policy.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                expect(table.get_by_role('row').filter(has_text='WEB-NEW')).to_be_visible()
                row = screen.get_by_role('row').filter(has=self.page.get_by_role('cell', name='POL', exact=True))
                status = filters.get_by_role('combobox', name=self.messages['pricingPolicy']['status'], exact=True)
                expect(status).to_have_text(self.messages['pricing']['allStatuses'])
                expect(row).to_be_visible()
                status.click()
                self.page.get_by_role('option', name=self.messages['pricingPolicy']['DRAFT'], exact=True).click()
                expect(row).to_be_visible()
                self.page.reload(wait_until='networkidle')
                expect(status).to_have_text(self.messages['pricingPolicy']['DRAFT'])
                row.get_by_role('button', name='Dettagli POL · Policy', exact=True).click()
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_have_attribute('readonly', '')
                expect(self.page.get_by_role('dialog')).to_have_count(0)
                expect(filters).to_have_count(0)
                back.click()
                row.get_by_role('button', name='Modifica POL · Policy', exact=True).click()
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_be_editable()
                expect(self.page.get_by_role('dialog')).to_have_count(0)
                expect(filters).to_have_count(0)
                self.page.set_viewport_size({'width': 390, 'height': 850})
                self.assertTrue(policy.evaluate('node => node.scrollWidth <= node.clientWidth + 1'))
                self.page.set_viewport_size({'width': 1440, 'height': 1000})
                policy.get_by_role('textbox', name='Nome', exact=True).fill('Policy browser')
                policy.get_by_role('tab', name='Gruppi', exact=True).click()
                expect(policy.get_by_role('table').get_by_text('TRADE', exact=True)).to_be_visible()
                self.page.reload(wait_until='networkidle')
                expect(policy.get_by_role('tab', name='Gruppi', exact=True)).to_have_attribute('aria-selected', 'true')
                policy.get_by_role('tab', name='Condizioni', exact=True).click()
                policy.get_by_role('button', name='Nuova condizione', exact=False).click()
                dialog = self.page.get_by_role('dialog')
                labels = self.messages['pricingPolicy']
                general = dialog.get_by_role('tab', name=labels['general'], exact=True)
                criteria = dialog.get_by_role('tab', name=labels['criteria'], exact=True)
                expect(general).to_have_attribute('aria-selected', 'true')
                group = dialog.get_by_role('combobox', name=labels['conditionGroup'])
                name = dialog.get_by_role('textbox', name='Nome', exact=False)
                self.assertLess(group.bounding_box()['y'], name.bounding_box()['y'])
                expect(dialog.get_by_role('button', name=labels['addCriterion'], exact=True)).to_have_count(0)
                criteria.click()
                criteria_panel = dialog.get_by_role('tabpanel', name=labels['criteria'], exact=True)
                expect(criteria_panel.get_by_role('button', name=labels['addCriterion'], exact=True)).to_be_visible()
                expect(criteria_panel.get_by_text(labels['criteria'], exact=True)).not_to_be_visible()
                dialog.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                expect(general).to_have_attribute('aria-selected', 'true')
                self.assertEqual(self.req(self.croute)['total'], 0)
                dialog.get_by_role('textbox', name='Nome', exact=False).fill('Sconto browser')
                dialog.get_by_role('textbox', name='Codice', exact=False).fill('DISC-WEB')
                dialog.get_by_role('textbox', name='Valore', exact=False).fill('12.345678')
                general.focus()
                general.press('ArrowRight')
                expect(criteria).to_be_focused()
                dialog.get_by_role('button', name=labels['addCriterion'], exact=True).click()
                self.page.reload(wait_until='networkidle')
                expect(criteria).to_have_attribute('aria-selected', 'true')
                expect(dialog.get_by_text(labels['universal'], exact=True)).to_be_visible()
                list_label = f"{self.list['code']} · {self.list['name']}"
                list_input = dialog.get_by_role('combobox', name=labels['price_list_id'], exact=True)
                list_input.fill(self.list['code'])
                self.page.get_by_role('option', name=list_label, exact=True).click()
                expect(list_input).to_have_value(list_label)
                general.click()
                expect(dialog.get_by_role('textbox', name='Nome', exact=False)).to_have_value('Sconto browser')
                self.assertEqual(self.req(self.croute)['total'], 0)
                with self.page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path == '/api/pricing/' + self.croute) as created:
                    dialog.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                    self.page.get_by_role('alertdialog').get_by_role('button', name=self.messages['publishOnSave']['draft'], exact=True).click()
                self.assertEqual(created.value.status, 201, created.value.text())
                expect(policy.get_by_role('tab', name='Condizioni', exact=True)).to_be_visible()
                condition, = self.req(self.croute)['items']
                self.assertEqual(condition['code'], 'DISC-WEB')
                persisted, = self.req(f"{self.croute}/{condition['id']}/versions")['items']
                self.assertEqual(persisted['criteria'][0]['price_list_id'], self.list['id'])
                row = policy.get_by_role('row').filter(has_text='DISC-WEB')
                for label in ('value', 'priority'):
                    header = policy.get_by_role('columnheader', name=labels[label], exact=True)
                    expect(header).to_have_css('text-align', 'right')
                numbers = row.locator('td[data-kind="number"]')
                expect(numbers).to_have_count(2)
                amount, priority = numbers.all()
                expect(amount).to_contain_text('12,345678%')
                expect(amount).to_contain_text(labels['DRAFT'])
                expect(priority).to_have_text('0')
                for cell in (amount, priority):
                    expect(cell).to_have_css('text-align', 'right')
                actions = row.locator('td[data-kind="actions"]')
                new_version = actions.get_by_role('button', name=f"{labels['add']} DISC-WEB · Sconto browser", exact=True)
                expect(new_version).to_have_count(0)
                for action in ('edit', 'delete'):
                    button = actions.get_by_role('button', name=f"{labels[action]} DISC-WEB · Sconto browser", exact=True)
                    expect(button).to_be_enabled()
                    button.click()
                    expect(dialog.get_by_role('heading', name=labels[action], exact=True)).to_be_visible()
                    self.page.keyboard.press('Escape')
                    expect(dialog).to_have_count(0)
                self.assertEqual(self.req(f"{self.croute}/{condition['id']}")['version'], condition['version'])
                actions.get_by_role('button', name=f"{labels['edit']} DISC-WEB · Sconto browser", exact=True).click()
                expect(dialog.get_by_role('textbox', name='Valore (%)', exact=True)).to_have_value('12.345678')
                dialog.get_by_role('textbox', name='Nome', exact=True).fill('Sconto aggiornato')
                dialog.get_by_role('textbox', name='Valore (%)', exact=True).fill('11')
                dialog.get_by_role('tab', name=labels['criteria'], exact=True).click()
                expect(list_input).to_have_value(list_label)
                self.page.reload(wait_until='networkidle')
                expect(dialog.get_by_role('tab', name=labels['criteria'], exact=True)).to_have_attribute('aria-selected', 'true')
                expect(list_input).to_have_value(list_label)
                dialog.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                self.page.get_by_role('alertdialog').get_by_role('button', name=self.messages['publishOnSave']['draft'], exact=True).click()
                expect(dialog).to_have_count(0)
                updated = self.req(f"{self.croute}/{condition['id']}")
                self.assertEqual((updated['name'], updated['version']), ('Sconto aggiornato', condition['version'] + 1))
                updated_version, = self.req(f"{self.croute}/{condition['id']}/versions")['items']
                self.assertEqual(updated_version['value'], '11')
                actions.get_by_role('button', name=f"{labels['edit']} DISC-WEB · Sconto aggiornato", exact=True).click()
                dialog.get_by_role('textbox', name='Nome', exact=True).fill('Sconto browser')
                dialog.get_by_role('textbox', name='Valore (%)', exact=True).fill('12.345678')
                dialog.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                confirmation = self.page.get_by_role('alertdialog', name=self.messages['publishOnSave']['title'])
                confirmation.get_by_role('button', name=self.messages['app']['cancel'], exact=True).click()
                self.assertEqual(self.req(f"{self.croute}/{condition['id']}")['version'], updated['version'])
                expect(dialog.get_by_role('textbox', name='Nome', exact=True)).to_have_value('Sconto browser')
                dialog.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                with self.page.expect_response(lambda r: r.request.method == 'POST' and urlsplit(r.url).path.endswith('/publish')) as publication:
                    confirmation.get_by_role('button', name=self.messages['publishOnSave']['publish'], exact=True).click()
                self.assertEqual(publication.value.status, 200, publication.value.text())
                expect(dialog).to_have_count(0)
                actions.get_by_role('button', name=f"{labels['details']} DISC-WEB · Sconto browser", exact=True).click()
                expect(dialog.get_by_role('textbox', name='Nome', exact=True)).to_have_value('Sconto browser')
                expect(dialog.get_by_role('table').get_by_text(labels['PUBLISHED'], exact=True)).to_be_visible()
                version, = self.req(f"{self.croute}/{condition['id']}/versions")['items']
                self.assertEqual((version['status'], version['value']), ('PUBLISHED', '12.345678'))
                expect(dialog.get_by_role('button', name=labels['publish'], exact=True)).to_have_count(0)
                self.page.keyboard.press('Escape')
                expect(amount).to_have_text('12,345678%')
                expect(new_version).to_be_enabled()
                expect(actions.get_by_role('button', name=f"{labels['delete']} DISC-WEB · Sconto browser", exact=True)).to_have_count(0)
                new_version.click()
                expect(dialog.get_by_role('heading', name=labels['add'], exact=True)).to_be_visible()
                self.page.keyboard.press('Escape')
                policy.get_by_role('tab', name='Audit', exact=True).click()
                audit_labels = self.messages['auditChanges']
                events = policy.get_by_role('row').filter(has_text='DISC-WEB · Sconto browser')
                for action, field, before, after in (
                    ('audit_create', labels['name'], audit_labels['absent'], 'Sconto browser'),
                    ('audit_publish', audit_labels['fields']['status'], labels['DRAFT'], labels['PUBLISHED']),
                ):
                    event = events.filter(has=self.page.get_by_role('cell', name=labels[action], exact=True))
                    details = event.locator('details')
                    details.get_by_text(audit_labels['details'], exact=True).click()
                    change = details.locator('dl > div').filter(has=self.page.get_by_text(field, exact=True))
                    values = change.locator('dd > span')
                    expect(values.first).to_be_visible()
                    expect(values).to_have_text([f"{audit_labels['previous']}: {before}", f"{audit_labels['next']}: {after}"])
                    details.get_by_text(audit_labels['details'], exact=True).click()
                policy.get_by_role('tab', name='Generale', exact=True).click()
                expect(policy.get_by_role('textbox', name='Nome', exact=True)).to_have_value('Policy browser')
                self.assertEqual(self.req(self.proute)['name'], 'Policy')
                policy.get_by_role('button', name=self.messages['app']['save'], exact=True).click()
                expect(policy.get_by_role('heading', name='Policy browser')).to_be_visible()
                self.assertEqual(self.req(self.proute)['name'], 'Policy browser')
                incomplete = self.condition(self.draft(criteria=[]), code='NO-CRITERIA', name='Bozza senza criteri')
                policy.get_by_role('tab', name='Condizioni', exact=True).click()
                policy.get_by_role('button', name=f"{labels['details']} NO-CRITERIA · Bozza senza criteri", exact=True).click()
                incomplete_actions = dialog.get_by_role('row').filter(has_text=labels['DRAFT']).locator('td[data-kind="actions"]')
                expect(incomplete_actions.get_by_role('button', name=labels['publish'], exact=True)).to_be_disabled()
                expect(dialog.get_by_text(labels['pricing_criteria_required'], exact=True)).to_be_visible()
                self.page.keyboard.press('Escape')
                policy.get_by_role('button', name=f"{labels['delete']} NO-CRITERIA · Bozza senza criteri", exact=True).click()
                dialog.get_by_role('button', name=labels['delete'], exact=True).click()
                expect(dialog).to_have_count(0)
                self.assertFalse(any(row['id'] == incomplete['id'] for row in self.req(self.croute)['items']))
                self.page.screenshot(path=str(self.fixture.EVIDENCE/'pricing-policy-audit.png'))
            finally:
                context.unroute_all(behavior='wait')
                context.close()
                browser.close()


def suite(root, credentials, fixture, state):
    cls = PricingConditionsHttp
    cls.root, cls.credentials, cls.fixture, cls.state = root, credentials, fixture, state
    methods = [name for name in cls.__dict__ if name.startswith('test_')]
    return unittest.TestSuite(cls(name) for name in methods)
