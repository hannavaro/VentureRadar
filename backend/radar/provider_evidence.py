from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from functools import lru_cache
import re
import time
from urllib.parse import urlsplit

from .audit import exact_quote
from .discovery import Candidate, country, industry_for
from .extraction import Material, collect_url, same_site
from .legal import RU_LICENSE, archived_license, rule_sources
from .provider_contracts import ResearchResult
from .search import canonical


def company_key(name: str) -> str:
    tokens = re.findall(r"[^\W_]+", name.casefold())
    suffixes = (("limited", "liability", "company"), ("s", "l"), ("s", "a"),
                ("l", "l", "c"), ("inc",), ("incorporated",), ("corp",),
                ("corporation",), ("limited",), ("ltd",), ("llc",), ("sl",),
                ("gmbh",), ("plc",), ("sas",), ("pty", "ltd"))
    for suffix in sorted(suffixes, key=len, reverse=True):
        if len(tokens) > len(suffix) and tuple(tokens[-len(suffix):]) == suffix:
            return " ".join(tokens[:-len(suffix)])
    return " ".join(tokens)


def company_aliases(name: str) -> set[str]:
    parts = [name.split("(", 1)[0], *re.findall(r"\(([^()]+)\)", name)]
    return {key for part in parts if (key := company_key(part))}


def find_leads(bundle, query, targets, names):
    provenance = {canonical(url) for url in bundle["source_ids"]}
    selected = {}
    catalog = []
    for lead in ResearchResult.model_validate(bundle["research"]).candidates:
        website = canonical(str(lead.website))
        if not website or not (market := country(lead.location)):
            continue
        names_for_lead = company_aliases(lead.company)
        if names and not any(company_aliases(name) & names_for_lead for name in names):
            continue
        industry = lead.industry or industry_for(lead.description) or "B2B SaaS"
        if query.industry and industry != query.industry:
            continue
        if query.market and query.market.casefold() not in f"{market} {lead.location}".casefold():
            continue
        host = (urlsplit(website).hostname or "").removeprefix("www.")
        if host in selected:
            continue
        refs = {canonical(str(item.url)): item for item in lead.sources
                if canonical(str(item.url)) and (not bundle["response_id"] or canonical(str(item.url)) in provenance)}
        if not refs or not any(same_site(url, website) for url in refs):
            continue
        target = next((item for item in targets if same_site(website, item.website)
                       and names_for_lead & company_aliases(item.company)), None)
        if targets and target is None:
            continue
        selected[host] = refs
        profile_url = next(url for url in refs if same_site(url, website))
        catalog.append(Candidate(host, lead.company, profile_url, website, lead.description, lead.location, market,
                                 industry, "mature", profile_url, tuple(refs), target.target_id if target else None))
    return catalog, selected


def material_for(url, source, candidate, legal_urls):
    if url in legal_urls:
        kind = "registry"
    elif same_site(url, candidate.website):
        kind = "pricing" if any(term in urlsplit(url).path.lower() for term in ("price", "pricing", "plans", "tarif")) else "company"
    else:
        kind = "reviews" if source.kind == "reviews" else "publication"
    material, _ = collect_url(url, kind)
    if kind in {"company", "pricing"} and not same_site(material.url, candidate.website):
        material = replace(material, kind="publication")
    return material


@lru_cache(maxsize=24)
def legal_material(url: str, hour: int):
    if url == RU_LICENSE and (entry := archived_license()):
        return Material(entry["copyUrl"], entry["title"], entry["text"], "registry", entry["edition"])
    return collect_url(url, "registry")[0]


def provider_materials(candidate, query, refs, provider, provenance, criterion=None, saved=()):
    legal_urls = rule_sources(query.jurisdiction)
    hour = int(time.time() // 3600)
    retained = {canonical(item.url): item for item in saved if item.status == "ok"}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {url: pool.submit(legal_material, url, hour) if url in legal_urls else
                   pool.submit(material_for, url, source, candidate, legal_urls)
                   for url, source in refs.items() if url not in retained or url in legal_urls}
        for url in legal_urls[:1]:
            if url not in futures:
                futures[url] = pool.submit(legal_material, url, hour)
        loaded = {}
        traces = []
        for url in dict.fromkeys([*refs, *futures]):
            material = futures[url].result() if url in futures else retained[url]
            loaded[material.url] = material
            proposed = refs[url].quote if url in refs else ""
            quote_status = ("verified" if exact_quote(material.text, proposed) else "unverified") if proposed else "not_submitted"
            traces.append({"provider": provider, "status": "ok" if material.status == "ok" else "unavailable",
                           "count": 1, "loaded": int(material.status == "ok"), "url": material.url,
                           "query": query.topic, "criterion": criterion if criterion is not None else -1,
                           "sourceIds": provenance.get(url, []), "quoteStatus": quote_status, "reason": material.status})
    return list(loaded.values()), traces
