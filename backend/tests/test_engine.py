import unittest
from datetime import date
import os
from unittest.mock import MagicMock, patch

from radar.contracts import Finding, ResearchQuery
from radar.discovery import Candidate, directory, discover, search_articles
from radar.evaluation import analyze_evidence, final_outcome, niche_duplicate, normalize_niche
from radar.extraction import Material
from radar.public_web import FetchError, Response, public_target
from radar.workflow import describe
from radar.audit import fragment, money_mentions
from radar.mature import article_url
from radar.search import HN, SEARXNG, SearchResult, lookup, search_query, _HOLD, _NEXT
from radar.opportunities import classify_evidence, gate_new_scope, scope_for


class NicheIdentityTests(unittest.TestCase):
    def test_normalizes_word_order_and_plural(self):
        self.assertTrue(niche_duplicate(normalize_niche("Invoice Automation"), normalize_niche("automation invoices")))

    def test_different_workflows_are_distinct(self):
        self.assertFalse(niche_duplicate(normalize_niche("Invoice Automation"), normalize_niche("Recruitment Automation")))


class EvidenceTests(unittest.TestCase):
    candidate = Candidate("example.com", "Example", "https://www.ycombinator.com/companies/example",
                          "https://example.com", "Software for accounting", "US", "США", "B2B SaaS")
    query = ResearchQuery(topic="accounting", audience="B2B")

    def test_investment_amount_is_not_valuation(self):
        reports = [Material("https://example.org/article", "Finance", "Example raised $400 million.",
                            "publication", date.today().isoformat())]
        checks, details, _ = analyze_evidence(self.candidate, reports, self.query, "sample")
        self.assertIsNone(details["valuation"])
        self.assertEqual(checks[4]["result"], "review")

    def test_conflicting_valuations_require_review(self):
        reports = [Material(f"https://{host}/article", "Finance", f"Example was valued at ${number} million.",
                            "publication", date.today().isoformat())
                   for host, number in [("example.org", 400), ("example.net", 600)]]
        checks, details, _ = analyze_evidence(self.candidate, reports, self.query, "sample")
        self.assertIsNone(details["valuation"])
        self.assertTrue(checks[4]["contradictions"])
        self.assertEqual(len(checks[4]["evidence"]), 2)

    def test_single_valuation_is_a_financial_observation(self):
        source = Material("https://example.net/article", "Finance", "Example was valued at $400 million.",
                          "publication", date.today().isoformat())
        checks, details, _ = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[4]["result"], "review")
        self.assertIsNone(details["valuation"])
        self.assertEqual(details["financialFacts"][0]["amountMillions"], 400)

    def test_one_dated_official_valuation_supports_threshold(self):
        source = Material("https://example.com/blog/round", "Example Series D",
                          "Example raised $20 million at a $450 million valuation, doubling its previous $225 million valuation.",
                          "company", date.today().isoformat())
        checks, details, _ = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[4]["result"], "passed")
        self.assertEqual(details["valuation"], 450)
        self.assertNotIn("$225 million", checks[4]["evidence"][0]["quote"])

    def test_trading_decision_requires_product_implementation(self):
        generic = Material("https://example.com/about", "About", "Read our editorial about trading software for teams.", "company")
        product = Material("https://example.com/features", "Features", "Trade directly on our charts with fully verified brokers.", "company")
        self.assertNotEqual(analyze_evidence(self.candidate, [generic], self.query, "sample")[0][3]["result"], "rejected")
        self.assertEqual(analyze_evidence(self.candidate, [generic, product], self.query, "sample")[0][3]["result"], "rejected")

    def test_self_description_of_commission_free_trading_app_is_in_scope(self):
        source = Material("https://example.com/about", "About", "Sign up for a commission-free investing and trading app.", "company")
        self.assertEqual(analyze_evidence(self.candidate, [source], self.query, "sample")[0][3]["result"], "rejected")

    def test_own_subscription_is_insufficient_when_customer_funds_are_ambiguous(self):
        software = Material("https://example.com/about", "About", "Accounting software for business teams. Transfer money between bank accounts.", "company")
        tariff = Material("https://example.com/pricing", "Prices", "Paid subscription. You pay fees for access. Plans cost $20 per month.", "pricing")
        checks, _, _ = analyze_evidence(self.candidate, [software, tariff], self.query, "sample")
        self.assertEqual(checks[1]["result"], "passed")
        self.assertEqual(checks[2]["result"], "review")

    def test_custody_exclusion_does_not_contradict_lending(self):
        source = Material("https://example.com/offer", "Offer", "We issue loans to business customers. We do not hold client funds.", "company")
        checks, _, _ = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[2]["result"], "rejected")

    def test_customer_money_safeguarding_is_custody_even_without_lending(self):
        source = Material("https://example.com/help/safeguarding", "Balances",
                          "We safeguard your money in separate accounts. We do not lend money.", "company")
        checks, _, _ = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[2]["result"], "rejected")

    def test_absence_does_not_pass_and_explicit_rejection_wins(self):
        checks, _, _ = analyze_evidence(self.candidate, [], self.query, "sample")
        self.assertEqual(final_outcome(checks), "review")
        material = Material("https://example.com/offer", "Offer", "We issue loans to any business customer.", "company")
        checks, _, _ = analyze_evidence(self.candidate, [material], self.query, "sample")
        self.assertEqual(final_outcome(checks), "rejected")

    def test_language_model_cannot_supply_a_url(self):
        with self.assertRaises(ValueError):
            Finding.model_validate({"quote_index": 0, "complexity": "low", "url": "https://unverified.example"})

    def test_usage_period_alone_does_not_confirm_recurring_payment(self):
        source = Material("https://example.com/pricing", "Pricing", "Includes 300 tasks per month.", "pricing")
        checks, _, _ = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[1]["result"], "review")
        paid = Material(source.url, source.title, "The Starter plan costs $25 per month.", source.kind)
        checks, _, _ = analyze_evidence(self.candidate, [paid], self.query, "sample")
        self.assertEqual(checks[1]["result"], "passed")

    def test_free_plan_does_not_confirm_recurring_revenue(self):
        source = Material("https://example.com/pricing", "Prices", "Free plan: $0 per month.", "pricing")
        checks, _, price = analyze_evidence(self.candidate, [source], self.query, "sample")
        self.assertEqual(checks[1]["result"], "review")
        self.assertEqual(price, {})

    def test_workflow_labels_follow_the_published_product_not_a_prompt_example(self):
        api = describe("API & SDK for RCS (the next-generation of texting)")
        library = describe("Open-source data observability for data teams")
        self.assertIn("RCS", api.title)
        self.assertNotEqual(api.niche, library.niche)
        self.assertEqual(describe("Amazon Level Logistics for eCommerce Companies").niche,
                         describe("Fulfillment services for merchants").niche)

    def test_workflow_has_a_russian_title_when_only_sector_is_known(self):
        workflow = describe("Systems for managing clinical schedules and hospital records", sector="HR Tech", company="Example")
        self.assertIn("Кадровые инструменты", workflow.title)
        self.assertIn("Example", workflow.title)
        self.assertIn("clinical", workflow.niche)


