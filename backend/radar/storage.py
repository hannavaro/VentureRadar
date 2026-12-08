from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .audit import exact_quote
from . import entities

guest_schema = ContextVar("guest_schema", default=None)

DDL = """
CREATE TABLE IF NOT EXISTS research_jobs (
    id text PRIMARY KEY, request_key text UNIQUE, status text NOT NULL DEFAULT 'queued',
    payload jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(),
    started timestamptz, finished timestamptz, lease timestamptz, owner text,
    stage integer NOT NULL DEFAULT 0, cursor integer NOT NULL DEFAULT 0,
    candidates jsonb NOT NULL DEFAULT '[]', counts jsonb NOT NULL DEFAULT '{}',
    errors jsonb NOT NULL DEFAULT '[]', result_ids jsonb NOT NULL DEFAULT '[]',
    niches jsonb NOT NULL DEFAULT '[]', analysis_seconds double precision NOT NULL DEFAULT 0,
    error text
);
CREATE INDEX IF NOT EXISTS research_job_queue ON research_jobs (status, created);
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS resume_after timestamptz;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS pending_evidence jsonb;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS provider_result jsonb;
ALTER TABLE research_jobs ADD COLUMN IF NOT EXISTS provider_draft jsonb NOT NULL DEFAULT '{"companies":{},"opportunities":{}}';
CREATE TABLE IF NOT EXISTS provider_secret (
    id integer PRIMARY KEY, encrypted bytea, revision text NOT NULL, checks jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS usage_ledger (
    id text PRIMARY KEY, job_id text REFERENCES research_jobs(id), phase text NOT NULL, model text NOT NULL,
    rate text NOT NULL, reserved numeric NOT NULL, estimated numeric, search_max integer NOT NULL,
    searches integer, usage jsonb, status text NOT NULL DEFAULT 'reserved', request_id text, response_id text,
    created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_ledger_job ON usage_ledger (job_id);
CREATE TABLE IF NOT EXISTS live_models (
    id text PRIMARY KEY, job_id text NOT NULL REFERENCES research_jobs(id),
    content jsonb NOT NULL, changed timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS live_sources (
    id text PRIMARY KEY, model_id text NOT NULL REFERENCES live_models(id),
    content jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS live_sources_by_model ON live_sources(model_id);
CREATE INDEX IF NOT EXISTS live_sources_search ON live_sources USING gin(to_tsvector('simple',coalesce(content->>'text','')));
CREATE TABLE IF NOT EXISTS model_revisions (
    version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    model_id text NOT NULL REFERENCES live_models(id), criterion smallint NOT NULL,
    content jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS engine_migrations (
    name text PRIMARY KEY, applied timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS engine_settings (id integer PRIMARY KEY, content jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS owner_workspace (
    id smallint PRIMARY KEY CHECK(id=1), version integer NOT NULL DEFAULT 0, content jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS live_hypotheses (id text PRIMARY KEY, title text NOT NULL);
CREATE TABLE IF NOT EXISTS live_companies (host text PRIMARY KEY, name text NOT NULL, website text NOT NULL);
CREATE TABLE IF NOT EXISTS live_products (
    dossier_id text PRIMARY KEY REFERENCES live_models(id),
    company_host text NOT NULL REFERENCES live_companies(host),
    hypothesis_id text NOT NULL REFERENCES live_hypotheses(id)
);
CREATE TABLE IF NOT EXISTS research_revisions (
    version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    model_id text NOT NULL REFERENCES live_models(id), job_id text NOT NULL,
    content jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS research_revisions_model ON research_revisions (model_id, version DESC);
"""


@contextmanager
def db():
    schema = guest_schema.get()
    options = {"options": f"-c search_path={schema}"} if schema else {}
    with psycopg.connect(os.environ.get("DATABASE_URL", ""), connect_timeout=4, row_factory=dict_row, **options) as connection:
        yield connection


