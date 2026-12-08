import os
from typing import Annotated
from uuid import UUID

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from pydantic import Field

from .contracts import JobInput, ResearchQuery
from .provider_contracts import CandidateLead, CompanyLead, OpportunityNote, ProductLead, ResearchResult, SourceLead, Short
from .secrets import runtime_secret

server = FastMCP("VentureRadar", stateless_http=True, json_response=True,
                 transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=True,
                                                              allowed_hosts=["api:8000", "127.0.0.1:*"]),
                 instructions="Работайте с заданиями LIVE и открытыми источниками. "
                 "VentureRadar независимо скачивает и проверяет документы. Начните с list_research_jobs.")

ModelId = Annotated[str, Field(pattern=r"^live-[0-9a-f]{24}$")]
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)


async def api(path, body=None, params=None, request_key=None):
    if os.environ.get("VENTURERADAR_PUBLIC_GUEST") == "1":
        request = server.get_context().request_context.request
        authorization = request.headers.get("authorization", "") if request else ""
        headers = {"Authorization": authorization}
    else:
        headers = {"X-Radar-MCP": runtime_secret("mcp.key").decode()}
    if request_key:
        headers["Idempotency-Key"] = request_key
    address = f"http://127.0.0.1:{os.environ.get('RADAR_INTERNAL_PORT', '8000')}/v1/mcp/{path}"
    try:
        async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
            response = await client.request("GET" if body is None else "POST", address,
                                            json=body, params=params, headers=headers)
        if response.is_error:
            return {"ok": False, "status": response.status_code, "error": response.json().get("detail")}
        return {"ok": True, "data": response.json()}
    except (httpx.RequestError, ValueError):
        return {"ok": False, "status": 503, "error": "Внутренний API VentureRadar недоступен."}


@server.tool(annotations=READ)
async def get_platform_status():
    """Проверить API, доступ к очереди и последнее завершённое задание Codex."""
    return await api("status")


@server.tool(annotations=READ)
async def get_research_capabilities():
    """Получить работающие возможности провайдера и полную схему результата."""
    return await api("capabilities")


@server.tool(annotations=READ)
async def get_research_rules():
    """Получить пять критериев, которые применяет VentureRadar."""
    result = await api("capabilities")
    return {"ok": True, "data": result["data"]["rules"]} if result["ok"] else result


@server.tool(annotations=READ)
async def get_owner_profile():
    """Получить параметры собственника, опубликованные для MCP."""
    return await api("profile")


@server.tool()
async def create_research(query: ResearchQuery, request_key: Annotated[str, Field(min_length=8, max_length=90)],
                    candidate_names: Annotated[list[str], Field(max_length=36)]):
    """Поставить задание Codex в очередь. Повтор с тем же request_key возвращает существующее задание."""
    body = JobInput(query=query, candidateNames=candidate_names, provider="codex-mcp")
    return await api("jobs", body.model_dump(mode="json"), request_key=request_key)


@server.tool(annotations=READ)
async def list_research_jobs():
    """Показать задания, доступные провайдеру Codex MCP."""
    return await api("jobs")


@server.tool()
async def claim_research_job(job_id: UUID):
    """Захватить задание на 10 минут. Сохраните leaseToken и вызывайте heartbeat при долгой работе."""
    return await api(f"jobs/{job_id}/claim", {})


@server.tool(annotations=READ)
async def get_research_job(job_id: UUID):
    """Узнать статус, результаты и прогресс указанного задания."""
    return await api(f"jobs/{job_id}")


async def job_action(job_id, owner, action, **data):
    return await api(f"jobs/{job_id}/action", {"owner": str(owner), "action": action, **data})


@server.tool()
async def update_research_progress(job_id: UUID, lease_token: UUID, step: Annotated[int, Field(ge=0, le=3)]):
    """Записать этап исследования. 0 — поиск, 1 — сбор, 2 — разбор, 3 — сверка материалов."""
    return await job_action(job_id, lease_token, "progress", step=step)


@server.tool()
async def heartbeat_research_job(job_id: UUID, lease_token: UUID):
    """Продлить действующий захват на 10 минут без смены этапа."""
    return await job_action(job_id, lease_token, "progress", step=0)


@server.tool()
async def release_research_job(job_id: UUID, lease_token: UUID):
    """Вернуть задание в очередь с сохранением серверного черновика."""
    return await job_action(job_id, lease_token, "release", step=0)


