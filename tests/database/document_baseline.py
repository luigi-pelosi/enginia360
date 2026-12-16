"""Checkpoint precedente a DocumentManagement per gli oracoli storici e l'upgrade."""
from pathlib import Path

from database.sql_source import load_foundation_sql

DATABASE = Path(__file__).resolve().parents[2] / 'database'
DOCUMENT_ARCHIVE = DATABASE / 'migrations/archive/document'
STRUCTURE_PERMISSION_CODE = 'document-structure.preview'
DOCUMENT_PERMISSION_CODES = (
    'document-types.read',
    *(f'document-{domain}.{action}' for domain, actions in (
        ('company-settings', ('read', 'create', 'update')),
        ('sales-settings', ('read', 'create', 'update', 'delete')),
        ('purchasing-settings', ('read', 'create', 'update', 'delete')),
        ('series', ('read', 'create', 'update', 'delete')),
        ('sequences', ('read',)), ('allocations', ('read',)), ('simulation', ('simulate',)),
    ) for action in actions),
)


def pre_customization_baseline():
    source = load_foundation_sql()
    fragment = (DATABASE / 'document_company_customization.sql').read_text().rstrip('\n')
    if source.count(fragment) != 1:
        raise AssertionError('Impossibile ricostruire il checkpoint precedente alla personalizzazione')
    return source.replace(fragment, '', 1)


def pre_structure_baseline():
    """Ricostruisce la Foundation consolidata prima di Document Structure."""
    source = pre_customization_baseline()
    fragment = (DATABASE / 'document_structure.sql').read_text().rstrip('\n')
    if source.count(fragment) != 1:
        raise AssertionError('Impossibile ricostruire il checkpoint precedente a Document Structure')
    return source.replace(fragment, '', 1)


def pre_document_baseline():
    """Toglie solo il frammento documentale e il relativo ramo finito del CHECK."""
    source = pre_structure_baseline()
    fragment = (DATABASE / 'document_foundation.sql').read_text().rstrip('\n')
    clause = ' OR (code = ANY (ARRAY[' + ', '.join(f"'{code}'::text" for code in DOCUMENT_PERMISSION_CODES) + ']))),'
    if source.count(fragment) != 1 or source.count(clause) != 1:
        raise AssertionError('Impossibile ricostruire il checkpoint precedente a DocumentManagement')
    return source.replace(fragment, '', 1).replace(clause, '),', 1)