def migrate():
    with db() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(681293140)")
        connection.execute(DDL)
        connection.execute(entities.DDL)
        from .monitoring import DDL as monitor_ddl
        connection.execute(monitor_ddl)
        if os.environ.get("VENTURERADAR_PUBLIC_GUEST") == "1":
            from .guest import DDL as guest_ddl
            connection.execute(guest_ddl)
        entities.register_rules(connection)
        connection.execute("""UPDATE research_jobs SET status='paused', owner=NULL, lease=NULL, resume_after=NULL,
                           error='Локальный провайдер выведен из эксплуатации. Создайте новое задание для этого досье.'
                           WHERE NOT (payload ? 'provider') AND status IN ('queued','running')""")
        version = "ground-workflow-labels-in-verified-documents"
        inserted = connection.execute("INSERT INTO engine_migrations (name) VALUES (%s) ON CONFLICT DO NOTHING RETURNING name", (version,)).fetchone()
        if inserted:
            backfill_labels(connection)
        added = connection.execute("""INSERT INTO engine_migrations (name) VALUES ('scoped-opportunity-v22')
                                   ON CONFLICT DO NOTHING RETURNING name""").fetchone()
        if added:
            for row in connection.execute("SELECT content FROM live_models"):
                entities.project(connection, row["content"])
        from .portable import import_bundle
        import_bundle(connection, Path(os.environ.get("RADAR_PORTABLE_PATH", "/opt/radar-delivery/live.json")))


def backfill_labels(connection):
    from .evaluation import launch_plan, normalize_niche
    from .workflow import describe

    rows = connection.execute("""SELECT m.id, m.content, s.id AS directory_id, s.content->>'text' AS directory_text,
                                 company.id AS company_id, company.title AS company_title
                                 FROM live_models m JOIN live_sources s ON s.model_id=m.id
                                 LEFT JOIN LATERAL (SELECT id, content->>'title' AS title FROM live_sources
                                   WHERE model_id=m.id AND content->>'sourceType'='company' AND content->>'fetchStatus'='ok'
                                   ORDER BY content->>'collected' DESC, id LIMIT 1) company ON true
                                 WHERE s.content->>'sourceType'='directory' AND s.content->>'fetchStatus'='ok'
                                 FOR UPDATE OF m""")
    for row in rows:
        parts = (row["directory_text"] or "").splitlines()
        if len(parts) < 2 or not parts[1].strip():
            continue
        description = parts[1].strip()
        workflow = describe(description, row["company_title"] or "")
        model = row["content"]
        model.update(name=workflow.title, buyer=workflow.buyer, problem=description[:460],
                     reason="Уточнить рабочий процесс покупателя и проверить готовность платить за пилот")
        model["live"].update(niche=normalize_niche(workflow.niche), workflowSourceId=row["company_id"] if workflow.official else row["directory_id"],
                             plan=launch_plan(workflow.buyer, workflow.title))
        connection.execute("UPDATE live_models SET content=%s WHERE id=%s", (Jsonb(model), row["id"]))


def public_job(row: dict) -> dict:
    data = row["payload"]
    start = row["started"]
    stop = row["finished"] or datetime.now(timezone.utc)
    counters = {**{"processed": 0, "passed": 0, "rejected": 0, "review": 0, "duplicates": 0, "failed": 0}, **row["counts"]}
    query = data["query"]
    return {
        "id": row["id"], "origin": "live", "provider": data.get("provider", "legacy-local"),
        "status": row["status"], "date": row["created"].isoformat(), "query": query,
        "canReplay": row["status"] in {"complete", "review"} and row["provider_result"] is not None,
        "elapsed": max(0, round((stop - start).total_seconds() * 1000)) if start else 0,
        "started": None, "found": len(row["result_ids"]), "resultIds": row["result_ids"],
        "targetModelId": data.get("targetModelId") or None, "error": row["error"],
        "progress": {"step": row["stage"], **counters, "discovered": len(row["candidates"]),
                     "companies": [{key: value for key, value in item.items() if key in {"company", "market", "industry", "profile_url"}}
                                   for item in row["candidates"]],
                     "errors": row["errors"], "model": data["model"], "analysisSeconds": round(row["analysis_seconds"], 2),
                     "jurisdiction": data["query"].get("jurisdiction", "")},
    }


def enqueue(job_id: str, request_key: str | None, payload: dict, provider_result: dict | None = None) -> dict:
    with db() as connection:
        row = connection.execute(
            """INSERT INTO research_jobs (id, request_key, payload, provider_result) VALUES (%s, %s, %s, %s)
               ON CONFLICT (request_key) DO UPDATE SET request_key = EXCLUDED.request_key RETURNING *""",
            (job_id, request_key, Jsonb(payload), Jsonb(provider_result) if provider_result is not None else None),
        ).fetchone()
        wake_guest(connection)
        return public_job(row)


def wake_guest(connection):
    if schema := guest_schema.get():
        connection.execute("UPDATE public.guest_sessions SET queued=true WHERE schema_name=%s", (schema,))


