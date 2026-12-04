"""Prova storica della prima migrazione documentale su un restore privato, mai sul DB sorgente."""
import argparse
import hashlib

from pathlib import Path
import re
import subprocess
import time
from uuid import uuid4


ROLE = re.compile(r'[a-z_][a-z0-9_]*\Z')
PERMISSIONS = tuple(sorted(
    f'{resource}.{action}'
    for resource, actions in {
        'document-types': ['read'],
        'document-company-settings': ['read', 'create', 'update'],
        'document-sales-settings': ['read', 'create', 'update', 'delete'],
        'document-purchasing-settings': ['read', 'create', 'update', 'delete'],
        'document-series': ['read', 'create', 'update', 'delete'],
        'document-sequences': ['read'],
        'document-allocations': ['read'],
        'document-simulation': ['simulate'],
    }.items() for action in actions
))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dump', type=Path, help='Checkpoint privato in formato pg_dump -Fc')
    parser.add_argument('migration', type=Path, help='20261202_documentmanagement.sql nell’archivio documentale')
    parser.add_argument('--role', action='append', default=[], help='Grantee preesistente, ricreato NOLOGIN')
    args = parser.parse_args()
    if args.dump.stat().st_mode & 0o077:
        parser.error('Il checkpoint deve essere leggibile solo dal proprietario')
    if any(not ROLE.fullmatch(role) for role in args.role):
        parser.error('Nome ruolo non valido')
    migration = args.migration.read_text()
    if migration.count('\nCOMMIT;') != 1 or not migration.rstrip().endswith('COMMIT;'):
        parser.error('È richiesto un unico COMMIT finale')
    marker = 'enginia360-document-restore-' + uuid4().hex[:12]
    cluster = ''

    def run(*cmd, **kwargs):
        return subprocess.run(['docker', *cmd], check=True, timeout=100, **kwargs)

    def query(statement, check=True):
        return subprocess.run(['docker', 'exec', '-i', cluster, 'psql', '-X', '-qAt', '-U', 'postgres',
                               '-d', 'enginia360', '-v', 'ON_ERROR_STOP=1'], input=statement, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check, timeout=90)

    def relation_names():
        return query("SELECT format('%I.%I',schemaname,tablename) FROM pg_tables "
                     "WHERE schemaname IN ('foundation','masterdata','taxmanagement','pricing') ORDER BY 1;").stdout.splitlines()

    def data_hash(tables, excluded_permissions=()):
        # Hash del flusso ordinato prima che raggiunga stdout; nessun dato sensibile nei log.
        fragments = []
        for table in tables:
            predicate = ''
            if table == 'foundation.permission' and excluded_permissions:
                predicate = ' WHERE code NOT IN (' + ','.join("'" + item + "'" for item in excluded_permissions) + ')'
            fragments.append(f"SELECT '{table}' AS relation, to_jsonb(r)::text COLLATE \"C\" AS data FROM {table} AS r{predicate}")
        source = 'COPY (' + ' UNION ALL '.join(fragments) + ' ORDER BY relation,data) TO STDOUT;'
        return hashlib.sha256(query(source).stdout.encode()).hexdigest()

    def metadata():
        return query("""
            SELECT c.oid,n.nspname,c.relname, c.relowner, c.relacl, c.relrowsecurity,c.relforcerowsecurity
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname IN ('foundation','masterdata','taxmanagement','pricing') ORDER BY c.oid;
            SELECT con.oid,con.conname,con.conrelid,pg_get_constraintdef(con.oid)
            FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace
            WHERE n.nspname IN ('foundation','masterdata','taxmanagement','pricing')
              AND NOT (con.conname='permission_system_code_check' AND con.conrelid='foundation.permission'::regclass)
            ORDER BY con.oid;
            SELECT p.oid,n.nspname,p.proname,p.proowner,p.proacl,pg_get_functiondef(p.oid)
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname IN ('foundation','masterdata','taxmanagement','pricing') ORDER BY p.oid;
        """).stdout

    try:
        cluster = run('run', '-d', '--name', marker, '--label', 'enginia360.scope=' + marker, '--network', 'none',
                      '--tmpfs', '/var/lib/postgresql', '--tmpfs', '/var/run/postgresql', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
                      '-e', 'POSTGRES_DB=enginia360', 'postgres:18.6-alpine3.24', stdout=subprocess.PIPE, text=True).stdout.strip()
        for _ in range(60):
            logs = run('logs', cluster, capture_output=True, text=True)
            if 'init process complete' in logs.stdout + logs.stderr and query('SELECT 1;', check=False).returncode == 0:
                break
            time.sleep(.5)
        else:
            raise RuntimeError('Cluster isolato non disponibile')
        query(';\n'.join('CREATE ROLE "' + role + '" NOLOGIN' for role in sorted({'enginia360_app', *args.role})) + ';')
        with args.dump.open('rb') as dump:
            run('exec', '-i', cluster, 'pg_restore', '-U', 'postgres', '-d', 'enginia360', '--exit-on-error', stdin=dump)
        tables = relation_names()
        before_data, before_metadata = data_hash(tables), metadata()
        before_check = query("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='foundation.permission'::regclass AND conname='permission_system_code_check';").stdout
        # Installa lo stesso frammento di psql del rilascio, rispettando la risoluzione di \\ir.
        for path, dest in ((args.migration, '/tmp/migrations/' + args.migration.name),
                           (args.migration.parent.parent / 'document.sql', '/tmp/document.sql')):
            run('exec', cluster, 'mkdir', '-p', '/tmp/migrations')
            run('cp', str(path), cluster + ':' + dest)
        dest = '/tmp/migrations/' + args.migration.name
        fault = migration.replace('\nCOMMIT;', '\nSELECT 1/0;\nCOMMIT;')
        run('exec', '-i', cluster, 'sh', '-c', 'tee /tmp/migrations/fault.sql >/dev/null', input=fault, text=True)
        refused = query('\\i /tmp/migrations/fault.sql\n', check=False)
        assert refused.returncode and 'division by zero' in refused.stderr, refused.stderr
        assert query("SELECT to_regnamespace('document') IS NULL;").stdout.strip() == 't'
        assert data_hash(tables) == before_data and metadata() == before_metadata
        assert query("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='foundation.permission'::regclass AND conname='permission_system_code_check';").stdout == before_check
        result = query('\\i ' + dest + '\n', check=False)
        assert not result.returncode, result.stderr
        permissions = query("SELECT DISTINCT code FROM foundation.permission WHERE code ~ '^document-[a-z-]+\\.[a-z]+$' ORDER BY code;").stdout.splitlines()
        assert tuple(permissions) == PERMISSIONS, permissions
        assert data_hash(tables, PERMISSIONS) == before_data
        assert query("SELECT count(*)=(SELECT count(*) FROM foundation.tenant)*19 FROM foundation.permission WHERE is_system AND is_enabled AND code LIKE 'document-%';").stdout.strip() == 't'
        assert metadata() == before_metadata
        assert query("SELECT count(*) FROM foundation.role_permission rp JOIN foundation.permission p ON p.tenant_id=rp.tenant_id AND p.id=rp.permission_id WHERE p.code LIKE 'document-%';").stdout.strip() == '0'
        assert query("SELECT count(*) FROM document.document_types;").stdout.strip() == '13'
        assert query("SELECT count(*) FROM pg_tables WHERE schemaname='document';").stdout.strip() == '9'
        print(f'Restore: {len(tables)} tabelle preesistenti invariate; rollback tardivo provato; 9 nuove tabelle, 13 tipi e {len(permissions)} definizioni senza grant.')
    finally:
        if cluster:
            info = run('inspect', '--format', '{{index .Config.Labels "enginia360.scope"}}', cluster, stdout=subprocess.PIPE, text=True)
            if info.stdout.strip() != marker:
                raise RuntimeError('Cluster fuori scope; cleanup rifiutato')
            run('rm', '-f', cluster, stdout=subprocess.DEVNULL)
            assert subprocess.run(['docker', 'inspect', cluster], capture_output=True).returncode != 0


if __name__ == '__main__':
    main()
