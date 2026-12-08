import hmac
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from . import guest, storage
from .contracts import JobInput, ResearchQuery
from .provider_contracts import CandidateLead, CompanyLead, OpportunityNote, ProductLead, ResearchResult, SourceLead, Short, instructions
from .secrets import runtime_secret

RULES = [
    "Полностью онлайн и без специальной лицензии до первого клиента.",
    "Подписка или комиссия с повторяющихся операций.",
    "Без кредитного и страхового риска, без хранения чужих денежных средств.",
    "Без трейдинга и государственных сервисов.",
    "Сопоставимая компания с подтверждённой оценкой от 300 млн USD.",
]


def authorize(x_radar_mcp: Annotated[str, Header()] = ""):
    authorized = bool(storage.guest_schema.get()) if guest.enabled() else hmac.compare_digest(x_radar_mcp.encode(), runtime_secret("mcp.key"))
    if not authorized:
        raise HTTPException(401, "Локальный MCP не авторизован.")
    storage.mcp_seen()


router = APIRouter(prefix="/v1/mcp", dependencies=[Depends(authorize)])


class Action(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: UUID
    action: Literal["submit", "progress", "release", "fail"]
    step: int = Field(default=1, ge=0, le=3)
    reason: str | None = Field(default=None, max_length=400)
    result: ResearchResult | None = None


class DraftUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: UUID
    company: Short
    section: Literal["company", "product", "source", "model", "opportunity"]
    values: dict


def research_row(job_id):
    row = storage.job(str(job_id))
    if not row or row["payload"].get("provider") != "codex-mcp":
        raise HTTPException(404, "Задание Codex MCP не найдено.")
    return row


@router.get("/status")
def status():
    return {"status": "ok", "origin": "live", "rules": RULES, "queue": storage.mcp_summary()}


@router.get("/capabilities")
def capabilities():
    return {"provider": "codex-mcp", "transport": "streamable-http" if guest.enabled() else "stdio", "usesOpenAIKey": False,
            "resultSchema": ResearchResult.model_json_schema(), "rules": RULES}


@router.get("/profile")
def profile():
    return storage.owner_profile()


@router.get("/jobs")
def jobs():
    return storage.mcp_jobs()


@router.post("/jobs", status_code=202)
def create(body: JobInput, idempotency_key: Annotated[str | None, Header(max_length=90)] = None):
    from .api import create_job
    return create_job(body.model_copy(update={"provider": "codex-mcp", "model": None}), idempotency_key)


@router.get("/jobs/{job_id}")
def get(job_id: UUID):
    return storage.public_job(research_row(job_id))


@router.post("/jobs/{job_id}/claim")
def claim(job_id: UUID):
    research_row(job_id)
    if storage.performance().get("drain"):
        raise HTTPException(409, "Очередь приостановлена.")
    owner = str(uuid4())
    row = storage.mcp_claim(str(job_id), owner)
    if row is None:
        raise HTTPException(409, "Задание занято или завершено.")
    from .worker import restore_candidate
    payload = row["payload"]
    target_ids = payload.get("refreshIds") or ([payload["targetModelId"]] if payload.get("targetModelId") else [])
    targets = [target for identifier in target_ids if (target := restore_candidate(identifier))]
    return {"job": storage.public_job(row), "leaseToken": owner, "leaseSeconds": 600,
            "instructions": instructions(payload, targets), "resultSchema": ResearchResult.model_json_schema()}


@router.post("/jobs/{job_id}/action")
def action(job_id: UUID, body: Action):
    row = research_row(job_id)
    bundle = None
    expected_draft = None
    if body.action == "submit":
        result = body.result
        if result is None:
            expected_draft = row["provider_draft"]
            try:
                result = ResearchResult.model_validate({"candidates": list(expected_draft["companies"].values())})
            except ValidationError:
                raise HTTPException(422, "В черновике не заполнены обязательные поля компании, продукта или источника.") from None
        if len(result.candidates) > row["payload"]["query"]["limit"]:
            raise HTTPException(422, "Передайте кандидатов в пределах лимита задания.")
        bundle = {"research": result.model_dump(mode="json", exclude_none=True), "source_ids": {}, "response_id": None}
    if not storage.mcp_action(str(job_id), str(body.owner), body.action, step=body.step, reason=body.reason,
                              bundle=bundle, expected_draft=expected_draft):
        raise HTTPException(409, "Право обработки задания истекло или оно уже обработано.")
    return storage.public_job(research_row(job_id))


@router.post("/jobs/{job_id}/draft")
def draft(job_id: UUID, body: DraftUpdate):
    research_row(job_id)
    schema = {"company": CompanyLead, "product": ProductLead, "source": SourceLead,
              "model": CandidateLead, "opportunity": OpportunityNote}[body.section]
    try:
        values = schema.model_validate(body.values).model_dump(mode="json")
    except ValidationError:
        raise HTTPException(422, "Элемент черновика не соответствует схеме.") from None
    if "company" in values and values["company"].casefold() != body.company.casefold():
        raise HTTPException(422, "Компания не совпадает с ключом черновика.")
    if not storage.mcp_draft(str(job_id), str(body.owner), body.company, body.section, values):
        raise HTTPException(409, "Проверьте срок захвата, лимит задания и наличие компании в черновике.")
    return {"saved": True, "company": body.company, "section": body.section}


@router.get("/models")
def model_list():
    records = storage.visible_snapshot()["models"]
    return [{"id": item["id"], "name": item["name"], "analog": item["analog"], "checks": [check["result"] for check in item["checks"]]}
            for item in records[:100]]


@router.get("/models/{model_id}")
def model_details(model_id: str):
    model = storage.visible_record("model", model_id)
    if not model:
        raise HTTPException(404, "Досье не найдено.")
    return model


@router.get("/rankings")
def rankings():
    from .rating import venture_score
    from .workspace import read_workspace
    items = storage.visible_snapshot()["models"]
    weights = read_workspace()["data"]["weights"]
    ranked = []
    for model in items:
        factors = model.get("live", {}).get("scoreFactors") or []
        score = venture_score(factors, weights, model["checks"])
        if score is not None and model.get("live", {}).get("decisionScope") != "legacy":
            ranked.append({"id": model["id"], "name": model["name"], "score": score})
    return sorted(ranked, key=lambda row: -row["score"])


@router.post("/models/{model_id}/recheck")
def recheck(model_id: str, criterion: int):
    from .api import create_job
    model = model_details(model_id)
    return create_job(JobInput(query=ResearchQuery(topic=model["name"][:120], jurisdiction=model["live"].get("jurisdiction", ""), limit=1),
                               targetModelId=model_id, criterion=criterion, provider="codex-mcp"), "mcp-recheck:" + str(uuid4()))