def claim(token: str) -> dict | None:
    with db() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(681293141)")
        if connection.execute("""SELECT 1 FROM research_jobs WHERE status='running' AND lease >= now()
                AND (payload->>'provider'='openai' OR provider_result IS NOT NULL OR payload->>'savedOnly'='true') LIMIT 1""").fetchone():
            return None
        return connection.execute(
            """WITH next AS (
                 SELECT id FROM research_jobs WHERE (status = 'queued' OR (status = 'running' AND lease < now())
                   OR (status = 'paused' AND resume_after <= now()))
                   AND payload ? 'provider' AND (payload->>'provider'='openai' OR provider_result IS NOT NULL OR payload->>'savedOnly'='true')
                 ORDER BY CASE WHEN status='paused' THEN 1 ELSE 0 END, created FOR UPDATE SKIP LOCKED LIMIT 1
               )
               UPDATE research_jobs j SET owner = %s, status = 'running', started = coalesce(j.started, now()), error=NULL, resume_after=NULL,
                 lease = now() + interval '4 minutes' FROM next WHERE j.id = next.id RETURNING j.*""", (token,)
        ).fetchone()


def stage(job_id: str, token: str, step: int, candidates: list | None = None, seconds: float = 0, errors=()) -> bool:
    with db() as connection:
        return connection.execute(
            """UPDATE research_jobs SET stage = %s, candidates = coalesce(%s, candidates),
                 analysis_seconds = analysis_seconds + %s, lease = now() + interval '4 minutes', errors=errors || %s
               WHERE id = %s AND owner = %s AND status = 'running'""",
            (step, Jsonb(candidates) if candidates is not None else None, seconds, Jsonb(list(errors)), job_id, token),
        ).rowcount == 1


def save_pending(job_id: str, token: str, index: int, bundle: dict) -> bool:
    with db() as connection:
        return connection.execute(
            """UPDATE research_jobs SET pending_evidence=%s, lease=now()+interval '4 minutes'
               WHERE id=%s AND owner=%s AND cursor=%s AND status='running'""",
            (Jsonb(bundle), job_id, token, index - 1),
        ).rowcount == 1


