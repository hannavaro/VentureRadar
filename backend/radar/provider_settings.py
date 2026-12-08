import os
from decimal import Decimal
from typing import Literal
from uuid import uuid4

from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from . import storage
from .secrets import seal, unseal

ModelId = Literal["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6.2-astra"]
ASTRA = "gpt-6.2-astra"
MODELS = ("gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", ASTRA)
DEFAULT_MODEL = MODELS[0]
PRICE_VERSION = "2026-12-05-standard"
# USD per million tokens, short contexts, no extended cache writes.
PRICE = {MODELS[0]: ("2", ".1", "10"), MODELS[1]: ("1", ".05", "5"),
         MODELS[2]: (".1", ".01", ".5"), ASTRA: ("8", ".4", "40")}
PURPOSES = ("Основная модель для исследования", "Аналитика с умеренным расходом",
            "Экономичная обработка", "Сложный анализ по явному выбору")
SEARCH_PRICE = Decimal(".01")
SEARCH_RESERVE_TOKENS = 64_000


class ProviderError(Exception):
    pass


class ProviderSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    defaultProvider: str = Field(default="codex-mcp", pattern="^(openai|codex-mcp)$")
    primaryModel: ModelId = MODELS[0]
    economyModel: ModelId = MODELS[2]
    deepModel: ModelId | None = None
    effort: str = Field(default="low", pattern="^(low|medium|high)$")
    webSearch: bool = True
    jobBudget: Decimal = Field(default=Decimal("1"), ge=0, le=500, decimal_places=4)
    dayBudget: Decimal = Field(default=Decimal("1"), ge=0, le=5000, decimal_places=4)
    projectBudget: Decimal = Field(default=Decimal("1"), ge=0, le=10000, decimal_places=4)
    maxRequests: int = Field(default=4, ge=1, le=40)
    maxSearches: int = Field(default=4, ge=1, le=32)
    outputTokens: int = Field(default=3400, ge=500, le=8000)


def catalog():
    return {model: {"purpose": purpose, "input": PRICE[model][0], "output": PRICE[model][2],
                    "efforts": ["low", "medium", "high"], "webSearch": True}
            for model, purpose in zip(MODELS, PURPOSES)}


def get(connection=None) -> ProviderSettings:
    if connection is None:
        with storage.db() as connection:
            return get(connection)
    row = connection.execute("SELECT content FROM engine_settings WHERE id=2").fetchone()
    return ProviderSettings.model_validate(row["content"] if row else {"defaultProvider": "openai"} if storage.guest_schema.get() else {})


def save(settings: ProviderSettings):
    with storage.db() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(681293148)")
        connection.execute("""INSERT INTO engine_settings VALUES (2,%s)
                            ON CONFLICT(id) DO UPDATE SET content=excluded.content""",
                           (Jsonb(settings.model_dump(mode="json")),))


def credentials() -> tuple[str, str, dict]:
    public = os.environ.get("VENTURERADAR_PUBLIC_GUEST") == "1"
    if public and not storage.guest_schema.get():
        return "", "", {}
    with storage.db() as connection:
        row = connection.execute("SELECT encrypted, revision, checks FROM provider_secret WHERE id=1").fetchone()
    if row and row["encrypted"] is not None:
        return unseal(row["encrypted"]), row["revision"], row["checks"]
    if public or storage.guest_schema.get():
        return "", "", {}
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if key:
        from hashlib import sha256
        revision = "env-" + sha256(key.encode()).hexdigest()
        return key, revision, row["checks"] if row and row["revision"] == revision else {}
    return "", "", {}


def set_key(key: str | None):
    with storage.db() as connection:
        connection.execute("""INSERT INTO provider_secret (id,encrypted,revision) VALUES (1,%s,%s)
                              ON CONFLICT (id) DO UPDATE SET encrypted=excluded.encrypted,
                              revision=excluded.revision, checks='{}'""", (seal(key) if key else None, str(uuid4())))


