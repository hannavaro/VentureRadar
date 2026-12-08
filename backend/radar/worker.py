from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import logging
import re
import signal
import time
from uuid import uuid4
from urllib.parse import urlsplit

import psycopg

from . import storage
from .provider_evidence import company_key, find_leads, provider_materials
from .provider_contracts import ResearchResult
from .rating import venture_score
from .provider_settings import ProviderError
from .providers import OpenAIProvider, CodexMCPProvider
from .contracts import ResearchQuery
from .discovery import Candidate, DIRECTORY
from .evaluation import assemble, final_outcome, niche_duplicate, normalize_niche, product_quote
from .extraction import Material, official_document, same_site, quote_lines
from .mature import INDEX
from .public_web import FetchError
from .search import FAILURES, canonical
from .workflow import describe

log = logging.getLogger("radar")
stop = False


def stop_requested(_signal, _frame):
    global stop
    stop = True


def competitors_for(candidate: Candidate, catalog: list[Candidate]) -> list[dict]:
    tokens = set(re.findall(r"\b[a-z]{4,}\b", candidate.description.lower())) - {
        "software", "platform", "helps", "with", "business", "companies", "using", "their"
    }
    matches = [(len(tokens & set(re.findall(r"\b[a-z]{4,}\b", item.description.lower()))), item)
               for item in catalog if item.industry == candidate.industry and item.key != candidate.key]
    return [{"name": item.company, "market": item.market, "url": item.profile_url,
             "reason": "Похожий продукт из текущей поисковой выборки. Конкуренцию в сегменте нужно проверить."}
            for overlap, item in sorted(matches, key=lambda match: -match[0])[:3] if overlap >= 2]


def restore_candidate(identifier: str) -> Candidate | None:
    model = storage.record("model", identifier)
    if not model or not model.get("live"):
        return None
    live = model["live"]
    scenario = live.get("scenario", "startup")
    sources = storage.model_sources(identifier)
    profile = next((item["originalUrl"] for item in sources if item.get("sourceType") == "accelerator"), live.get("profileUrl", live["companySite"]))
    host = (urlsplit(live["companySite"]).hostname or "").removeprefix("www.")
    discovery_url = INDEX if scenario == "mature" else DIRECTORY
    return Candidate(host, model["analog"], profile, live["companySite"], model["problem"], live["location"],
                     model["market"], model["industry"], scenario, discovery_url=discovery_url,
                     references=tuple(live.get("discoveryRefs", ())), target_id=identifier)


def evaluation_guard(job_id: str, token: str) -> bool:
    policy = storage.performance()
    reason = "Вычисления приостановлены в настройках." if policy.get("drain") else None
    if reason:
        storage.auto_pause(job_id, token, reason, retry=not policy.get("drain"))
    return not reason


