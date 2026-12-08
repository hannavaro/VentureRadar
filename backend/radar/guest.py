"""A public browser and its Codex client share a private PostgreSQL schema."""

from hashlib import sha256
import os
import re

from psycopg import sql

from . import entities, storage

DDL = """
CREATE TABLE IF NOT EXISTS public.guest_sessions (
    schema_name text PRIMARY KEY, codex_digest text UNIQUE,
    queued boolean NOT NULL DEFAULT false, last_served timestamptz NOT NULL DEFAULT now()
);
"""
COOKIE = "__Host-radar-guest"
TOKEN = re.compile(r"[0-9a-f]{64}")


def enabled():
    return os.environ.get("VENTURERADAR_PUBLIC_GUEST") == "1"


def digest(token):
    return sha256(token.encode()).hexdigest()


def browser_schema(token, create=False):
    if not token or not TOKEN.fullmatch(token):
        return None
    schema = "radar_guest_" + digest(token)[:48]
    with storage.db() as connection:
        if connection.execute("SELECT 1 FROM public.guest_sessions WHERE schema_name=%s", (schema,)).fetchone():
            return schema
        if not create:
            return None
        inserted = connection.execute("INSERT INTO public.guest_sessions(schema_name) VALUES (%s) "
                                      "ON CONFLICT DO NOTHING RETURNING schema_name", (schema,)).fetchone()
        if inserted:
            from .monitoring import DDL as monitor_ddl

            identifier = sql.Identifier(schema)
            connection.execute(sql.SQL("CREATE SCHEMA {}").format(identifier))
            connection.execute(sql.SQL("SET LOCAL search_path TO {}").format(identifier))
            connection.execute(storage.DDL)
            connection.execute(entities.DDL)
            connection.execute(monitor_ddl)
            entities.register_rules(connection)
    return schema


def codex_schema(authorization):
    token = authorization.removeprefix("Bearer ")
    if token == authorization or not TOKEN.fullmatch(token):
        return None
    with storage.db() as connection:
        row = connection.execute("SELECT schema_name FROM public.guest_sessions WHERE codex_digest=%s", (digest(token),)).fetchone()
    return row["schema_name"] if row else None


def queued_schemas():
    with storage.db() as connection:
        return [row["schema_name"] for row in connection.execute("SELECT schema_name FROM public.guest_sessions WHERE queued ORDER BY last_served")]


def update_queue(claimed):
    with storage.db() as connection:
        schema = storage.guest_schema.get()
        if claimed:
            connection.execute("UPDATE public.guest_sessions SET last_served=now() WHERE schema_name=%s", (schema,))
            return
        connection.execute("SELECT 1 FROM public.guest_sessions WHERE schema_name=%s FOR UPDATE", (schema,))
        pending = connection.execute("""SELECT 1 FROM research_jobs WHERE
            (status IN ('queued','running') OR (status='paused' AND resume_after IS NOT NULL))
            AND (payload->>'provider'='openai' OR provider_result IS NOT NULL OR payload->>'savedOnly'='true') LIMIT 1""").fetchone()
        if not pending:
            connection.execute("UPDATE public.guest_sessions SET queued=false WHERE schema_name=%s", (schema,))