def record_check(revision: str, data: dict):
    with storage.db() as connection:
        if revision.startswith("env-"):
            connection.execute("""INSERT INTO provider_secret (id,revision,checks) VALUES (1,%s,%s)
                                 ON CONFLICT (id) DO UPDATE SET revision=excluded.revision,checks=excluded.checks
                                 WHERE provider_secret.encrypted IS NULL""", (revision, Jsonb(data)))
        else:
            connection.execute("UPDATE provider_secret SET checks=%s WHERE id=1 AND revision=%s", (Jsonb(data), revision))


def cost(model: str, tokens_in: int, cached: int, tokens_out: int, searches: int) -> Decimal:
    incoming, reused, outgoing = (Decimal(value) for value in PRICE[model])
    if tokens_in > 272_000:
        incoming, reused, outgoing = incoming * 2, reused * 2, outgoing * Decimal("1.5")
    cached = min(cached, tokens_in)
    return ((tokens_in - cached) * incoming + cached * reused + tokens_out * outgoing) / 1_000_000 + searches * SEARCH_PRICE


def reservation(model: str, input_bytes: int, output: int, searches: int) -> Decimal:
    return cost(model, input_bytes + 2500 + SEARCH_RESERVE_TOKENS * searches, 0, output, searches)


def reserve(job_id: str | None, phase: str, model: str, input_bytes: int, output: int, searches: int) -> str:
    identifier = str(uuid4())
    amount = reservation(model, input_bytes, output, searches)
    with storage.db() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(681293148)")
        settings = get(connection)
        totals = connection.execute("""SELECT coalesce(sum(coalesce(estimated,reserved)),0) AS project,
                     coalesce(sum(coalesce(estimated,reserved)) FILTER (WHERE created >= date_trunc('day',now(),'UTC')),0) AS day,
                     coalesce(sum(coalesce(estimated,reserved)) FILTER (WHERE job_id IS NOT DISTINCT FROM %s),0) AS job,
                     count(*) FILTER (WHERE job_id=%s AND status <> 'rejected') AS requests,
                     coalesce(sum(coalesce(searches,search_max)) FILTER (WHERE job_id=%s AND status <> 'rejected'),0) AS searches
                     FROM usage_ledger""", (job_id, job_id, job_id)).fetchone()
        if (totals["project"] + amount > settings.projectBudget or totals["day"] + amount > settings.dayBudget or
                (job_id and (totals["job"] + amount > settings.jobBudget or totals["requests"] >= settings.maxRequests
                             or totals["searches"] + searches > settings.maxSearches))):
            raise ProviderError("Лимит расходов или вызовов исчерпан. Промежуточные материалы сохранены.")
        connection.execute("""INSERT INTO usage_ledger (id,job_id,phase,model,rate,reserved,search_max)
                              VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                           (identifier, job_id, phase, model, PRICE_VERSION, amount, searches))
    return identifier


def settle(identifier, status, *, request_id=None, response_id=None, usage=None, searches=None):
    with storage.db() as connection:
        row = connection.execute("SELECT model FROM usage_ledger WHERE id=%s", (identifier,)).fetchone()
        estimate = None
        if usage is not None:
            estimate = cost(row["model"], usage["input"], usage["cached"], usage["output"], searches or 0)
        elif status == "rejected":
            estimate = Decimal(0)
        connection.execute("""UPDATE usage_ledger SET status=%s,request_id=%s,response_id=%s,usage=%s,
                             searches=%s,estimated=%s WHERE id=%s""",
                           (status, request_id, response_id, Jsonb(usage) if usage else None, searches, estimate, identifier))


def history():
    with storage.db() as connection:
        rows = connection.execute("""SELECT id,job_id,phase,model,rate,created,status,request_id,response_id,
              reserved,estimated,searches,usage FROM usage_ledger ORDER BY created DESC LIMIT 50""").fetchall()
        total = connection.execute("""SELECT coalesce(sum(estimated),0) AS estimated,
              coalesce(sum(reserved) FILTER (WHERE estimated IS NULL),0) AS reserved FROM usage_ledger""").fetchone()
    return {"recent": rows, **total}