def research(row: dict, token: str):
    job_id = row["id"]
    payload = row["payload"]
    query = ResearchQuery.model_validate(payload["query"])
    provider = payload["provider"]
    criterion = payload.get("criterion")
    if not evaluation_guard(job_id, token):
        return
    target_ids = payload.get("refreshIds") or ([payload["targetModelId"]] if payload.get("targetModelId") else [])
    targets = [found for target in dict.fromkeys(target_ids) if (found := restore_candidate(target))]
    if target_ids and not targets:
        storage.finish(job_id, token, "review", "Исходное досье не найдено.")
        return
    catalog, selected, provenance, proposals = targets, {}, {}, {}
    bundle = row["provider_result"]
    if not payload.get("savedOnly"):
        if bundle is None:
            if not storage.stage(job_id, token, 0):
                return
            bundle = OpenAIProvider().research(row, targets).bundle()
            if not storage.provider_result(job_id, token, bundle):
                return
        if provider == "codex-mcp":
            bundle = CodexMCPProvider().research({**row, "provider_result": bundle}).bundle()
        for url, identifiers in bundle["source_ids"].items():
            if normalized := canonical(url):
                provenance.setdefault(normalized, []).extend(identifiers)
        catalog, selected = find_leads(bundle, query, targets, payload.get("candidateNames") or [])
        proposals = {company_key(item.company): item.analysis
                     for item in ResearchResult.model_validate(bundle["research"]).candidates}
    if not catalog:
        storage.finish(job_id, token, "review", "Нет кандидатов с подходящей географией и ссылками на оригиналы.")
        return
    if not storage.stage(job_id, token, 1, [asdict(candidate) for candidate in catalog]):
        return
    count = len(row["niches"])
    niches = row["niches"][:]
    unresolved = row["counts"].get("review", 0) + row["counts"].get("failed", 0)
    network_slots = 2
    pending = row.get("pending_evidence")
    with ThreadPoolExecutor(max_workers=network_slots) as pool:
        for start in range(row["cursor"], len(catalog), network_slots):
            if not evaluation_guard(job_id, token):
                return
            if payload.get("savedOnly"):
                def gather(candidate):
                    return cached_materials(candidate, payload.get("productSourceUrls", []))
            else:
                def gather(candidate):
                    stored, _ = cached_materials(candidate, []) if candidate.target_id else ([], [])
                    materials, traces = provider_materials(candidate, query, selected[candidate.key], provider, provenance, criterion,
                                                          saved=stored if payload.get("replayFromId") else ())
                    if candidate.target_id:
                        refreshed = {canonical(item.url) for item in materials if item.status == "ok"}
                        materials.extend(item for item in stored if canonical(item.url) not in refreshed)
                    return materials, traces
            futures = [(candidate, None if pending and index == row["cursor"] else
                        pool.submit(gather, candidate))
                       for index, candidate in enumerate(catalog[start:start + network_slots], start)]
            for index, (candidate, future) in enumerate(futures, start + 1):
                if stop or not storage.stage(job_id, token, 1):
                    return
                try:
                    if future is None:
                        materials = [Material(**item) for item in pending["materials"]]
                        searches = pending["searches"]
                    else:
                        materials, searches = future.result()
                        if not storage.save_pending(job_id, token, index, {"materials": [asdict(item) for item in materials], "searches": searches}):
                            return
                except Exception:
                    log.exception("collect failed for %s", candidate.key)
                    unresolved += 1
                    if not storage.checkpoint(job_id, token, index, "failed", errors=[{"company": candidate.company, "code": "extraction_failed"}]):
                        return
                    continue
                previous = storage.record("model", candidate.target_id) if candidate.target_id else None
                if criterion is not None and candidate.target_id:
                    terms = ("license OR licensing", "subscription OR monthly OR pricing", "lending OR underwriting OR custody OR safeguarding OR hold", "trading OR government", "valuation OR acquisition")[criterion]
                    cached = storage.find_model_sources(candidate.target_id, terms)
                    updated_urls = {material.url for material in materials if material.status == "ok"}
                    for item in cached:
                        if item["originalUrl"] not in updated_urls:
                            materials.append(Material(item["originalUrl"], item["title"], item["text"],
                                                      item["sourceType"], item["published"], stored_id=item["id"]))
                errors = [{"company": candidate.company, "code": trace["provider"] + "_" + trace["status"]} for trace in searches if trace["status"] in FAILURES]
                errors += [{"company": candidate.company, "code": material.status, "url": material.url}
                           for material in materials if material.status != "ok"]
                if not evaluation_guard(job_id, token) or not storage.stage(job_id, token, 2):
                    return
                lines = quote_lines(candidate, materials)
                if not any(source.kind in {"company", "accelerator", "pricing"} and source.status == "ok" for source in materials):
                    errors.append({"company": candidate.company, "code": "first_party_unavailable"})
                if not lines or not any(item.kind in {"company", "pricing"} and item.status == "ok" for item in materials):
                    unresolved += 1
                    if not storage.checkpoint(job_id, token, index, "failed", errors=errors + [
                            {"company": candidate.company, "code": "no_usable_source_fragment"}], searches=searches):
                        return
                    continue
                usage = {"seconds": 0}
                official_title = next((item.title for item in materials if item.kind == "company" and item.status == "ok"), "")
                proposal = proposals.get(company_key(candidate.company))
                niche = normalize_niche(proposal.title if proposal and proposal.scope else
                                        describe(candidate.description, official_title).niche)
                if not niche or (not candidate.target_id and any(niche_duplicate(niche, old) for old in niches)):
                    if not storage.checkpoint(job_id, token, index, "duplicates", errors=errors, seconds=usage["seconds"], searches=searches):
                        return
                    continue
                quote = product_quote(candidate, lines)
                if not storage.stage(job_id, token, 3):
                    return
                competitors = competitors_for(candidate, catalog)
                if not storage.stage(job_id, token, 4):
                    return
                result, evidence = assemble(candidate, None, materials, quote, query, competitors, payload["model"],
                                            payload.get("ownerBudget"), payload.get("ownerTeam", 1),
                                            proposal)
                if proposal and proposal.scope:
                    result["live"]["niche"] = niche
                result["live"].update(searches=searches, provider=provider, providerResponseId=bundle.get("response_id") if bundle else None)
                inherited = bool(payload.get("savedOnly") and previous and previous["live"].get("provider", "legacy-local") == "legacy-local")
                if payload.get("savedOnly") and previous and not inherited:
                    prior = previous["live"]
                    result["live"].update(provider=prior["provider"], providerResponseId=prior.get("providerResponseId"),
                                          searches=prior.get("searches", searches))
                    for field in ("researchAnalysis", "scoreEvidence", "scoreFactors", "scoreReasons", "plan"):
                        if field in prior:
                            result["live"][field] = prior[field]
                if inherited:
                    prior = previous["live"]
                    proposal = result["live"]["opportunity"]
                    prior.update(opportunity=proposal)
                    if not prior.get("provider"):
                        prior["decisionScope"] = "legacy"
                    result = previous
                if criterion is not None and previous:
                    previous["checks"][criterion] = result["checks"][criterion]
                    previous["live"]["searches"] = [*previous["live"].get("searches", []), *searches][-35:]
                    previous["live"].update(provider=provider, providerResponseId=result["live"].get("providerResponseId"))
                    if criterion == 4:
                        previous["valuation"] = result["valuation"]
                        previous["live"]["financialFacts"] = result["live"]["financialFacts"]
                    if criterion == 1:
                        previous["monetization"] = result["monetization"]
                        previous["live"]["tariff"] = result["live"]["tariff"]
                    result = previous
                elif not inherited:
                    known = previous or storage.record("model", result["id"])
                    if known:
                        for criterion_index, old_check in enumerate(known["checks"]):
                            if (old_check["result"] == "rejected" and old_check.get("evidence")
                                    and result["checks"][criterion_index]["result"] != "rejected"):
                                result["checks"][criterion_index] = old_check
                decision = final_outcome(result["checks"])
                unresolved += int((result["checks"][criterion]["result"] if criterion is not None else decision) == "review")
                factors = result["live"].get("scoreFactors") or []
                ranking = venture_score(factors, payload["weights"], result["checks"])
                visible = ((not query.strict or decision == "passed") and (not query.minScore or ranking is not None and ranking >= query.minScore)
                           and (not query.maxBudget or result["live"].get("estimate") and result["budget"] <= query.maxBudget)
                           and (not query.audience or result["audience"] == query.audience)
                           and (not query.monetization or result["monetization"] == query.monetization))
                stored_ids = {source.stored_id for source in materials if source.stored_id}
                if not storage.stage(job_id, token, 5) or not storage.checkpoint(job_id, token, index, decision, model=result,
                        evidence=[item for item in evidence if item["id"] not in stored_ids],
                        errors=errors, seconds=usage["seconds"], visible=visible, searches=searches,
                        inherited=inherited or result["live"].get("decisionScope") == "legacy"):
                    return
                niches.append(niche)
                count += 1
                if count >= query.limit:
                    storage.stage(job_id, token, 7)
                    finish_research(job_id, token, unresolved)
                    return
    storage.stage(job_id, token, 7)
    if count > 0:
        finish_research(job_id, token, unresolved or (bool(payload.get("candidateNames")) and count < len(payload["candidateNames"])))
    else:
        storage.finish(job_id, token, "review", "Открытых источников недостаточно для проверки кандидатов.")


