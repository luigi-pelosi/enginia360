"""Verifica rollback applicativo e privilegi del ruolo database."""

import json
import os
from pathlib import Path
import subprocess
import unittest
import uuid

from test_api import Client


def sql(statement, check=True):
    return subprocess.run(
        ['docker', 'exec', '-i', os.environ.get('ENGINIA360_DB_CONTAINER', 'enginia360-foundation-db'), 'psql', '-U', 'postgres',
         '-d', os.environ.get('ENGINIA360_DB_DATABASE', 'enginia360'), '-X', '-At', '-v', 'ON_ERROR_STOP=1'],
        input=statement, text=True, capture_output=True, check=check,
    )


@unittest.skipUnless(os.environ.get('ENGINIA360_TEST_CREDENTIALS'), 'Richiede account temporaneo')
class DatabaseSecurityTests(unittest.TestCase):
    def test_shared_crud_audits_persisted_business_changes(self):
        client = Client()
        credentials = json.loads(Path(os.environ['ENGINIA360_TEST_CREDENTIALS']).read_text())
        status, session = client.login(credentials)
        self.assertEqual(status, 200)
        assert isinstance(session, dict)
        key = uuid.uuid4().hex
        status, tenant = client.request('/api/data/tenants/save', 'POST', {
            'values': {'code': key, 'name': 'Audit tenant'},
        })
        self.assertEqual(status, 201, tenant)
        assert isinstance(tenant, dict)
        self.addCleanup(client.request, '/api/data/tenants/' + tenant['id'], 'DELETE')

        def event(resource, record, action, tenant_id):
            row = json.loads(sql(f"""
                SELECT row_to_json(e) FROM (
                    SELECT actor_id, tenant_id, created_at, details FROM foundation.audit_event
                    WHERE resource='{resource}' AND record_id='{record}' AND action='{action}'
                ) e
            """).stdout)
            self.assertEqual(row['actor_id'], session['id'])
            self.assertEqual(row['tenant_id'], tenant_id)
            self.assertIsNotNone(row['created_at'])
            self.assertIsInstance(row['details'], dict)
            return row['details']

        with self.subTest('tenant provenance'):
            details = event('tenants', tenant['id'], 'create', None)
            self.assertIn('before', details)
            self.assertIsNone(details['before'])
            self.assertEqual(details['after']['code'], key)
            self.assertIn('users.create', details['permissionCatalog'])

        query = '?tenantId=' + tenant['id']
        status, user = client.request('/api/data/users' + query, 'POST', {
            'username': 'audit-' + key, 'first_name': '  Audit  ', 'last_name': 'User',
            'email': 'audit@example.invalid',
        })
        self.assertEqual(status, 201, user)
        assert isinstance(user, dict)
        path = '/api/data/users/' + user['id']
        self.addCleanup(client.request, path + query, 'DELETE')
        with self.subTest('create'):
            details = event('users', user['id'], 'create', tenant['id'])
            self.assertIsNone(details['before'])
            self.assertEqual(details['after']['first_name'], 'Audit')
            self.assertEqual(details['after']['preferred_language'], 'it')
            self.assertIsNone(details['after']['phone_number'])
            self.assertEqual(details['actor']['firstName'] + ' ' + details['actor']['lastName'], session['displayName'])

        status, body = client.request(path + '/save' + query, 'PUT', {
            'values': {'first_name': '  Renamed  ', 'phone_number': '12345', 'is_enabled': True},
        })
        self.assertEqual(status, 200, body)
        self.assertEqual(client.request(path + query, 'DELETE')[0], 204)
        with self.subTest('update'):
            details = event('users', user['id'], 'update', tenant['id'])
            self.assertEqual(details['before'], {'first_name': 'Audit', 'phone_number': None})
            self.assertEqual(details['after'], {'first_name': 'Renamed', 'phone_number': '12345'})
        with self.subTest('delete'):
            details = event('users', user['id'], 'delete', tenant['id'])
            self.assertEqual(details['before']['first_name'], 'Renamed')
            self.assertEqual(details['record']['name'], 'Renamed User')
            self.assertIsNone(details['after'])
            self.assertFalse({'password_hash', 'security_stamp', 'is_super_admin'} & details['before'].keys())

        self.assertEqual(client.request('/api/data/audit-event' + query)[0], 404)

    def test_audit_failure_rolls_back_business_insert(self):
        client = Client()
        credentials = json.loads(Path(os.environ['ENGINIA360_TEST_CREDENTIALS']).read_text())
        self.assertEqual(client.login(credentials)[0], 200)
        code = 'qa-atomic-' + uuid.uuid4().hex
        sql("""
            CREATE FUNCTION foundation.verification_reject_audit() RETURNS trigger
            LANGUAGE plpgsql AS $$ BEGIN
                IF NEW.resource='tenants' AND NEW.action='create' THEN
                    RAISE EXCEPTION 'Verifica rollback audit';
                END IF;
                RETURN NEW;
            END $$;
            CREATE TRIGGER verification_reject_audit BEFORE INSERT ON foundation.audit_event
            FOR EACH ROW EXECUTE FUNCTION foundation.verification_reject_audit();
        """)
        try:
            status, body = client.request('/api/data/tenants', 'POST', {'code': code, 'name': 'Verifica atomicità'})
            self.assertEqual(status, 500)
            self.assertEqual(body, {'code': 'server_error'})
            self.assertEqual(sql(f"SELECT count(*) FROM foundation.tenant WHERE code='{code}'").stdout.strip(), '0')
        finally:
            sql('DROP TRIGGER verification_reject_audit ON foundation.audit_event; DROP FUNCTION foundation.verification_reject_audit();')

    def test_runtime_role_cannot_alter_audit_or_schema(self):
        for statement in (
            'SELECT * FROM foundation.audit_event LIMIT 1',
            'UPDATE foundation.audit_event SET action=action',
            'DELETE FROM foundation.audit_event',
            'TRUNCATE foundation.audit_event',
            'CREATE TABLE foundation.verification_forbidden (id integer)',
        ):
            with self.subTest(statement=statement):
                result = sql('BEGIN; SET LOCAL ROLE enginia360_app; ' + statement + '; ROLLBACK;', check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('permission denied', result.stderr)


if __name__ == '__main__':
    unittest.main()
