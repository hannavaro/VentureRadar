import unittest

from radar.extraction import Material
from radar.provider_contracts import ResearchAnalysis
from radar.provider_evidence import company_aliases
from radar.rating import FACTOR_KEYS, factor_details, launch_phases, venture_score


class RatingTests(unittest.TestCase):
    def test_company_brand_and_legal_name_are_exact_aliases(self):
        self.assertEqual(company_aliases("1Password (AgileBits Inc.)"), {"1password", "agilebits"})
        self.assertFalse(company_aliases("1Password (AgileBits Inc.)") & company_aliases("Similar 1Password"))

    def test_six_independently_verified_components_and_required_checks(self):
        company_url = "https://product.example/business"
        competitor_url = "https://competitor.example/plans"
        buyer_line = "200 businesses use the business plan for $20 per month."
        competitor_line = "The rival plan costs $35 per month for enterprise teams."
        materials = [Material(company_url, "Business plan", buyer_line, "pricing"),
                     Material(competitor_url, "Competitor", competitor_line, "pricing")]
        proposal = ResearchAnalysis(
            title="Тест анализа", product="Рабочее ПО", buyer="Коммерческие команды",
            workflow="Собрать и обработать заявки", revenue="Платный доступ", hypothesis="Пилот по подписке",
            firstPayment="Оплатить доступ на месяц", stopCondition="Нет платного пилота",
            criterionNotes=["Основание критерия"] * 5,
            work=[{"title": title, "category": "backend", "hoursLow": 5, "hoursHigh": 10}
                  for title in ("Приём заявки", "Хранение заявки", "Отчёт по заявкам")],
            plan=[{"title": "Пилот", "startDay": 1, "endDay": 90, "tasks": ["Проверить спрос"],
                   "success": "Есть оплата", "stop": "Нет оплаты"}],
            factors=[{"kind": kind, "score": score, "rationale": f"Обоснование {kind}", "assumptions": [],
                      "missing": [], "evidence": [{"url": competitor_url if kind == "competition" else company_url,
                                                  "quote": competitor_line if kind == "competition" else buyer_line}]}
                     for kind, score in zip(FACTOR_KEYS, (80, 60, 70, 50, 90, 40))],
        )
        weights = (30, 20, 15, 15, 10, 10)
        checks = [{"result": "passed"} for _ in range(5)]
        plan = launch_phases(proposal)
        factors = factor_details(proposal, materials, "model", company_url, {"value": 20}, {"days": [8, 15]}, plan)
        self.assertTrue(all(factor["evidence"] and factor["confidence"] == "medium" for factor in factors))
        scores = [factor["score"] for factor in factors]
        self.assertEqual(venture_score(scores, weights, checks), 67)
        self.assertIsNone(venture_score(scores, weights, checks[:4] + [{"result": "review"}]))
        unsupported = factor_details(proposal, materials[:1], "model", company_url, {"value": 20}, {"days": [8, 15]}, plan)
        self.assertIsNone(venture_score([factor["score"] for factor in unsupported], weights, checks))
