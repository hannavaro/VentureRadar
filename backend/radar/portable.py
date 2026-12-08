"""Read-only export of examined dossiers and one-time import into an empty installation."""
import argparse
from copy import deepcopy
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from psycopg.types.json import Jsonb

from .contracts import ResearchQuery

PROVIDERS = {"openai", "codex-mcp", "legacy-local"}
DOSSIER_ID = re.compile(r"live-[a-f0-9]{24}")
SOURCE_ID = re.compile(r"src-[a-f0-9]{24}")
JOB_ID = re.compile(r"[A-Za-z0-9_-]{1,90}")
SENSITIVE = re.compile(r"sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----")


def create_bundle(connection):
    rows = connection.execute("""SELECT m.id,m.content,m.job_id,j.created,j.status,j.payload->>'provider' AS provider
                      FROM live_models m JOIN research_jobs j ON m.job_id=j.id
                      WHERE m.content->>'origin'='live' AND j.status IN ('complete','review')
                      ORDER BY m.id""").fetchall()
    models = []
    jobs = {}
    for row in rows:
        model = deepcopy(row["content"])
        live = model["live"]
        provider = live.get("provider") or row["provider"] or "legacy-local"
        live["provider"] = provider
        if live.get("estimate"):
            live["estimate"]["ownerBudget"] = None
        jobs[row["job_id"]] = {"id": row["job_id"], "created": row["created"].isoformat(),
                               "provider": provider, "status": row["status"]}
        models.append({"jobId": row["job_id"], "content": model})
    ids = [row["id"] for row in rows]
    sources = [row["content"] for row in connection.execute(
        "SELECT content FROM live_sources WHERE model_id=ANY(%s) ORDER BY id", (ids,))]
    revisions = []
    for row in connection.execute("SELECT model_id,job_id,content,created FROM research_revisions WHERE model_id=ANY(%s) ORDER BY version", (ids,)):
        live = row["content"].get("live", {})
        if live.get("estimate"):
            live["estimate"]["ownerBudget"] = None
        revisions.append({"modelId": row["model_id"], "jobId": row["job_id"], "content": row["content"],
                          "created": row["created"].isoformat()})
    return {"schema": 1, "jobs": list(jobs.values()), "models": models, "sources": sources, "revisions": revisions}


def valid_url(url):
    parsed = urlsplit(url)
    return bool(parsed.scheme in {"http", "https"} and parsed.hostname and not parsed.username and not parsed.password)


def import_bundle(connection, path):
    from . import entities
    if not path.is_file() or connection.execute("SELECT 1 FROM live_models LIMIT 1").fetchone():
        return 0
    if path.stat().st_size > 64_000_000:
        raise ValueError("Portable archive exceeds the size limit.")
    original = path.read_text(encoding="utf-8-sig")
    if SENSITIVE.search(original):
        raise ValueError("Portable archive contains a secret marker.")
    pack = json.loads(original)
    if pack.get("schema") != 1:
        raise ValueError("Unsupported portable archive schema.")
    jobs = {job["id"]: job for job in pack["jobs"]}
    models = {}
    for entry in pack["models"]:
        model = entry["content"]
        identifier = model["id"]
        live = model["live"]
        if (not DOSSIER_ID.fullmatch(identifier) or identifier in models or model.get("origin") != "live"
                or entry["jobId"] not in jobs or live["provider"] not in PROVIDERS
                or not valid_url(live["companySite"]) or len(model["checks"]) != 5):
            raise ValueError("Invalid dossier in portable archive.")
        models[identifier] = model
    groups = {job_id: [] for job_id in jobs}
    for entry in pack["models"]:
        groups[entry["jobId"]].append(entry["content"]["id"])
    for identifier, job in jobs.items():
        status = job.get("status", "review")
        if not JOB_ID.fullmatch(identifier) or job["provider"] not in PROVIDERS or status not in {"review", "complete"}:
            raise ValueError("Invalid job in portable archive.")
        query = ResearchQuery(topic="Перенос проверенных досье", limit=max(1, min(36, len(groups[identifier]))))
        payload = {"query": query.model_dump(mode="json"),
                   "model": job["provider"], "provider": job["provider"]}
        connection.execute("""INSERT INTO research_jobs (id,payload,status,stage,created,finished,result_ids)
                          VALUES (%s,%s,%s,7,%s,%s,%s) ON CONFLICT(id) DO NOTHING""",
                           (identifier, Jsonb(payload), status, job["created"], job["created"], Jsonb(groups[identifier])))
    for entry in pack["models"]:
        model = entry["content"]
        connection.execute("INSERT INTO live_models (id,job_id,content) VALUES (%s,%s,%s)",
                           (model["id"], entry["jobId"], Jsonb(model)))
    for source in pack["sources"]:
        if (not SOURCE_ID.fullmatch(source["id"]) or source.get("origin") != "live"
                or source["modelId"] not in models or not valid_url(source["originalUrl"])):
            raise ValueError("Invalid evidence in portable archive.")
        connection.execute("INSERT INTO live_sources (id,model_id,content) VALUES (%s,%s,%s)",
                           (source["id"], source["modelId"], Jsonb(source)))
    for revision in pack.get("revisions", []):
        if (revision["modelId"] not in models or not JOB_ID.fullmatch(revision["jobId"])
                or revision["content"].get("id") != revision["modelId"]
                or revision["content"].get("origin") != "live" or len(revision["content"]["checks"]) != 5):
            raise ValueError("Invalid dossier revision in portable archive.")
        connection.execute("INSERT INTO research_revisions (model_id,job_id,content,created) VALUES (%s,%s,%s,%s)",
                           (revision["modelId"], revision["jobId"], Jsonb(revision["content"]), revision["created"]))
    for model in models.values():
        entities.project(connection, model, inherited=model["live"].get("decisionScope") == "legacy")
    return len(models)


def main():
    from .storage import db
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["export"])
    parser.parse_args()
    with db() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        export = json.dumps(create_bundle(connection), ensure_ascii=False, separators=(",", ":"))
        if SENSITIVE.search(export):
            raise ValueError("Export contains a secret marker.")
        print(export)


if __name__ == "__main__":
    main()