def checkpoint(job_id: str, token: str, cursor: int, outcome: str, *, model: dict | None = None,
               evidence: list[dict] = (), errors: list[dict] = (), seconds: float = 0, visible: bool = True,
               searches: list[dict] = (), analysis_task: dict | None = None, inherited: bool = False) -> bool:
    with db() as connection:
        row = connection.execute(
            "SELECT * FROM research_jobs WHERE id = %s AND owner = %s AND status = 'running' FOR UPDATE",
            (job_id, token),
        ).fetchone()
        if not row or row["cursor"] >= cursor:
            return False
        counters = row["counts"]
        counters["processed"] = counters.get("processed", 0) + 1
        counters[outcome] = counters.get(outcome, 0) + 1
        counters["evidence"] = counters.get("evidence", 0) + sum(len(check.get("evidence", [])) for check in model["checks"]) if model else counters.get("evidence", 0)
        counters["documentsLoaded"] = counters.get("documentsLoaded", 0) + sum(source.get("fetchStatus") == "ok" for source in evidence)
        counters["criteriaClosed"] = counters.get("criteriaClosed", 0) + (
            sum(check["result"] != "review" and bool(check.get("evidence")) for check in model["checks"]) if model else 0)
        providers = counters.setdefault("providers", {})
        for search in searches:
            provider = providers.setdefault(search["provider"], {"attempts": 0, "successful": 0, "links": 0})
            provider["attempts"] += 1
            provider["successful"] += int(search["status"] == "ok" and search["count"] > 0)
            provider["links"] += search["count"]
            provider["loaded"] = provider.get("loaded", 0) + search.get("loaded", 0)
            provider["related"] = provider.get("related", 0) + search.get("related", 0)
            if identifier := search.get("requestId"):
                requests = provider.setdefault("requests", {})
                requests[identifier] = search.get("http") is not None
            provider.update(lastStatus=search["status"], reason=search.get("reason", ""))
        if model:
            previous = connection.execute("SELECT content FROM live_models WHERE id=%s FOR UPDATE", (model["id"],)).fetchone()
            connection.execute("""INSERT INTO research_revisions (model_id, job_id, content)
                                SELECT id,job_id,content FROM live_models WHERE id=%s""", (model["id"],))
            connection.execute(
                """INSERT INTO live_models (id, job_id, content) VALUES (%s, %s, %s)
                   ON CONFLICT (id) DO UPDATE SET job_id = excluded.job_id, content = excluded.content, changed = now()""",
                (model["id"], job_id, Jsonb(model)),
            )
            from urllib.parse import urlsplit
            company_site = model["live"]["companySite"]
            company_host = (urlsplit(company_site).hostname or "").removeprefix("www.")
            niche = model["live"]["niche"]
            connection.execute("INSERT INTO live_companies VALUES (%s,%s,%s) ON CONFLICT DO NOTHING", (company_host, model["analog"], company_site))
            connection.execute("INSERT INTO live_hypotheses VALUES (%s,%s) ON CONFLICT DO NOTHING", (niche, model["name"]))
            connection.execute("""INSERT INTO live_products VALUES (%s,%s,%s) ON CONFLICT (dossier_id)
                                DO UPDATE SET company_host=excluded.company_host,hypothesis_id=excluded.hypothesis_id""", (model["id"], company_host, niche))
            for source in evidence:
                connection.execute(
                    """INSERT INTO live_sources (id, model_id, content) VALUES (%s, %s, %s)
                       ON CONFLICT (id) DO NOTHING""",
                    (source["id"], model["id"], Jsonb(source)),
                )
            entities.project(connection, model, inherited=inherited)
            if not inherited:
                from .evaluation import final_outcome
                from .monitoring import notify
                from .rating import venture_score
                old = previous["content"] if previous else None
                weights = row["payload"].get("weights", (30, 20, 15, 15, 10, 10))
                prefix = f"{job_id}:{model['id']}"
                label = model["name"]
                if not old:
                    notify(connection, prefix + ":new", "new", f"Новая бизнес-модель · {label}", job_id, model["id"])
                if (not old or final_outcome(old["checks"]) != outcome) and outcome in {"passed", "rejected"}:
                    status_label = "Прошла отбор" if outcome == "passed" else "Отклонена"
                    notify(connection, prefix + ":status", outcome, f"{status_label} · {label}", job_id, model["id"])
                current_score = venture_score(model["live"].get("scoreFactors") or [], weights, model["checks"])
                old_score = venture_score(old["live"].get("scoreFactors") or [], weights, old["checks"]) if old else None
                if current_score != old_score:
                    change = f"Venture Score теперь {current_score}" if current_score is not None else "Venture Score снят с рейтинга"
                    notify(connection, prefix + ":score", "score", f"{change} · {label}", job_id, model["id"])
                if old and any(source.get("fetchStatus") == "ok" for source in evidence):
                    notify(connection, prefix + ":evidence", "evidence", f"Добавлены источники · {label}", job_id, model["id"])
                prior_tariff = old["live"].get("tariff", {}).get("value") if old else None
                current_tariff = model["live"].get("tariff", {}).get("value")
                if current_tariff is not None and prior_tariff is not None and prior_tariff != current_tariff:
                    notify(connection, prefix + ":price", "price", f"Изменился подтверждённый тариф аналога · {label}", job_id, model["id"])
            if analysis_task:
                from uuid import uuid4
                connection.execute("""INSERT INTO research_jobs (id,request_key,payload) VALUES (%s,%s,%s)
                                   ON CONFLICT (request_key) DO NOTHING""",
                                   (str(uuid4()), "analysis:" + analysis_task["analysisHash"], Jsonb(analysis_task)))
            row["niches"].append(model["live"]["niche"])
            if visible:
                row["result_ids"].append(model["id"])
        connection.execute(
            """UPDATE research_jobs SET cursor=%s, counts=%s, errors=%s, result_ids=%s, niches=%s, pending_evidence=NULL,
                 analysis_seconds=analysis_seconds + %s, lease = now() + interval '4 minutes'
               WHERE id=%s""",
            (cursor, Jsonb(counters), Jsonb((row["errors"] + list(errors))[-180:]), Jsonb(row["result_ids"]),
             Jsonb(row["niches"]), seconds, job_id),
        )
        return True


def finish(job_id: str, token: str, status: str, error: str | None = None):
    with db() as connection:
        row = connection.execute(
            """UPDATE research_jobs SET status=%s, error=%s, finished=now(), lease=NULL, owner=NULL
               WHERE id=%s AND owner=%s AND status='running' RETURNING payload""", (status, error, job_id, token)
        ).fetchone()
        if row:
            from .monitoring import notify
            topic = row["payload"]["query"]["topic"]
            message = {"complete": "Исследование завершено", "review": "Нужны дополнительные материалы",
                       "error": "Исследование остановилось с ошибкой"}.get(status, "Статус исследования изменён")
            notify(connection, f"{job_id}:{status}", status, f"{message} · {topic}", job_id)


