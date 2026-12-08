"""Compatibility projection from research dossiers to stable product and opportunity entities."""
from hashlib import sha256
from urllib.parse import urlsplit

from psycopg.types.json import Jsonb
from .legal import RULESET, archived_license, scope_rules


DDL = """
CREATE TABLE IF NOT EXISTS product_catalog (
    id text PRIMARY KEY, company_host text NOT NULL REFERENCES live_companies(host),
    product_key text NOT NULL, content jsonb NOT NULL,
    UNIQUE(company_host,product_key)
);
CREATE TABLE IF NOT EXISTS business_mechanisms (
    product_id text NOT NULL REFERENCES product_catalog(id), mechanism text NOT NULL,
    content jsonb NOT NULL, PRIMARY KEY(product_id,mechanism)
);
CREATE TABLE IF NOT EXISTS opportunities (
    id text PRIMARY KEY, product_id text NOT NULL REFERENCES product_catalog(id),
    dossier_id text NOT NULL REFERENCES live_models(id), jurisdiction text NOT NULL,
    content jsonb NOT NULL, UNIQUE(product_id,dossier_id,jurisdiction)
);
CREATE TABLE IF NOT EXISTS opportunity_comparables (
    opportunity_id text NOT NULL REFERENCES opportunities(id), product_id text NOT NULL REFERENCES product_catalog(id),
    content jsonb NOT NULL, PRIMARY KEY(opportunity_id,product_id)
);
CREATE TABLE IF NOT EXISTS opportunity_decisions (
    opportunity_id text NOT NULL REFERENCES opportunities(id), criterion smallint NOT NULL,
    content jsonb NOT NULL, PRIMARY KEY(opportunity_id,criterion)
);
CREATE TABLE IF NOT EXISTS opportunity_evidence (
    opportunity_id text NOT NULL, criterion smallint NOT NULL, source_id text NOT NULL REFERENCES live_sources(id),
    fragment_id text NOT NULL, content jsonb NOT NULL,
    PRIMARY KEY(opportunity_id,criterion,source_id,fragment_id),
    FOREIGN KEY(opportunity_id,criterion) REFERENCES opportunity_decisions(opportunity_id,criterion)
);
CREATE TABLE IF NOT EXISTS legal_rule_registry (
    jurisdiction text NOT NULL, activity text NOT NULL, version text NOT NULL, content jsonb NOT NULL,
    PRIMARY KEY (jurisdiction,activity,version)
);
"""


def key(prefix, *parts):
    return prefix + "-" + sha256("\n".join(parts).encode()).hexdigest()[:24]


def register_rules(connection):
    document = archived_license()
    for item in scope_rules("Россия", *RULESET, license_edition=document["edition"] if document else None):
        if document and item["effectiveEdition"]:
            item["document"] = {key: value for key, value in document.items() if key != "text"}
        connection.execute("""INSERT INTO legal_rule_registry VALUES (%s,%s,%s,%s)
                           ON CONFLICT(jurisdiction,activity,version) DO UPDATE SET content=excluded.content""",
                           (item["jurisdiction"], item["activity"], item["version"], Jsonb(item)))


def project(connection, model: dict, *, inherited=False):
    live = model.get("live") or {}
    site = live.get("companySite", "")
    host = (urlsplit(site).hostname or "").removeprefix("www.")
    if not host:
        return
    proposal = live.get("opportunity")
    default_key = "legacy:" + (live.get("niche") or model["id"])
    product_key = proposal["key"] if proposal else default_key
    product_id = key("product", host, product_key)
    jurisdiction = live.get("jurisdiction", "")
    opportunity_id = key("opportunity", product_id, model["id"], jurisdiction)
    connection.execute("INSERT INTO live_companies VALUES (%s,%s,%s) ON CONFLICT DO NOTHING", (host, model["analog"], site))
    products = proposal.get("offerCandidates", []) if proposal else []
    if not products:
        products = [{"key": product_key, "title": live.get("originalProduct") or model["analog"], "url": site}]
    for product in products:
        connection.execute("""INSERT INTO product_catalog VALUES (%s,%s,%s,%s)
                           ON CONFLICT (id) DO UPDATE SET content=excluded.content""",
                           (key("product", host, product["key"]), host, product["key"], Jsonb(product)))
    observed = proposal["commercialModel"].get("observed") if proposal else model.get("monetization")
    if observed and observed != "Не установлена":
        connection.execute("""INSERT INTO business_mechanisms VALUES (%s,%s,%s)
                           ON CONFLICT (product_id,mechanism) DO UPDATE SET content=excluded.content""",
                           (product_id, observed, Jsonb({"status": "observed" if proposal else "legacy",
                                                       "sources": proposal["commercialModel"]["tariffEvidence"] if proposal else []})))
    data = {"status": "proposed" if proposal else "legacy", **(proposal or {"title": model["name"]})}
    connection.execute("""INSERT INTO opportunities VALUES (%s,%s,%s,%s,%s)
                       ON CONFLICT (id) DO UPDATE SET content=excluded.content""",
                       (opportunity_id, product_id, model["id"], jurisdiction, Jsonb(data)))
    if proposal:
        connection.execute("""INSERT INTO opportunity_comparables VALUES (%s,%s,%s)
                           ON CONFLICT (opportunity_id,product_id) DO UPDATE SET content=excluded.content""",
                           (opportunity_id, product_id, Jsonb(proposal["comparable"])))
    for check in model["checks"]:
        origin = "legacy" if not proposal or inherited else "opportunity"
        connection.execute("""INSERT INTO opportunity_decisions VALUES (%s,%s,%s)
                           ON CONFLICT (opportunity_id,criterion) DO UPDATE SET content=excluded.content""",
                           (opportunity_id, check["index"], Jsonb({**check, "scope": origin})))
        for item in check.get("evidence", []):
            source_id = item["sourceId"]
            fragment_id = item.get("fragmentId") or key("quote", item["quote"])
            connection.execute("""INSERT INTO opportunity_evidence
                               SELECT %s,%s,id,%s,%s FROM live_sources WHERE id=%s
                               ON CONFLICT DO NOTHING""",
                               (opportunity_id, check["index"], fragment_id, Jsonb(item), source_id))
