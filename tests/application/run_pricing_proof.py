"""Prova Pricing con cookie reali su rete Docker isolata e DB effimero."""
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
    parser.add_argument('--items', action='store_true', help='Verifica anche le API di Pricing Fase 2')
    parser.add_argument('--conditions', action='store_true', help='Verifica anche le API di Pricing Fase 3')
    parser.add_argument('--assignments', action='store_true', help='Verifica anche le assegnazioni di Pricing Fase 4')
    parser.add_argument('--determination', action='store_true', help='Verifica HTTP dedicata alla determinazione Pricing Fase 5')
    parser.add_argument('--calculation', action='store_true', help='Verifica dedicata al calcolo Pricing Fase 6')
    options = parser.parse_args()
    for image in filter(None, (options.backend_image, options.frontend_image)):
        fixture.docker('image', 'inspect', image)
    fixture.SCOPE = 'enginia360-pricing-proof-' + uuid4().hex[:10]
    fixture.DB, fixture.API, fixture.WEB = (fixture.SCOPE + '-' + part for part in ('db','api','web'))
    fixture.NETWORK, fixture.INGRESS = fixture.SCOPE, fixture.SCOPE + '-ingress'
    fixture.ORIGIN = 'https://pricing.invalid'
    fixture.EVIDENCE = fixture.EVIDENCE.parent / fixture.SCOPE
    try:
        state = fixture.start(SimpleNamespace(backend_image=options.backend_image, frontend_image=options.frontend_image,
                              schema=str(fixture.ROOT/'database/foundation.sql'), migration=[]))
        install_transport(state)
        import test_pricing_http
        test_pricing_http.PricingHttp.root, test_pricing_http.PricingHttp.credentials = login_root()
        test_pricing_http.PricingHttp.fixture = fixture
        test_pricing_http.PricingHttp.state = state
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(test_pricing_http.PricingHttp)
        if options.determination:
            import test_pricing_determination_http
            suite = test_pricing_determination_http.suite(test_pricing_http.PricingHttp.root,
                test_pricing_http.PricingHttp.credentials, fixture, state)
        if options.calculation:
            import test_pricing_calculation_http
            suite = test_pricing_calculation_http.suite(test_pricing_http.PricingHttp.root,
                test_pricing_http.PricingHttp.credentials, fixture, state)
        if options.items:
            import test_pricing_items_http
            suite.addTests(test_pricing_items_http.suite(test_pricing_http.PricingHttp.root,
                test_pricing_http.PricingHttp.credentials, fixture, state))
        if options.conditions:
            import test_pricing_conditions_http
            suite.addTests(test_pricing_conditions_http.suite(test_pricing_http.PricingHttp.root,
                test_pricing_http.PricingHttp.credentials, fixture, state))
            from browser_catalog_pricing_classification import CatalogPricingBrowser
            CatalogPricingBrowser.root = test_pricing_http.PricingHttp.root
            CatalogPricingBrowser.credentials = test_pricing_http.PricingHttp.credentials
            CatalogPricingBrowser.fixture, CatalogPricingBrowser.state = fixture, state
            suite.addTest(CatalogPricingBrowser('test_commercial_codes_save_with_item_identity'))
        if options.assignments:
            import test_pricing_assignments_http
            suite.addTests(test_pricing_assignments_http.suite(test_pricing_http.PricingHttp.root,
                test_pricing_http.PricingHttp.credentials, fixture, state))
        return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1
    finally:
        if fixture.verify_target(fixture.API):
            logs = fixture.docker('logs', fixture.API)
            (fixture.EVIDENCE/'api.log').write_text(logs.stdout + logs.stderr)
        fixture.cleanup()
        path = fixture.EVIDENCE/'bootstrap.json'
        if path.is_file():
            path.unlink()


if __name__ == '__main__':
    raise SystemExit(main())