def finish_analysis(job_id: str, token: str, target: str, input_hash: str, analysis: dict, seconds: float):
    with db() as connection:
        job = connection.execute("""SELECT id FROM research_jobs WHERE id=%s AND owner=%s
                                 AND status='running' FOR UPDATE""", (job_id, token)).fetchone()
        if not job:
            return
        row = connection.execute("SELECT content,job_id FROM live_models WHERE id=%s FOR UPDATE", (target,)).fetchone()
        current = bool(row and row["content"]["live"].get("analysisHash") == input_hash)
        if current:
            model = row["content"]
            connection.execute("INSERT INTO research_revisions (model_id,job_id,content) VALUES (%s,%s,%s)",
                               (target, row["job_id"], Jsonb(model)))
            model["live"].update(analysis=analysis, inferenceModel=analysis["model"], analysisStatus="complete")
            connection.execute("UPDATE live_models SET content=%s,changed=now() WHERE id=%s", (Jsonb(model), target))
        connection.execute("""UPDATE research_jobs SET status=%s,error=%s,finished=now(),owner=NULL,lease=NULL,
                           stage=7,analysis_seconds=%s,result_ids=%s WHERE id=%s""",
                           ("complete" if current else "review", None if current else "Исходная версия гипотезы обновилась.",
                            seconds, Jsonb([target] if current else []), job_id))


def auto_pause(job_id: str, token: str, reason: str, retry: bool = False):
    with db() as connection:
        row = connection.execute("""UPDATE research_jobs SET status='paused',error=%s,owner=NULL,lease=NULL,
                                resume_after=CASE WHEN %s THEN now()+interval '60 seconds' END
                              WHERE id=%s AND owner=%s AND status='running' RETURNING id""", (reason, retry, job_id, token)).fetchone()
        if row and "Лимит расходов" in reason:
            from .monitoring import notify
            notify(connection, f"{job_id}:budget", "budget", reason, job_id)


def performance(new: dict | None = None) -> dict:
    with db() as connection:
        if new is not None:
            connection.execute("INSERT INTO engine_settings VALUES (1,%s) ON CONFLICT(id) DO UPDATE SET content=excluded.content", (Jsonb(new),))
            if new.get("drain"):
                connection.execute("UPDATE research_jobs SET status='paused', error='Вычисления приостановлены в настройках.' WHERE status='queued'")
        row = connection.execute("SELECT content FROM engine_settings WHERE id=1").fetchone()
        jobs = connection.execute("SELECT status,count(*) AS total FROM research_jobs WHERE status IN ('queued','running','paused') GROUP BY status")
        active = connection.execute("SELECT stage,payload->>'model' AS model FROM research_jobs WHERE status='running' ORDER BY started LIMIT 1").fetchone()
        waiting = connection.execute("""SELECT count(*) AS total FROM research_jobs WHERE status IN ('queued','paused')
                                      AND payload->'query'->>'mode'='deep'""").fetchone()
        pause = connection.execute("SELECT error FROM research_jobs WHERE resume_after IS NOT NULL AND status='paused' ORDER BY resume_after LIMIT 1").fetchone()
        return {**(row["content"] if row else {}), "jobs": {row['status']: row['total'] for row in jobs},
                "stage": active["stage"] if active else None, "jobModel": active["model"] if active else None,
                "deepQueued": waiting["total"], "jobPauseReason": pause["error"] if pause else None}


def provider_history() -> list[dict]:
    with db() as connection:
        current = connection.execute("""SELECT key, count(*) AS jobs, sum((stats->>'attempts')::int) AS attempts,
                     sum((stats->>'successful')::int) AS successful, sum((stats->>'links')::int) AS links,
                     sum(coalesce((stats->>'loaded')::int,0)) AS loaded, sum(coalesce((stats->>'related')::int,0)) AS related,
                     sum((SELECT count(*) FROM jsonb_object_keys(coalesce(stats->'requests','{}')))) AS requests,
                     sum((SELECT count(*) FROM jsonb_each(coalesce(stats->'requests','{}')) WHERE value='true'::jsonb)) AS responses,
                     (array_agg(stats->>'lastStatus' ORDER BY created DESC))[1] AS status,
                     (array_agg(stats->>'reason' ORDER BY created DESC))[1] AS reason
                     FROM research_jobs CROSS JOIN LATERAL jsonb_each(coalesce(counts->'providers','{}')) AS entries(key,stats)
                     GROUP BY key ORDER BY key""").fetchall()
        if current:
            return [{"provider": row["key"], "status": row["status"], "count": row["links"],
                     "attempts": row["attempts"], "successful": row["successful"], "reason": row["reason"],
                     "requests": row["requests"], "responses": row["responses"], "loaded": row["loaded"], "related": row["related"]} for row in current]
        return [row['probe'] for row in connection.execute("""SELECT DISTINCT ON (probe->>'provider') probe
                    FROM live_models CROSS JOIN LATERAL jsonb_array_elements(coalesce(content->'live'->'searches','[]')) AS searches(probe)
                    ORDER BY probe->>'provider', changed DESC, (probe->>'status'='ok') DESC""")]