@server.tool()
async def fail_research_job(job_id: UUID, lease_token: UUID, reason: Annotated[str, Field(min_length=3, max_length=400)]):
    """Закрыть задание с конкретной причиной ошибки."""
    return await job_action(job_id, lease_token, "fail", reason=reason)


@server.tool(annotations=WRITE)
async def submit_research_result(job_id: UUID, lease_token: UUID, result: ResearchResult):
    """Передать структурированный результат для независимой проверки. Идентичная повторная отправка безопасна."""
    return await job_action(job_id, lease_token, "submit", result=result.model_dump(mode="json"))


@server.tool(annotations=WRITE)
async def complete_research_job(job_id: UUID, lease_token: UUID, result: ResearchResult | None = None):
    """Передать структурированный результат или готовый черновик в очередь валидации."""
    return await job_action(job_id, lease_token, "submit", result=result.model_dump(mode="json") if result else None)


async def draft(job_id, lease_token, section, company, value):
    return await api(f"jobs/{job_id}/draft", {"owner": str(lease_token), "section": section,
               "company": company, "values": value.model_dump(mode="json")})


@server.tool(annotations=WRITE)
async def add_company(job_id: UUID, lease_token: UUID, company: CompanyLead):
    """Добавить компанию, её официальный сайт и местоположение в черновик."""
    return await draft(job_id, lease_token, "company", company.company, company)


@server.tool(annotations=WRITE)
async def add_product(job_id: UUID, lease_token: UUID, company: Short, product: ProductLead):
    """Описать проверяемый продукт существующей компании черновика."""
    return await draft(job_id, lease_token, "product", company, product)


@server.tool(annotations=WRITE)
async def add_source(job_id: UUID, lease_token: UUID, company: Short, source: SourceLead):
    """Добавить оригинальный URL к компании. Оставьте quote пустым, если нет точной цитаты."""
    return await draft(job_id, lease_token, "source", company, source)


@server.tool(annotations=WRITE)
async def submit_evidence(job_id: UUID, lease_token: UUID, company: Short, source: SourceLead):
    """Привязать предложенную точную цитату. VentureRadar сверит её с загруженным оригиналом."""
    return await draft(job_id, lease_token, "source", company, source)


@server.tool(annotations=WRITE)
async def submit_business_model(job_id: UUID, lease_token: UUID, candidate: CandidateLead):
    """Добавить целиком проверяемого кандидата с продуктом и источниками."""
    return await draft(job_id, lease_token, "model", candidate.company, candidate)


@server.tool(annotations=WRITE)
async def submit_opportunity(job_id: UUID, lease_token: UUID, company: Short, opportunity: OpportunityNote):
    """Сохранить предположение и условие остановки в черновике. Аналитическая заметка не влияет на отбор."""
    return await draft(job_id, lease_token, "opportunity", company, opportunity)


@server.tool(annotations=READ)
async def get_business_models():
    """Перечислить реальные досье каталога."""
    return await api("models")


@server.tool(annotations=READ)
async def get_model_details(model_id: ModelId):
    """Открыть досье бизнес-модели с пятью решениями и сохранёнными доказательствами."""
    return await api(f"models/{model_id}")


@server.tool(annotations=READ)
async def get_missing_evidence(model_id: ModelId):
    """Перечислить пробелы и противоречия по пяти критериям."""
    result = await get_model_details(model_id)
    if not result["ok"]:
        return result
    return {"ok": True, "data": [{"criterion": check["index"], "missing": check.get("missing", []),
            "contradictions": check.get("contradictions", [])} for check in result["data"]["checks"]]}


@server.tool()
async def request_criterion_recheck(model_id: ModelId, criterion: Annotated[int, Field(ge=0, le=4)]):
    """Поставить в очередь повторную проверку одного критерия досье."""
    return await api(f"models/{model_id}/recheck", {}, params={"criterion": criterion})


@server.tool(annotations=READ)
async def get_rankings():
    """Получить рейтинг прошедших отбор досье с полным набором показателей."""
    return await api("rankings")


@server.tool(annotations=READ)
async def get_research_summary(job_id: UUID):
    """Получить количество решений и идентификаторы досье исследования."""
    return await api(f"jobs/{job_id}")


if __name__ == "__main__":
    server.run(transport="stdio")
