import os
import tempfile
import unittest
from decimal import Decimal
from unittest.mock import patch

from pydantic import ValidationError

from radar.provider_contracts import ResearchResult
from radar.provider_evidence import find_leads, provider_materials
from radar.provider_settings import cost, reservation
from radar.providers import search_sources, structured_schema
from radar.contracts import ResearchQuery
from radar.extraction import Material
from radar.evaluation import RECURRING, TRADING, USD_MONTH
from radar.audit import money_mentions
from radar.legal import RU_LICENSE, verified_license_edition
from radar.audit import fragment
from radar.opportunities import gate_new_scope
from radar.secrets import seal, unseal


def example():
    return {"research": {"candidates": [{"company": "Example", "website": "https://example.com/",
        "description": "Project management software for teams", "location": "United States", "industry": "B2B SaaS",
        "sources": [{"url": "https://example.com/pricing", "kind": "pricing", "quote": "Invented quote"}]}]},
        "response_id": "response-test", "source_ids": {"https://example.com/pricing": ["ws_1"]}}


class ProviderTests(unittest.TestCase):
    def test_ledger_avoids_double_charging_reasoning_and_cached_input(self):
        amount = cost("gpt-6.2-sol", 1000, 250, 500, 2)
        self.assertEqual(amount, Decimal(".026525"))
        self.assertGreater(reservation("gpt-6.2-sol", 1000, 500, 2), amount)

    def test_ciphertext_reopens_with_same_master_and_master_survives_reload(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"RADAR_SECRETS_DIR": directory}):
            cipher = seal("fixture-secret")
            self.assertNotIn(b"fixture-secret", cipher)
            self.assertEqual(unseal(cipher), "fixture-secret")
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"RADAR_SECRETS_DIR": directory}):
            self.assertEqual(unseal(cipher), "")

    def test_strict_schema_required_and_keeps_model_input_bounded(self):
        schema = structured_schema(ResearchResult)
        self.assertEqual(schema["required"], ["candidates"])
        self.assertFalse(schema["additionalProperties"])
        with self.assertRaises(ValidationError):
            ResearchResult.model_validate({"candidates": [{}]})
        candidate = schema["$defs"]["CandidateLead"]
        self.assertIn("analysis", candidate["required"])
        self.assertIsNone(ResearchResult.model_validate(example()["research"]).candidates[0].analysis)

    def test_openai_skips_urls_absent_from_search_metadata(self):
        bundle = example()
        query = ResearchQuery(topic="Project management")
        bundle["source_ids"] = {}
        self.assertEqual(find_leads(bundle, query, [], [])[0], [])
        bundle = example()
        self.assertEqual(len(find_leads(bundle, query, [], ["Example"])[0]), 1)
        bundle["research"]["candidates"][0]["location"] = "Атланта, США"
        self.assertEqual(find_leads(bundle, query, [], ["Example"])[0][0].market, "США")
        bundle["research"]["candidates"][0]["company"] = "Example, S.L."
        self.assertEqual(len(find_leads(bundle, query, [], ["Example"])[0]), 1)
        self.assertEqual(find_leads(bundle, query, [], ["Example Partners"])[0], [])

    def test_round_qualification_does_not_hide_reported_valuation(self):
        self.assertEqual(list(money_mentions("Example's post-money valuation after this financing round is $935 million.")),
                         [("valuation", 935.0)])
        self.assertEqual(list(money_mentions("Example raised $135 million in Series C.")),
                         [("funding", 135.0)])

    def test_false_quote_does_not_replace_downloaded_document(self):
        bundle = example()
        query = ResearchQuery(topic="Project management")
        catalog, refs = find_leads(bundle, query, [], [])
        candidate = catalog[0]
        material = Material("https://example.com/pricing", "Plans", "Published monthly plan: USD 40 per month.", "pricing")
        with patch("radar.provider_evidence.collect_url", return_value=(material, [])):
            results, traces = provider_materials(candidate, query, refs[candidate.key], "openai", bundle["source_ids"])
        self.assertEqual(results, [material])
        self.assertEqual(traces[0]["quoteStatus"], "unverified")

    def test_tool_sources_keep_ids_and_remove_tracking(self):
        output = [{"type": "web_search_call", "id": "ws_42", "action": {"sources": [
            {"url": "https://example.com/pricing?utm_campaign=x"}, {"url": "not-a-url"}]}}]
        self.assertEqual(search_sources(output), {"https://example.com/pricing": ["ws_42"]})

    def test_detector_recognizes_execution_via_connected_broker_and_seat_subscription(self):
        trading = "You can connect your account, and execute trades directly on TradingView."
        self.assertIsNotNone(TRADING.search(trading))
        self.assertIsNone(TRADING.search("You can analyze prices on TradingView."))
        self.assertIsNotNone(RECURRING.search("$10 / seat / mo"))
        self.assertEqual(USD_MONTH.search("$10 / seat / mo")[1], "10")

    def test_scope_accepts_only_observed_effective_license_edition(self):
        statute = "99-ФЗ (ред. от 04.08.2026) Статья 12. Перечень видов деятельности, на которые требуются лицензии."
        self.assertEqual(verified_license_edition([Material(RU_LICENSE, "99-ФЗ", statute, "registry")]), "2026-08-04")
        self.assertIsNone(verified_license_edition([Material("https://example.com", "99-ФЗ", statute, "registry")]))
        self.assertIsNone(verified_license_edition([Material(RU_LICENSE, "99-ФЗ", statute + " Вступает в силу позже.", "registry")]))

    def test_scoped_license_check_requires_full_current_official_inventory(self):
        statute = ("99-ФЗ (ред. от 04.08.2026) Статья 12. Перечень видов деятельности, на которые требуются лицензии.\n"
                   "1. В соответствии с настоящим Федеральным законом лицензированию подлежат следующие виды деятельности:\n"
                   + "\n".join(f"{number}) Тестовый пункт;" for number in range(1, 60)) + "\n"
                   "2. Положениями о лицензировании устанавливаются работы.\n"
                   "3. Введение лицензирования иных видов деятельности возможно только путем внесения изменений"
                   " в предусмотренный настоящим Федеральным законом перечень видов деятельности, на которые требуются лицензии.")
        product = Material("https://example.com/forms", "Forms", "Create online forms for business teams.", "company")
        opportunity = {"key": "form-intake", "jurisdiction": "Россия",
                       "productEvidence": fragment(product, "sample", product.text),
                       "rules": [{"effectiveEdition": "2026-08-04", "category": "licensing"}],
                       "commercialModel": {"tariffEvidence": []}, "comparable": {"status": "needs_review"}}
        checks = [{"result": "review"} for _ in range(5)]
        truncated = Material(RU_LICENSE, "99-ФЗ", statute.replace("59) Тестовый пункт;", ""), "registry")
        unofficial = Material("https://example.com/law", "99-ФЗ", statute, "registry")
        official = Material(RU_LICENSE, "99-ФЗ", statute, "registry")
        gate_new_scope(checks, opportunity, [truncated, unofficial], "sample")
        self.assertEqual(checks[0]["result"], "review")
        gate_new_scope(checks, {**opportunity, "key": "code-review"}, [official], "sample")
        self.assertEqual(checks[0]["result"], "review")
        gate_new_scope(checks, opportunity, [official], "sample")
        self.assertEqual(checks[0]["result"], "passed")
        self.assertEqual(len(checks[0]["evidence"]), 3)
