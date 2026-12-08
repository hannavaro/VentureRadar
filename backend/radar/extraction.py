from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from hashlib import sha256
from html.parser import HTMLParser
import re
import time
from urllib.parse import urljoin, urlsplit

import trafilatura
from lxml import etree, html

from .discovery import Candidate, search_articles
from .public_web import FetchError, document, robot_rules
from .search import SearchResult, canonical, search_query, trace

TYPE_LABELS = {
    "company": "Официальный сайт", "pricing": "Официальный тариф", "accelerator": "Профиль акселератора",
    "directory": "Открытый каталог", "publication": "Независимая публикация", "registry": "Государственный источник",
    "reviews": "Отзывы пользователей",
}


@dataclass(frozen=True)
class Material:
    url: str
    title: str
    text: str
    kind: str
    published: str | None = None
    status: str = "ok"
    stored_id: str | None = None

    def id(self, model_id: str) -> str:
        if self.stored_id:
            return self.stored_id
        version = sha256(self.text.encode()).hexdigest() if self.status == "ok" else self.status
        return "src-" + sha256(f"{model_id}:{self.url}:{version}".encode()).hexdigest()[:24]

    def as_record(self, model_id: str, excerpt: str | None = None) -> dict:
        key = self.id(model_id)
        return {
            "id": key, "origin": "live", "modelId": model_id, "url": f"/sources?original={key}",
            "originalUrl": self.url, "title": self.title[:250], "text": self.text if self.status == "ok" else "",
            "published": self.published, "collected": datetime.now(timezone.utc).date().isoformat(),
            "kind": TYPE_LABELS[self.kind], "sourceType": self.kind, "fetchStatus": self.status,
            "claim": excerpt or ("Материал недоступен" if self.status != "ok" else "Контекст продукта и проверки"),
            "excerpt": excerpt or self.text[:460], "confidence": "high" if self.kind in {"company", "pricing", "registry"}
            and self.status == "ok" else "medium" if self.status == "ok" else "low",
            "contentHash": sha256(self.text.encode()).hexdigest() if self.status == "ok" else None,
        }


class PageLinks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links: list[str] = []
        self.description = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        values = dict(attrs)
        if tag == "a" and values.get("href"):
            self.links.append(values["href"])
        if tag == "meta" and (values.get("name") or values.get("property")) in {"description", "og:description"}:
            self.description = values.get("content") or self.description


def product_lines(body: bytes) -> list[str]:
    page = html.fromstring(body)
    roots = page.xpath("//main | //*[@role='main']")
    if not roots:
        return []
    root = roots[0]
    for node in root.xpath(".//script | .//style | .//svg | .//template | .//noscript | .//nav | .//footer | .//*[@hidden]"):
        node.drop_tree()
    lines = []
    for node in root.xpath(".//p | .//li | .//h1 | .//h2 | .//h3 | .//tr"):
        if node.xpath(".//p | .//li | .//tr"):
            continue
        line = " ".join(node.text_content().split())
        if 16 <= len(line) <= 460:
            lines.append(line)
    return list(dict.fromkeys(lines))


def collect_url(url: str, kind: str) -> tuple[Material, list[str]]:
    try:
        result = document(url)
        if result.content_type not in {"text/html", "application/xhtml+xml", "text/plain", ""}:
            raise FetchError("unsupported_type")
        found = trafilatura.bare_extraction(result.body, url=result.url, include_comments=False,
                                            include_tables=True, favor_precision=True, with_metadata=True)
        links = PageLinks()
        links.feed(result.body.decode("utf-8", "replace"))
        raw = found.as_dict() if found else {}
        text = (raw.get("text") or "").strip()
        if kind in {"company", "pricing"} and result.content_type in {"text/html", "application/xhtml+xml"}:
            try:
                visible = product_lines(result.body)
            except (ValueError, etree.ParserError):
                visible = []
            novel = [line for line in visible if line not in text]
            text = text[:28_000] + "\n" + "\n".join(novel)
        description = " ".join(links.description.split())
        if description and description not in text:
            text = description + "\n" + text
        if len(text.strip()) < 50:
            raise FetchError("empty_document")
        if re.search(r"^\s*(just a moment|access denied|enable javascript and cookies|verify you are human)\b", text, re.I):
            raise FetchError("blocked_content")
        title = raw.get("title") or urlsplit(result.url).hostname or result.url
        date = raw.get("date")
        return Material(result.url, str(title), text[:62_000] if kind in {"company", "pricing", "registry"} else text[:28_000], kind,
                        date if isinstance(date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date) else None), links.links
    except (FetchError, ValueError, UnicodeError) as error:
        return Material(url, urlsplit(url).hostname or url, "", kind, status=getattr(error, "code", "parse_error")), []