def finish_research(job_id, token, unresolved):
    status = "review" if unresolved else "complete"
    storage.finish(job_id, token, status, "Часть решений требует дополнительных материалов." if unresolved else None)


def cached_materials(candidate: Candidate, urls: list[str]):
    records = sorted(storage.model_sources(candidate.target_id), key=lambda source: (source.get("collected", ""), source["id"]))
    originals = {}
    for source in records:
        if source.get("fetchStatus") == "ok" and source.get("text"):
            originals.setdefault((source["originalUrl"], source["text"]), source)
    materials = [Material(source["originalUrl"], source["title"], source["text"],
                          source["sourceType"], source["published"], stored_id=source["id"])
                 for source in originals.values()]
    for url in dict.fromkeys(urls):
        try:
            if same_site(url, candidate.website):
                kind = "pricing" if "pricing" in urlsplit(url).path else "company"
                material, _ = official_document(url, candidate.website, kind, int(time.time() // 3600))
                if (material.url, material.text) not in originals:
                    materials.append(material)
        except ValueError:
            continue
    return materials, []


def claim_work(token):
    from . import guest

    if row := storage.claim(token):
        return None, row
    if guest.enabled():
        for schema in guest.queued_schemas():
            scope = storage.guest_schema.set(schema)
            try:
                row = storage.claim(token)
                guest.update_queue(row is not None)
                if row:
                    return schema, row
            finally:
                storage.guest_schema.reset(scope)
    return None, None


def main():
    from .monitoring import enqueue_due

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, stop_requested)
    storage.migrate()
    next_monitor_check = 0.0
    while not stop:
        token = str(uuid4())
        try:
            if storage.performance().get("drain"):
                time.sleep(2)
                continue
            if time.monotonic() >= next_monitor_check:
                enqueue_due()
                next_monitor_check = time.monotonic() + 15
            schema, row = claim_work(token)
            if not row:
                time.sleep(1)
                continue
            log.info("processing %s at cursor %s", row["id"], row["cursor"])
            scope = storage.guest_schema.set(schema)
            try:
                research(row, token)
            except ProviderError as error:
                storage.auto_pause(row["id"], token, str(error))
            except FetchError as error:
                log.exception("public provider unavailable")
                storage.finish(row["id"], token, "error", f"Открытый поисковый провайдер недоступен ({error.code}). Повторите исследование.")
            except ValueError:
                log.exception("research data unavailable")
                storage.finish(row["id"], token, "error", "Поиск или извлечение данных прерваны. Проверьте провайдер и повторите.")
            except Exception:
                log.exception("research failed")
                storage.finish(row["id"], token, "error", "Обработка остановлена из-за внутренней ошибки.")
            finally:
                try:
                    if stop:
                        storage.release(row["id"], token)
                finally:
                    storage.guest_schema.reset(scope)
        except psycopg.Error:
            log.exception("database unavailable")
            time.sleep(3)


if __name__ == "__main__":
    main()
