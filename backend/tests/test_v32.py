from decimal import Decimal
from io import BytesIO
import unittest
from unittest.mock import patch

from openpyxl import load_workbook
from pydantic import ValidationError

from radar.exports import csv_file, worksheet_file
from radar.legal import RU_LICENSE, license_inventory_proof
from radar.provider_evidence import legal_material
from radar.provider_settings import ASTRA, DEFAULT_MODEL, MODELS, ProviderError, ProviderSettings, cost
from radar.providers import OpenAIProvider
from radar.workspace import WorkspaceData


class FinalAcceptanceTests(unittest.TestCase):
    def test_astra_is_explicit_and_four_times_the_standard_sol_rate(self):
        self.assertIn(ASTRA, MODELS)
        self.assertEqual(len(MODELS), 4)
        self.assertEqual(ProviderSettings().primaryModel, DEFAULT_MODEL)
        self.assertEqual(ProviderSettings(deepModel=ASTRA).deepModel, ASTRA)
        self.assertEqual(cost(ASTRA, 1000, 0, 1000, 0), Decimal("0.048"))
        with (
            patch("radar.providers.settings.credentials", return_value=("fake", "test", {"availableModels": MODELS})),
            patch("radar.providers.settings.get", return_value=ProviderSettings()),
            patch("radar.providers.request") as request,
        ):
            with self.assertRaises(ProviderError):
                OpenAIProvider().research({"id": "test", "payload": {"model": ASTRA}})
            request.assert_not_called()

    def test_versioned_real_law_copy_contains_verified_provisions(self):
        saved = legal_material(RU_LICENSE, 1)
        self.assertNotEqual(saved.url, RU_LICENSE)
        self.assertEqual(saved.kind, "registry")
        self.assertIsNotNone(license_inventory_proof(saved))

    def test_spreadsheet_exports_preserve_cyrillic_numbers_and_inert_text(self):
        rows = [("Досье", "Оценка"), ("=2+2", 67), ("Проект", None)]
        csv = csv_file(rows).decode("utf-8-sig")
        self.assertIn("'=2+2;67", csv)
        sheet = load_workbook(BytesIO(worksheet_file(rows))).active
        self.assertEqual(sheet["A3"].value, "Досье")
        self.assertEqual(sheet["A4"].data_type, "s")
        self.assertEqual(sheet["B4"].value, 67)
        self.assertEqual(sheet["A5"].value, "Проект")
        self.assertIsNone(sheet["B5"].value)

    def test_workspace_rejects_demo_ids_and_invalid_weights(self):
        with self.assertRaises(ValidationError):
            WorkspaceData(favorites=["vr-001"])
        with self.assertRaises(ValidationError):
            WorkspaceData(weights=(30, 30, 30, 30, 30, 30))
