from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from . import provider_settings as providers, storage
from .contracts import JobInput, ResearchQuery


router = APIRouter(prefix="/v1/monitor")
DDL = """
CREATE TABLE IF NOT EXISTS market_monitors (
    id uuid PRIMARY KEY, content jsonb NOT NULL, enabled boolean NOT NULL DEFAULT true,
    next_run timestamptz NOT NULL, last_job text REFERENCES research_jobs(id)
);
CREATE TABLE IF NOT EXISTS owner_notifications (
    id text PRIMARY KEY, kind text NOT NULL, text text NOT NULL, job_id text, model_id text,
    created timestamptz NOT NULL DEFAULT now(), seen timestamptz
);
"""


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: ResearchQuery
    frequency: Literal["daily", "weekly"]
    start: AwareDatetime
    provider: Literal["codex-mcp", "openai"] = "codex-mcp"
    model: providers.ModelId | None = None
    paidApproved: bool = False
    targetId: Annotated[str, Field(pattern=r"^live-[0-9a-f]{24}$")] | None = None


class Enabled(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool


class MarkRead(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[Annotated[str, Field(min_length=1, max_length=160)]] = Field(min_length=1, max_length=100)


@router.get("/schedules")
def schedules():
    with storage.db() as connection:
        rows = connection.execute("SELECT id,content,enabled,next_run,last_job FROM market_monitors ORDER BY next_run").fetchall()
    return [{"id": row["id"], "enabled": row["enabled"], "nextRun": row["next_run"], "lastJob": row["last_job"],
             **row["content"]} for row in rows]


@router.post("/schedules", status_code=201)
def create(schedule: Schedule):
    if schedule.provider == "openai":
        if not schedule.model or not schedule.paidApproved:
            raise HTTPException(422, "Выберите модель и подтвердите платное расписание.")
        if schedule.model not in providers.credentials()[2].get("availableModels", ()):
            raise HTTPException(409, "Выбранная модель недоступна подключённому проекту OpenAI.")
    if schedule.start < datetime.now(timezone.utc) - timedelta(minutes=5):
        raise HTTPException(422, "Укажите время первого запуска.")
    if schedule.targetId and not storage.record("model", schedule.targetId):
        raise HTTPException(404, "Досье для мониторинга не найдено.")
    with storage.db() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(681293153)")
        if connection.execute("SELECT count(*) AS total FROM market_monitors").fetchone()["total"] >= 40:
            raise HTTPException(409, "Достигнут лимит в 40 расписаний.")
        connection.execute("INSERT INTO market_monitors(id,content,next_run) VALUES(%s,%s,%s)",
                           (uuid4(), Jsonb(schedule.model_dump(mode="json")), schedule.start))
    return schedules()


@router.post("/schedules/{identifier}")
def set_enabled(identifier: str, body: Enabled):
    with storage.db() as connection:
        row = connection.execute("UPDATE market_monitors SET enabled=%s WHERE id::text=%s RETURNING id",
                                 (body.enabled, identifier)).fetchone()
        if not row:
            raise HTTPException(404, "Расписание не найдено.")
    return schedules()


@router.get("/notifications")
def notifications():
    with storage.db() as connection:
        return connection.execute("""SELECT id,kind,text,job_id AS "jobId",model_id AS "modelId",created,
                                  seen IS NOT NULL AS read FROM owner_notifications
                                  ORDER BY created DESC LIMIT 100""").fetchall()


@router.post("/notifications")
def mark_read(body: MarkRead):
    with storage.db() as connection:
        connection.execute("UPDATE owner_notifications SET seen=coalesce(seen,now()) WHERE id=ANY(%s)", (body.ids,))
    return notifications()


def notify(connection, key, kind, message, job_id=None, model_id=None):
    connection.execute("""INSERT INTO owner_notifications(id,kind,text,job_id,model_id)
                       VALUES (%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING""",
                       (key, kind, message, job_id, model_id))


def enqueue_due():
    with storage.db() as connection:
        row = connection.execute("""SELECT * FROM market_monitors WHERE enabled AND next_run<=now()
                                 ORDER BY next_run LIMIT 1 FOR UPDATE SKIP LOCKED""").fetchone()
        if not row:
            return
        schedule = Schedule.model_validate(row["content"])
        if row["last_job"]:
            previous = connection.execute("SELECT status FROM research_jobs WHERE id=%s", (row["last_job"],)).fetchone()
            if previous and previous["status"] in {"queued", "running", "paused"}:
                connection.execute("UPDATE market_monitors SET next_run=now()+interval '5 minutes' WHERE id=%s", (row["id"],))
                return
        from .workspace import DEFAULT_WEIGHTS
        workspace = connection.execute("SELECT content FROM owner_workspace WHERE id=1").fetchone()
        weights = (workspace["content"].get("weights") if workspace else None) or DEFAULT_WEIGHTS
        provider = schedule.provider
        model = schedule.model if provider == "openai" else "codex-mcp"
        body = JobInput(query=schedule.query, provider=provider, model=model, weights=weights, targetModelId=schedule.targetId,
                        confirmExpensive=bool(schedule.model == providers.ASTRA and schedule.paidApproved))
        payload = body.model_dump(mode="json")
        identifier = str(uuid4())
        key = f"monitor:{row['id']}:{int(row['next_run'].timestamp())}"
        connection.execute("INSERT INTO research_jobs(id,request_key,payload) VALUES(%s,%s,%s)",
                           (identifier, key, Jsonb(payload)))
        next_time = row["next_run"] + timedelta(days=1 if schedule.frequency == "daily" else 7)
        if next_time <= datetime.now(timezone.utc):
            next_time = datetime.now(timezone.utc) + timedelta(days=1 if schedule.frequency == "daily" else 7)
        connection.execute("UPDATE market_monitors SET next_run=%s,last_job=%s WHERE id=%s", (next_time, identifier, row["id"]))
        notify(connection, key, "scheduled", f"По расписанию создано исследование «{schedule.query.topic}».", identifier)