def release(job_id: str, token: str):
    with db() as connection:
        connection.execute("""UPDATE research_jobs SET status='queued', lease=NULL, owner=NULL
                              WHERE id=%s AND owner=%s AND status='running'""", (job_id, token))


def job(job_id: str) -> dict | None:
    with db() as connection:
        return connection.execute("SELECT * FROM research_jobs WHERE id=%s", (job_id,)).fetchone()


def action(job_id: str, kind: str) -> bool:
    transitions = {"pause": ("paused", ["queued", "running"]), "cancel": ("cancelled", ["queued", "running", "paused"]),
                   "resume": ("queued", ["paused"])}
    status, allowed = transitions[kind]
    with db() as connection:
        updated = connection.execute(
            """UPDATE research_jobs SET status=%s, owner=NULL, lease=NULL, resume_after=NULL,
                 finished=CASE WHEN %s='cancelled' THEN now() ELSE NULL END,
                 error=CASE WHEN %s='queued' THEN NULL ELSE error END WHERE id=%s
                 AND (status=ANY(%s) OR (%s='resume' AND status='review' AND cursor=0 AND provider_result IS NOT NULL))
                 AND (%s<>'resume' OR payload ? 'provider')""",
            (status, status, status, job_id, allowed, kind, kind),
        ).rowcount == 1
        if updated and kind == "resume":
            wake_guest(connection)
        return updated


def snapshot() -> dict:
    with db() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        models = [row["content"] for row in connection.execute("SELECT content FROM live_models ORDER BY changed DESC LIMIT 1000")]
        jobs = [public_job(row) for row in connection.execute("SELECT * FROM research_jobs ORDER BY created DESC LIMIT 100")]
        sources = [row["content"] for row in connection.execute(
            "SELECT content - 'text' AS content FROM live_sources WHERE model_id = ANY(%s)",
            ([model["id"] for model in models],),
        )]
        return {"origin": "live", "models": models, "sources": sources, "jobs": jobs}


def record(table: str, identifier: str) -> dict | None:
    with db() as connection:
        statement = {"model": "SELECT content FROM live_models WHERE id=%s", "source": "SELECT content FROM live_sources WHERE id=%s"}[table]
        row = connection.execute(statement, (identifier,)).fetchone()
        return row["content"] if row else None


def visible_snapshot() -> dict:
    private = snapshot()
    if not guest_schema.get():
        return private
    token = guest_schema.set(None)
    try:
        shared = snapshot()
    finally:
        guest_schema.reset(token)
    for kind in ("models", "sources", "jobs"):
        identifiers = {item["id"] for item in private[kind]}
        shared[kind] = private[kind] + [item for item in shared[kind] if item["id"] not in identifiers]
    return shared


def visible_record(table: str, identifier: str) -> dict | None:
    result = record(table, identifier)
    if result is None and guest_schema.get():
        token = guest_schema.set(None)
        try:
            return record(table, identifier)
        finally:
            guest_schema.reset(token)
    return result


def model_sources(model_id: str) -> list[dict]:
    with db() as connection:
        return [row['content'] for row in connection.execute("SELECT content FROM live_sources WHERE model_id=%s ORDER BY id", (model_id,))]


def visible_model_sources(model_id: str) -> list[dict]:
    if not guest_schema.get() or record("model", model_id) is not None:
        return model_sources(model_id)
    token = guest_schema.set(None)
    try:
        return model_sources(model_id)
    finally:
        guest_schema.reset(token)


def find_model_sources(model_id: str, terms: str) -> list[dict]:
    with db() as connection:
        return [row["content"] for row in connection.execute("""WITH criteria AS (SELECT websearch_to_tsquery('simple',%s) AS q)
              SELECT content FROM live_sources CROSS JOIN criteria WHERE model_id=%s AND content->>'fetchStatus'='ok'
                AND to_tsvector('simple',coalesce(content->>'text','')) @@ criteria.q
              ORDER BY ts_rank(to_tsvector('simple',coalesce(content->>'text','')), criteria.q) DESC, id LIMIT 6""", (terms, model_id))]