def pricing_link(material: Material, links: list[str]) -> str | None:
    if material.status != "ok":
        return None
    host = urlsplit(material.url).hostname
    for link in links:
        target = urljoin(material.url, link)
        parts = urlsplit(target)
        if parts.hostname == host and re.search(r"/(pricing|tariffs|plans)(?:/|$)", parts.path, re.I):
            return target
    return None


SITE_PATHS = {
    1: (r"/(?:pricing|price|plans|tariffs)(?:/|$)", "pricing"),
    2: (r"/(?:terms(?:-of-(?:service|use))?|legal/terms|terms-and-conditions|tos)(?:/|$)|safeguard|keep(?:s)?-your-money-safe", "terms"),
    3: (r"/(?:about(?:-us)?|features|product|solutions)(?:/|$)", "about"),
    4: (r"/(?:blog|company|press|newsroom|news|announcements)/(?:[^/]+/)*(?:[^/]*(?:funding|valuation|raises|series-[a-z](?:[-/]|$)|tender-))", ""),
}


def site_host(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def same_site(url: str, origin: str) -> bool:
    target, root = site_host(url), site_host(origin)
    return bool(root and (target == root or target.endswith("." + root)))


@lru_cache(maxsize=256)
def official_document(url: str, root: str, kind: str, hour: int) -> tuple[Material, list[str]]:
    source, links = collect_url(url, kind)
    if source.status == "ok" and not same_site(source.url, root):
        return Material(source.url, source.title, source.text, "publication", source.published), []
    return source, links


@lru_cache(maxsize=128)
def sitemap_urls(root: str, hour: int) -> tuple[tuple[str, ...], str]:
    try:
        rules = robot_rules(root, hour)
        declared = rules.site_maps() if rules else None
    except FetchError as error:
        return (), error.code
    pending = list(dict.fromkeys(declared or [root + "/sitemap.xml"]))
    pages, visited, error_code = set(), set(), ""
    while pending and len(visited) < 4:
        sitemap = pending.pop(0)
        if sitemap in visited or not same_site(sitemap, root):
            continue
        visited.add(sitemap)
        try:
            response = document(sitemap, limit=1_800_000)
            if not same_site(response.url, root):
                continue
            xml = etree.fromstring(response.body, parser=etree.XMLParser(resolve_entities=False, no_network=True))
            if xml.getroottree().docinfo.doctype:
                continue
            for loc in xml.xpath("./*/*[local-name()='loc']/text()")[:3000]:
                loc = canonical(loc.strip())
                if not loc or not same_site(loc, root):
                    continue
                if etree.QName(xml).localname == "sitemapindex":
                    if re.search(r"blog|article|post|press|news|page", loc, re.I):
                        pending.insert(0, loc)
                    else:
                        pending.append(loc)
                else:
                    pages.add(loc)
        except (FetchError, ValueError, etree.XMLSyntaxError) as error:
            error_code = getattr(error, "code", "invalid_sitemap")
    return tuple(sorted(pages)), error_code


def official_links(candidate: Candidate, limit: int, criterion: int | None, hour: int):
    homepage, raw = official_document(candidate.website, candidate.website, "company", hour)
    base = urlsplit(homepage.url if homepage.status == "ok" and homepage.kind == "company" else candidate.website)
    root = f"{base.scheme}://{base.netloc}"
    links = set()
    for link in raw:
        try:
            target = canonical(urljoin(homepage.url, link))
            if target and same_site(target, root):
                links.add(target)
        except ValueError:
            continue
    sitemaps, error = sitemap_urls(root, hour)
    if criterion in {None, 4} and not any(re.search(SITE_PATHS[4][0], urlsplit(link).path, re.I) for link in links):
        sections = sorted((link for link in links if re.fullmatch(r"/(?:blog|news|press|newsroom)/?", urlsplit(link).path)),
                          key=lambda link: (not urlsplit(link).path.startswith("/blog"), len(link)))
        for section in sections[:1]:
            listing, entries = official_document(section, root, "company", hour)
            for link in entries:
                try:
                    target = canonical(urljoin(listing.url, link))
                    if target and same_site(target, root):
                        links.add(target)
                except ValueError:
                    continue
    traces = []
    materials = [homepage]
    for index, (pattern, default_path) in SITE_PATHS.items():
        if criterion is not None and index != criterion:
            continue
        matches = [link for link in links | set(sitemaps) if re.search(pattern, urlsplit(link).path, re.I)]
        if index == 4:
            def sort_key(link):
                path = urlsplit(link).path
                round_match = re.search(r"series-([a-z])(?:[-/]|$)", path, re.I)
                return (not bool(re.search(r"valuation|tender-", path, re.I)),
                        -ord(round_match[1].lower()) if round_match else 0, len(path), path)
            matches.sort(key=sort_key)
        else:
            root_host = site_host(root)
            matches.sort(key=lambda link: (site_host(link) != root_host,
                                           len(urlsplit(link).path.strip("/").split("/")), link not in links, len(link), link))
        if default_path:
            matches.append(root + "/" + default_path)
        found = []
        for link in list(dict.fromkeys(matches))[:max(limit, 3) if index == 4 else max(limit, 2)]:
            source, _ = official_document(link, root, "pricing" if index == 1 else "company", hour)
            materials.append(source)
            if source.status == "ok" and source.kind != "publication":
                found.append(source.url)
        reason = error if not sitemaps else ""
        status = "ok" if found else "blocked" if reason in {"robots_denied", "robots_unavailable"} else "empty"
        traces.append({**trace("official-site", root, SearchResult(status, tuple(found), reason)), "criterion": index})
    return materials, traces


def first_party(candidate: Candidate) -> list[Material]:
    company, links = collect_url(candidate.website, "company")
    start = (urlsplit(candidate.website).hostname or "").removeprefix("www.")
    final = (urlsplit(company.url).hostname or "").removeprefix("www.")
    if company.status == "ok" and start != final and not final.endswith("." + start):
        company = Material(company.url, company.title, company.text, "publication", company.published)
        links = []
    profile, _ = collect_url(candidate.profile_url, "accelerator" if candidate.scenario == "startup" else "directory")
    directory = Material(candidate.discovery_url, f"Профиль {candidate.company} в открытом каталоге",
                         f"{candidate.company}\n{candidate.description}\n{candidate.location}", "directory")
    materials = [company, profile, directory]
    pricing = pricing_link(company, links)
    if pricing:
        materials.append(collect_url(pricing, "pricing")[0])
    return materials


def independent(candidate: Candidate, *, additional: bool = False) -> tuple[list[Material], list[str]]:
    try:
        phrase = f"{candidate.company} valuation" if additional else candidate.company
        urls = search_articles(phrase)
    except FetchError as error:
        return [], [error.code]
    urls = [url for url in urls if urlsplit(url).hostname not in {candidate.key, f"www.{candidate.key}",
            "news.ycombinator.com", "www.ycombinator.com"}][:2 if additional else 1]
    with ThreadPoolExecutor(max_workers=2) as pool:
        materials = list(pool.map(publication, urls))
    return materials, []


def publication(url: str) -> Material:
    host = urlsplit(url).hostname or ""
    government = host in {"cbr.ru", "www.cbr.ru", "pravo.gov.ru"} or host.endswith((".gov", ".gov.ru", ".gov.uk", ".gov.au", ".gc.ca", ".gov.sg", ".europa.eu"))
    return collect_url(url, "registry" if government else "publication")[0]


def criterion_queries(candidate: Candidate, jurisdiction: str) -> tuple[str, ...]:
    name = candidate.company
    scope = candidate.description.split(".", 1)[0][:85]
    region = jurisdiction or "launch jurisdiction"
    licensing = f"{region} {scope} licensing regulator guidance"
    if region.casefold() in {"россия", "рф", "russia"}:
        licensing = f"Россия лицензирование {candidate.industry} закон регулятор"
    return (licensing, f"{name} pricing subscription monthly plans", f"{name} terms lending underwriting custody funds",
            f"{name} product documentation customers", f"{name} valuation post-money funding round")


@lru_cache(maxsize=256)
def indexed_material(url: str, hour: int) -> Material:
    return publication(url)


def targeted(candidate: Candidate, jurisdiction: str, limit: int, criterion: int | None = None):
    from .contracts import ResearchQuery
    from .edgar import filing_links
    from .evaluation import analyze_evidence, identity_matches
    from .legal import rule_sources

    hour = int(time.time() // 3600)
    materials, traces = official_links(candidate, limit, criterion, hour)
    previous_urls = {item.url for item in materials if item.status == "ok"}
    materials.extend(source for source in first_party(candidate) if source.url not in previous_urls)
    if criterion in {None, 0}:
        materials.extend(indexed_material(url, hour) for url in rule_sources(jurisdiction))
    seen = {canonical(item.url) for item in materials if item.status == "ok"}
    for index, phrase in enumerate(criterion_queries(candidate, jurisdiction)):
        if criterion is not None and index != criterion:
            continue
        checks, _, _ = analyze_evidence(candidate, materials, ResearchQuery(topic="Search", jurisdiction=jurisdiction), "probe")
        if checks[index]["result"] != "review":
            continue
        if index == 4:
            for url in candidate.references[:4]:
                if canonical(url) and canonical(url) not in seen:
                    seen.add(canonical(url))
                    if same_site(url, candidate.website):
                        materials.append(official_document(url, candidate.website, "company", hour)[0])
                    else:
                        materials.append(indexed_material(url, hour))
            if limit > 1:
                filings, message = filing_links(candidate.company)
                if filings:
                    materials.extend(indexed_material(url, hour) for url in filings if canonical(url) not in seen)
                    seen.update(canonical(url) for url in filings)
                traces.append({**trace("sec-edgar", candidate.company,
                                       SearchResult("ok" if filings else "empty", filings, message)), "criterion": index})
            checks, _, _ = analyze_evidence(candidate, materials, ResearchQuery(topic="Search", jurisdiction=jurisdiction), "probe")
            if checks[index]["result"] != "review":
                continue
        fallback = f"{candidate.company} valuation" if index == 4 else f"{candidate.company} pricing" if index == 1 else candidate.company
        for fallback_only in (False, True):
            found, attempts = search_query(phrase, hour, fallback=fallback, fallback_only=fallback_only)
            traces.extend({**attempt, "criterion": index} for attempt in attempts[:-1])
            metric = {**attempts[-1], "criterion": index, "loaded": 0, "related": 0}
            selected = 0
            for url in sorted(found, key=lambda link: not same_site(link, candidate.website)):
                host = site_host(url)
                if canonical(url) in seen or not host or host == "news.ycombinator.com" or host.endswith(("wikipedia.org", "wikidata.org")):
                    continue
                seen.add(canonical(url))
                if index != 0 and same_site(url, candidate.website):
                    material, _ = official_document(url, candidate.website, "pricing" if index == 1 else "company", hour)
                else:
                    material = indexed_material(url, hour)
                if material.status == "ok":
                    metric["loaded"] += 1
                    related = same_site(material.url, candidate.website) or identity_matches(
                        candidate.company, material.title + " " + material.text[:5200])
                    if not related and not (index == 0 and material.kind == "registry"):
                        selected += 1
                        if selected >= limit:
                            break
                        continue
                    metric["related"] += 1
                materials.append(material)
                selected += 1
                if selected >= limit:
                    break
            traces.append(metric)
            if fallback_only or attempts[-1]["provider"] != "searxng":
                break
            checks, _, _ = analyze_evidence(candidate, materials, ResearchQuery(topic="Search", jurisdiction=jurisdiction), "probe")
            if checks[index]["result"] != "review":
                break
    # One retained version per resolved URL. Preserve the authoritative source type and successful retrieval.
    output = {}
    priority = {"company": 0, "pricing": 0, "registry": 0, "publication": 1, "accelerator": 2, "directory": 3}
    for item in materials:
        key = canonical(item.url) or item.url
        existing = output.get(key)
        if not existing or (item.status != "ok", priority[item.kind]) < (existing.status != "ok", priority[existing.kind]):
            output[key] = item
    return list(output.values()), traces


def quote_lines(candidate: Candidate, materials: list[Material]) -> list[tuple[Material, str]]:
    lines = []
    ordered = sorted(materials, key=lambda source: {"directory": 0, "company": 1, "pricing": 2, "accelerator": 3,
                                                     "publication": 4}.get(source.kind, 5))
    for material in ordered:
        if material.status != "ok":
            continue
        paragraphs = re.split(r"\n+|(?<=[.!?])\s+(?=[A-ZА-Я])", material.text)
        good = [clean for paragraph in paragraphs if 28 <= len(clean := " ".join(paragraph.split())) <= 360]
        lines += [(material, line) for line in dict.fromkeys(good[:4])]
    return lines[:19]
