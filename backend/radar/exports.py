import csv
from copy import deepcopy
from io import BytesIO, StringIO
import json
import re
from typing import Literal
from xml.sax.saxutils import escape

from fastapi import APIRouter, HTTPException, Response

from . import storage
from .evaluation import final_outcome
from .rating import venture_score
from .workspace import read_workspace


router = APIRouter(prefix="/v1/export")
RESULTS = {"passed": "Прошла отбор", "review": "На проверке", "rejected": "Отклонена"}
ORIGINS = {"legacy-local": "Архив LIVE", "codex-mcp": "Codex MCP", "openai": "OpenAI"}
CRITERIA = ("Правовой статус запуска", "Регулярная выручка", "Финансовая роль",
            "Назначение продукта", "Стоимость сопоставимого бизнеса")
HEADERS = ("Бизнес-модель", "Аналог", "Рынок", "Отрасль", "Выручка", "Оценка аналога, USD млн",
           "Venture Score", "Статус", "Провайдер", "Дата", "Идентификатор")
FORMULA = re.compile(r"^[\s\ufeff]*[=+@-]|^[\t\r\n]")


def export_score(model, weights):
    live = model["live"]
    if live.get("decisionScope") == "legacy":
        return None
    return venture_score(live.get("scoreFactors") or [], weights, model["checks"])


def export_model(model):
    model = deepcopy(model)
    if estimate := model["live"].get("estimate"):
        estimate["ownerBudget"] = None
    return model


def model_row(model, weights):
    return (model["name"], model["analog"], model["market"], model["industry"], model["monetization"],
            model["valuation"], export_score(model, weights), RESULTS[final_outcome(model["checks"])],
            ORIGINS.get(model["live"].get("provider"), "Архив LIVE"), model["date"], model["id"])


