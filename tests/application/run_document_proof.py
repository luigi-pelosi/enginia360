"""Accettazione DocumentManagement con cookie/CSRF e Chromium su risorse effimere."""
import argparse
from pathlib import Path
from types import SimpleNamespace
import unittest
from uuid import uuid4

import run_business_partner_proof as fixture
from tax_helpers import install_transport, login_root


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--backend-image', required=True)
    parser.add_argument('--frontend-image')
    parser.add_argument('--engine', action='store_true', help='Verifica numerazione e struttura sulla stessa istanza PostgreSQL effimera')
    parser.add_argument('--only', action='append', help='Esegue solo i metodi indicati')
    parser.add_argument('--schema', type=Path, default=fixture.ROOT / 'database/foundation.sql')
    args = parser.parse_args()
    fixture.SCOPE = 'enginia360-document-proof-' + uuid4().hex[:12]
    fixture.DB, fixture.API, fixture.WEB = (fixture.SCOPE + '-' + key for key in ('db', 'api', 'web'))
    fixture.NETWORK, fixture.INGRESS = fixture.SCOPE, fixture.SCOPE + '-ingress'
    fixture.ORIGIN = 'https://document.invalid'
    fixture.EVIDENCE = fixture.EVIDENCE.parent / fixture.SCOPE
    print(f'Evidenze: {fixture.EVIDENCE}', flush=True)
    try:
        state = fixture.start(SimpleNamespace(backend_image=args.backend_image, frontend_image=args.frontend_image,
                                              schema=args.schema, migration=[]))
        if args.engine:
            for command in ('self-test-documents-db', 'self-test-document-structure-db'):
                engine = fixture.docker('run', '--rm', '--network', fixture.NETWORK,
                                        '-e', 'DOCUMENT_DB_TESTS=true',
                                        '-e', 'ConnectionStrings__Database=Host=database;Database=enginia360;Username=enginia360_app',
                                        args.backend_image, command, check=False)
                print(engine.stdout + engine.stderr, flush=True)
                if engine.returncode:
                    return engine.returncode
        install_transport(state)
        import test_document_http as tests
        tests.DocumentHttp.root, tests.DocumentHttp.credentials = login_root()
        tests.DocumentHttp.fixture, tests.DocumentHttp.state = fixture, state
        cases = args.only or ['test_workshop_order_uses_sales_context', 'test_debit_notes_sales_number_and_supplier_protocol',
                              'test_setup_fallback_and_read_only_preview', 'test_exact_company_grant_and_revocation',
                              'test_central_purchasing_and_external_number',
                              'test_sales_restriction_replacement_and_tenant_isolation',
                              'test_audit_failure_rolls_back_configuration',
                              'test_structure_area_filters_types_and_rejects_cross_domain_preview',
                              'test_structure_workshop_order_preview_in_sales',
                              'test_structure_preview_filters_on_server_without_allocation',
                              'test_structure_preview_requires_exact_company_action_and_fresh_grant',
                              'test_company_customization_round_trip_and_preview',
                              'test_company_customization_reference_choices_and_permissions',
                              'test_company_customization_rejects_malformed_input_and_audits_changes',
                              'test_retired_subject_is_ignored_in_saved_rules_and_rejected_in_new_input',
                              'test_document_languages_use_supported_codes_and_tolerate_legacy_defaults',
                              'test_company_customization_purchase_profile_is_fresh_and_company_scoped']
        if args.frontend_image and not args.only:
            cases.extend(['test_browser_menu_and_types', 'test_browser_structure_layout_and_customer_preview',
                          'test_browser_company_customization_pages_and_operational_profile', 'test_browser_document_language_follows_interface_for_new_drafts'])
        suite = unittest.TestSuite(tests.DocumentHttp(name) for name in cases)
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        return 0 if result.wasSuccessful() and not result.skipped else 1
    finally:
        if fixture.verify_target(fixture.API):
            logs = fixture.docker('logs', fixture.API)
            (fixture.EVIDENCE / 'api.log').write_text(logs.stdout + logs.stderr)
        fixture.cleanup()
        (fixture.EVIDENCE / 'bootstrap.json').unlink(missing_ok=True)
        if any(fixture.verify_target(name) for name in (fixture.DB, fixture.API, fixture.WEB)):
            raise RuntimeError('Risorse DocumentManagement non rimosse')


if __name__ == '__main__':
    raise SystemExit(main())