def research_history(model_id: str) -> list[dict]:
    from .evaluation import final_outcome
    from .exports import export_score
    from .workspace import read_workspace

    weights = read_workspace()["data"]["weights"]
    with db() as connection:
        current = connection.execute("SELECT content FROM live_models WHERE id=%s", (model_id,)).fetchone()
        versions = connection.execute("""SELECT created,job_id,content FROM research_revisions
                                     WHERE model_id=%s ORDER BY version DESC LIMIT 20""", (model_id,)).fetchall()
    result = []
    after = current["content"] if current else None
    for row in versions:
        before = row["content"]
        details = before.get("live") or {}
        after = after or before
        previous_sources = {item["sourceId"] for check in before["checks"] for item in check.get("evidence", [])}
        new_sources = {item["sourceId"] for check in after["checks"] for item in check.get("evidence", [])}
        result.append({"date": row["created"].isoformat(), "jobId": row["job_id"], "checks": before["checks"],
                       "name": before["name"], "niche": details.get("niche"), "provider": details.get("provider", "legacy-local"),
                       "model": details.get("inferenceModel"), "oldStatus": final_outcome(before["checks"]),
                       "newStatus": final_outcome(after["checks"]), "oldScore": export_score(before, weights),
                       "newScore": export_score(after, weights), "newSources": sorted(new_sources - previous_sources),
                       "decisions": [{"index": n, "reason": right["explanation"]} for n, (left, right)
                                     in enumerate(zip(before["checks"], after["checks"])) if left["result"] != right["result"]]})
        after = before
    return result


def revision(model_id: str, index: int, decision: dict) -> str:
    with db() as connection:
        found = connection.execute("SELECT content,job_id FROM live_models WHERE id=%s FOR UPDATE", (model_id,)).fetchone()
        if not found:
            return "missing"
        model = found["content"]
        evidence = set(decision["sourceIds"])
        known = {row["id"]: row["text"] for row in connection.execute(
            "SELECT id,content->>'text' AS text FROM live_sources WHERE model_id=%s AND content->>'fetchStatus'='ok'", (model_id,)
        )}
        check = model["checks"][index]
        verified = {item["sourceId"] for item in check.get("evidence", [])
                    if exact_quote(known.get(item["sourceId"]) or "", item["quote"])}
        if not evidence <= known.keys() or (decision["result"] != "review" and (not evidence or not evidence <= verified)):
            return "unverified"
        if decision["result"] == "passed" and any(check.get(key) for key in ("missing", "contradictions")):
            return "incomplete"
        updated = {**check, **decision, "date": datetime.now(timezone.utc).isoformat()}
        connection.execute("INSERT INTO research_revisions (model_id,job_id,content) VALUES (%s,%s,%s)",
                           (model_id, found["job_id"], Jsonb(model)))
        model["checks"][index] = updated
        connection.execute("UPDATE live_models SET content=%s, changed=now() WHERE id=%s", (Jsonb(model), model_id))
        connection.execute("INSERT INTO model_revisions (model_id,criterion,content) VALUES (%s,%s,%s)",
                           (model_id, index, Jsonb(updated)))
        entities.project(connection, model, inherited=model["live"].get("decisionScope") == "legacy")
        return "ok"


def provider_result(job_id: str, owner: str, bundle: dict) -> bool:
    with db() as connection:
        row = connection.execute("""UPDATE research_jobs SET provider_result=%s,
                     lease=CASE WHEN status='running' THEN now()+interval '4 minutes' ELSE lease END
                     WHERE id=%s AND provider_result IS NULL AND
                     ((owner=%s AND status='running' AND lease >= now()) OR
                      (payload->>'provider'='openai' AND status IN ('queued','paused','cancelled') AND EXISTS (
                          SELECT FROM usage_ledger
                          WHERE job_id=research_jobs.id AND response_id=%s AND status='complete')))
                     RETURNING status, owner""",
                                 (Jsonb(bundle), job_id, owner, bundle.get("response_id"))).fetchone()
        return bool(row and row["status"] == "running" and row["owner"] == owner)


def mcp_seen():
    with db() as connection:
        connection.execute("""INSERT INTO engine_settings VALUES (3,jsonb_build_object('lastSeen',now()))
                              ON CONFLICT(id) DO UPDATE SET content=excluded.content""")


def mcp_summary():
    with db() as connection:
        seen = connection.execute("SELECT content FROM engine_settings WHERE id=3").fetchone()
        jobs = connection.execute("""SELECT status, count(*) AS total FROM research_jobs
                                  WHERE payload->>'provider'='codex-mcp' AND status IN ('queued','running','paused') GROUP BY status""")
        last = connection.execute("""SELECT * FROM research_jobs WHERE payload->>'provider'='codex-mcp'
                                  AND status IN ('complete','review') ORDER BY finished DESC LIMIT 1""").fetchone()
        return {**(seen["content"] if seen else {"lastSeen": None}), "jobs": {row["status"]: row["total"] for row in jobs},
                "completed": public_job(last) if last else None}