class ProviderTests(unittest.TestCase):
    def setUp(self):
        lookup.cache_clear()
        _HOLD.clear()
        _NEXT.clear()

    @patch("radar.discovery.time.sleep")
    @patch("radar.discovery.request", side_effect=[FetchError("time_limit"), Response("example", 200, "application/json", b"[]")])
    def test_slow_catalog_download_is_retried(self, request, _sleep):
        self.assertEqual(directory(-1), [])
        self.assertEqual(request.call_count, 2)

    def test_candidate_duplicates_are_removed_and_cis_is_excluded(self):
        example = {"name": "Example", "status": "Active", "website": "https://example.com",
                   "url": "https://www.ycombinator.com/companies/example", "all_locations": "United States",
                   "one_liner": "B2B software for customer support and analytics", "tags": ["SaaS"]}
        records = [example, {**example}, {**example, "website": "https://example.org", "all_locations": "Казахстан"}]
        self.assertEqual(len(discover(ResearchQuery(topic="software"), ["software", "support"], records)), 1)

    @patch("radar.search.request", side_effect=FetchError("network_failure"))
    def test_article_search_reports_unavailable_provider(self, _request):
        with patch.dict(os.environ, {"SEARXNG_URL": ""}), self.assertRaisesRegex(FetchError, "article_search_unavailable"):
            search_articles("Company")

    def test_empty_or_blocked_searxng_switches_to_independent_provider(self):
        for status in ("empty", "blocked", "limited", "unavailable"):
            self.setUp()
            with self.subTest(status=status), patch.object(SEARXNG, "search", return_value=SearchResult(status)), patch.object(
                HN, "search", return_value=SearchResult("ok", ("https://example.org/article",))
            ) as fallback:
                urls, traces = search_query("Example funding details", 0, fallback="Example valuation")
                self.assertEqual(urls, ("https://example.org/article",))
                self.assertEqual([item["status"] for item in traces], [status, "ok"])
                fallback.assert_called_once_with("Example valuation", "en-US")

    def test_mature_index_accepts_both_absolute_and_relative_article_urls(self):
        expected = "https://en.wikipedia.org/wiki/Example"
        self.assertEqual(article_url(["/wiki/Example"]), expected)
        self.assertEqual(article_url(["https://example.net/wiki/Example", expected]), expected)

    def test_rejects_non_web_and_literal_targets(self):
        for value in ("file:///etc/hosts", "http://127.0.0.1/", "https://app.example:5000", "https://a:b@app.example/"):
            with self.subTest(value=value), self.assertRaises(FetchError):
                public_target(value)