def file(data, name, mime):
    return Response(content=data, media_type=mime,
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


def csv_file(rows):
    output = StringIO()
    writer = csv.writer(output, delimiter=";")
    for row in rows:
        writer.writerow(["'" + cell if isinstance(cell, str) and FORMULA.search(cell) else cell for cell in row])
    return output.getvalue().encode("utf-8-sig")


def worksheet_file(rows):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    book = Workbook()
    sheet = book.active
    sheet.title = "Каталог LIVE"
    sheet.append(["VentureRadar · Реальные исследования"])
    sheet["A1"].font = Font(name="Arial", size=14, bold=True, color="172B38")
    sheet.append([])
    for row in rows:
        sheet.append(row)
        for cell in sheet[sheet.max_row]:
            if isinstance(cell.value, str):
                cell.data_type = "s"
            is_header = sheet.max_row == 3
            cell.font = Font(name="Arial", size=10, bold=is_header, color="FFFFFF" if is_header else "172B38")
            cell.alignment = Alignment(vertical="top", wrap_text=is_header or cell.column in {1, 2})
            if is_header or sheet.max_row % 2 == 0:
                cell.fill = PatternFill("solid", fgColor="243D4A" if is_header else "EEF3F4")
    for index, width in enumerate((44, 28, 20, 20, 22, 21, 17, 22, 18, 14, 34), 1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.row_dimensions[3].height = 30
    sheet.freeze_panes = "C4"
    sheet.auto_filter.ref = f"A3:K{sheet.max_row}"
    output = BytesIO()
    book.save(output)
    return output.getvalue()


def document_file(model, sources, weights):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import Paragraph, SimpleDocTemplate

    pdfmetrics.registerFont(TTFont("RadarOnest", "/opt/radar-fonts/Onest.ttf"))
    base = ParagraphStyle("Base", fontName="RadarOnest", fontSize=9.5, leading=14,
                          textColor=colors.HexColor("#22353E"), spaceAfter=6, splitLongWords=True)
    heading = ParagraphStyle("Heading", parent=base, fontSize=14, leading=19, spaceBefore=12,
                             textColor=colors.HexColor("#183D37"), keepWithNext=True)
    title = ParagraphStyle("Title", parent=heading, fontSize=22, leading=27, spaceAfter=14)
    body = []

    def paragraph(text, style=base):
        if text:
            body.append(Paragraph(escape(str(text)), style))

    live = model["live"]
    analysis = live.get("researchAnalysis") or {}
    opportunity = live.get("opportunity") or {}
    source_map = {source["id"]: index for index, source in enumerate(sources, 1)}
    paragraph("VentureRadar · Досье LIVE")
    paragraph(model["name"], title)
    value = export_score(model, weights)
    paragraph(f'{model["analog"]} · {model["market"]} · {RESULTS[final_outcome(model["checks"])]}')
    paragraph(f'Venture Score · {value if value is not None else "недостаточно данных"} · {model["date"]}')
    paragraph(analysis.get("hypothesis") or model["reason"])
    paragraph("Продукт и покупатель", heading)
    paragraph(analysis.get("product") or model["problem"])
    paragraph(f'Покупатель · {model["buyer"]}. Механизм выручки · {model["monetization"]}.')
    paragraph(analysis.get("workflow"))
    paragraph("Обязательные критерии", heading)
    for name, check in zip(CRITERIA, model["checks"]):
        paragraph(f'{name} · {RESULTS[check["result"]]}. {check["explanation"]}')
        for evidence in check.get("evidence", [])[:2]:
            paragraph(f'[{source_map.get(evidence["sourceId"], "—")}] {evidence["quote"]}')
    paragraph("Расчёт запуска", heading)
    if estimate := live.get("estimate"):
        paragraph(f'Бюджет USD · {estimate["budget"][0]}–{estimate["budget"][1]}. Срок · {estimate["days"][0]}–{estimate["days"][1]} дней.')
        paragraph(estimate["assumption"])
    paragraph(analysis.get("revenue") or live.get("financeReason"))
    paragraph("Альтернативы и Venture Score", heading)
    for item in live.get("competitors", []):
        paragraph(f'{item["name"]} · {item["reason"]} · {item["url"]}')
    for factor in live.get("scoreEvidence", []):
        if factor["score"] is not None:
            paragraph(f'{factor["score"]}/100 · {factor["rationale"]}')
    paragraph("План до первой оплаты", heading)
    for phase in live.get("plan", []):
        paragraph(f'{phase["range"]} · {phase["title"]}')
        paragraph(" · ".join(phase["tasks"]))
        paragraph(f'Успех · {phase["success"]} Условие остановки · {phase["stop"]}')
    paragraph("Риски и ограничения", heading)
    paragraph(analysis.get("stopCondition"))
    paragraph("Прогнозы зависят от проверенных допущений. Правовая оценка предварительная и относится к объёму описанного пилота.")
    if opportunity.get("excludedOperations"):
        paragraph("За рамками пилота · " + " · ".join(opportunity["excludedOperations"]))
    paragraph("Источники", heading)
    for index, source in enumerate(sources, 1):
        paragraph(f'[{index}] {source["title"]} · {source.get("published") or source["collected"]} · {source["originalUrl"]}')
    output = BytesIO()
    SimpleDocTemplate(output, pagesize=A4, leftMargin=46, rightMargin=46, topMargin=42, bottomMargin=42,
                      title=model["name"], author="VentureRadar").build(body)
    return output.getvalue()


@router.get("/catalog/{format}")
def catalog(format: Literal["csv", "xlsx", "json"]):
    items = storage.visible_snapshot()["models"]
    weights = read_workspace()["data"]["weights"]
    filename = f"ventureradar-live.{format}"
    if format == "json":
        return file(json.dumps({"origin": "live", "weights": weights, "models": [export_model(item) for item in items]},
                               ensure_ascii=False).encode(), filename, "application/json")
    rows = [HEADERS, *(model_row(item, weights) for item in items)]
    if format == "csv":
        return file(csv_file(rows), filename, "text/csv")
    return file(worksheet_file(rows), filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@router.get("/models/{model_id}/{format}")
def dossier(model_id: str, format: Literal["pdf", "json"]):
    model = storage.visible_record("model", model_id)
    if not model:
        raise HTTPException(404, "Досье не найдено.")
    sources = [{key: value for key, value in source.items() if key != "text"}
               for source in storage.visible_model_sources(model_id) if source.get("fetchStatus") == "ok"]
    weights = read_workspace()["data"]["weights"]
    filename = f"ventureradar-{model_id}.{format}"
    if format == "json":
        return file(json.dumps({"model": export_model(model), "sources": sources, "score": export_score(model, weights)},
                               ensure_ascii=False).encode(), filename, "application/json")
    return file(document_file(model, sources, weights), filename, "application/pdf")