def mcp_jobs():
    with db() as connection:
        return [public_job(row) for row in connection.execute("""SELECT * FROM research_jobs
                WHERE payload->>'provider'='codex-mcp' AND NOT coalesce((payload->>'savedOnly')::boolean,false)
                ORDER BY created DESC LIMIT 50""")]


def mcp_claim(job_id: str, owner: str):
    with db() as connection:
        return connection.execute("""UPDATE research_jobs SET owner=%s, status='running',
                   started=coalesce(started,now()),lease=now()+interval '10 minutes',error=NULL
                   WHERE id=%s AND payload->>'provider'='codex-mcp'
                   AND NOT coalesce((payload->>'savedOnly')::boolean,false) AND provider_result IS NULL
                   AND (status='queued' OR (status='running' AND lease < now()))
                   RETURNING *""", (owner, job_id)).fetchone()


def mcp_action(job_id, owner, action, *, step=0, bundle=None, reason=None, expected_draft=None):
    if action == "submit":
        with db() as connection:
            row = connection.execute("SELECT * FROM research_jobs WHERE id=%s FOR UPDATE", (job_id,)).fetchone()
            if not row or row["payload"].get("provider") != "codex-mcp":
                return False
            if row["provider_result"] is not None:
                return row["provider_result"] == bundle
            if expected_draft is not None and row["provider_draft"] != expected_draft:
                return False
            if row["owner"] != owner or row["status"] != "running":
                return False
            return connection.execute("""UPDATE research_jobs SET provider_result=%s,owner=NULL,lease=NULL,status='queued',stage=greatest(stage,1)
                                      WHERE id=%s AND lease >= now()""", (Jsonb(bundle), job_id)).rowcount == 1
    with db() as connection:
        return connection.execute("""UPDATE research_jobs SET stage=greatest(stage,%s),error=%s,
                     status=CASE WHEN %s='fail' THEN 'error' WHEN %s='release' THEN 'queued' ELSE status END,
                     finished=CASE WHEN %s='fail' THEN now() END,
                     owner=CASE WHEN %s IN ('fail','release') THEN NULL ELSE owner END,
                     lease=CASE WHEN %s IN ('fail','release') THEN NULL ELSE now()+interval '10 minutes' END
                     WHERE id=%s AND owner=%s AND status='running' AND lease >= now()
                     AND provider_result IS NULL AND payload->>'provider'='codex-mcp'""",
                                  (step, reason, action, action, action, action, action, job_id, owner)).rowcount == 1


def mcp_draft(job_id, owner, company, section, values):
    with db() as connection:
        row = connection.execute("""SELECT provider_draft, payload FROM research_jobs WHERE id=%s AND owner=%s
                     AND status='running' AND lease >= now() AND provider_result IS NULL
                     AND payload->>'provider'='codex-mcp' FOR UPDATE""", (job_id, owner)).fetchone()
        if not row:
            return False
        draft = row["provider_draft"]
        from .search import canonical
        identity = company.strip().casefold()
        companies = draft["companies"]
        if identity not in companies and (section != "company" and section != "model"
                                         or len(companies) >= row["payload"]["query"]["limit"]):
            return False
        item = companies.setdefault(identity, {"company": company, "sources": []})
        if section == "opportunity":
            draft["opportunities"][identity] = values
        elif section == "source":
            url = canonical(values["url"])
            originals = {canonical(source["url"]): source for source in item["sources"]}
            if not url or (url not in originals and len(originals) >= 10):
                return False
            if originals.get(url, {}).get("quote") and not values.get("quote"):
                values["quote"] = originals[url]["quote"]
            originals[url] = values
            item["sources"] = list(originals.values())
        else:
            item.update(values)
        connection.execute("UPDATE research_jobs SET provider_draft=%s WHERE id=%s", (Jsonb(draft), job_id))
    return True


def owner_profile(new=None):
    with db() as connection:
        if new is not None:
            connection.execute("""INSERT INTO engine_settings VALUES (4,%s) ON CONFLICT(id)
                                 DO UPDATE SET content=excluded.content""", (Jsonb(new),))
        row = connection.execute("SELECT content FROM engine_settings WHERE id=4").fetchone()
        return row["content"] if row else {}