class V2AuditTests(unittest.TestCase):
    def test_exact_fragment_retains_whitespace_and_rejects_an_invented_quote(self):
        source = Material("https://example.test/", "Press", "Pay monthly\nfor the listed plans.", "pricing")
        verified = fragment(source, "sample", "Pay monthly for the listed plans.")
        self.assertIn(verified["quote"], source.text)
        self.assertIsNone(fragment(source, "sample", "Pay annually for the listed plans."))

    def test_funding_and_post_money_valuations_are_separated(self):
        text = "Example raised $3.5 billion at a $61.5 billion post-money valuation."
        self.assertEqual(dict(money_mentions(text)), {"funding": 3500.0, "valuation": 61500.0})

class ScopeTests(unittest.TestCase):
    def test_distinct_workflows_require_first_party_product_evidence(self):
        candidate = EvidenceTests.candidate
        materials = [
            Material("https://example.com/product/voice", "Voice", "Generate realistic speech from text in one user interface.", "company"),
            Material("https://example.com/product/design", "Design", "Create interactive prototypes for design teams.", "company"),
            Material("https://elsewhere.net/overview", "Inventory", "Inventory management for teams who import stock levels.", "company"),
        ]
        self.assertEqual({match[0].key for match in classify_evidence(candidate, materials, "sample")},
                         {"speech-production", "interface-prototype"})

    def test_valuation_and_unrelated_tariff_do_not_approve_a_scoped_hypothesis(self):
        candidate = EvidenceTests.candidate
        source = Material("https://example.com/product/voice", "Voice", "Turn text-to-speech into editable audio.", "company")
        proof = fragment(source, "sample", source.text)
        checks = [{"index": n, "result": "passed", "evidence": [proof]} for n in range(5)]
        opportunity = scope_for(candidate, [source], checks, "sample", "Подписка", "Россия")
        self.assertEqual(opportunity["comparable"]["status"], "needs_review")
        self.assertEqual(opportunity["moneyFlow"]["kind"], "assumption")
        gate_new_scope(checks, opportunity)
        self.assertEqual([item["result"] for item in checks], ["review", "review", "review", "passed", "review"])


if __name__ == "__main__":
    unittest.main()
