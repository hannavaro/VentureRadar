from collections import defaultdict, deque
from dataclasses import dataclass
from functools import lru_cache
import json
import re
import time
from urllib.parse import urlsplit

from .contracts import ResearchQuery
from .public_web import FetchError, request
from .search import FAILURES, search_query

DIRECTORY = "https://yc-oss.github.io/api/companies/all.json"
EXCLUDED = re.compile(
    r"russia|belarus|azerbaijan|armenia|kazakhstan|kyrgyz|moldova|tajik|turkmen|uzbek|"
    r"moscow|petersburg|moskva|minsk|almaty|astana|cis countries|росси|беларус|казахстан",
    re.I,
)
MARKETS = {
    "united states": "США", "usa": "США", "canada": "Канада", "united kingdom": "Великобритания",
    "germany": "Германия", "france": "Франция", "netherlands": "Нидерланды", "australia": "Австралия",
    "sweden": "Швеция", "singapore": "Сингапур", "united arab emirates": "ОАЭ", "poland": "Польша",
    "brazil": "Бразилия", "south korea": "Южная Корея", "india": "Индия", "israel": "Израиль",
    "spain": "Испания", "japan": "Япония", "mexico": "Мексика", "nigeria": "Нигерия",
    "indonesia": "Индонезия", "switzerland": "Швейцария", "denmark": "Дания", "finland": "Финляндия",
    "norway": "Норвегия", "ireland": "Ирландия", "argentina": "Аргентина", "chile": "Чили",
    "colombia": "Колумбия", "egypt": "Египет", "saudi arabia": "Саудовская Аравия",
    "italy": "Италия", "portugal": "Португалия", "belgium": "Бельгия", "austria": "Австрия",
    "peru": "Перу", "kenya": "Кения", "philippines": "Филиппины", "turkey": "Турция",
    "taiwan": "Тайвань", "hong kong": "Гонконг", "china": "Китай", "vietnam": "Вьетнам",
    "south africa": "ЮАР", "new zealand": "Новая Зеландия", "estonia": "Эстония", "czech republic": "Чехия",
}
COUNTRY_NAMES = {**MARKETS, **{market.casefold(): market for market in MARKETS.values()}}
COUNTRY_PATTERN = re.compile(
    r"\b(" + "|".join(re.escape(name) for name in sorted(COUNTRY_NAMES, key=len, reverse=True)) + r")\b", re.I
)
INDUSTRIES = (
    ("Кибербезопасность", r"security|cyber|privacy|compliance"),
    ("Логистика", r"logistics|supply chain|warehous|freight|shipping"),
    ("HR Tech", r"recruit|recruiting|payroll|human resources|hr tech|workforce|hiring"),
    ("Образование", r"education|edtech|tutoring|classroom|teaching|school"),
    ("Финтех", r"fintech|accounting|invoic|financial|billing|payment"),
    ("E-commerce", r"commerce|retail|shopify|merchants|inventory|marketplace"),
    ("AI и данные", r"artificial intelligence|machine learning|generative|developer tools|analytics|\bai\b|\bdata\b"),
    ("B2B SaaS", r"saas|software|business tools|productivity|b2b|automation"),
)
INDUSTRY_RE = [(name, re.compile(pattern, re.I)) for name, pattern in INDUSTRIES]
STOP_TERMS = {"and", "for", "the", "with", "software", "products", "business", "product", "companies", "startup"}


@dataclass(frozen=True)
class Candidate:
    key: str
    company: str
    profile_url: str
    website: str
    description: str
    location: str
    market: str
    industry: str
    scenario: str = "startup"
    discovery_url: str = DIRECTORY
    references: tuple[str, ...] = ()
    target_id: str | None = None

@lru_cache(maxsize=3)
def directory(hour: int) -> list:
    for attempt in range(2):
        try:
            response = request(DIRECTORY, limit=28_000_000, transfer_seconds=45)
            if response.status != 200:
                raise FetchError(f"directory_http_{response.status}")
            records = json.loads(response.body)
            if not isinstance(records, list):
                raise FetchError("directory_invalid")
            return records
        except FetchError as error:
            if attempt or error.code not in {"network_failure", "time_limit", "dns_failure", "directory_http_502", "directory_http_503", "directory_http_504"}:
                raise
            time.sleep(1)
    raise AssertionError("unreachable")


def country(location: str) -> str | None:
    if EXCLUDED.search(location):
        return None
    match = COUNTRY_PATTERN.search(location)
    return COUNTRY_NAMES[match.group().casefold()] if match else None


def industry_for(text: str) -> str:
    return next((name for name, pattern in INDUSTRY_RE if pattern.search(text)), "")


def discover(query: ResearchQuery, terms: list[str], records: list | None = None) -> list[Candidate]:
    records = directory(int(time.time() // 3600)) if records is None else records
    words = {word for word in re.findall(r"[a-z0-9][a-z0-9-]+", " ".join(terms).lower()) if word not in STOP_TERMS}
    ranked = defaultdict(list)
    seen = set()
    for row in records:
        if not isinstance(row, dict) or (row.get("status") or "").lower() not in {"active", "public", "acquired"}:
            continue
        website, link = row.get("website") or "", row.get("url") or ""
        if not website.startswith(("http://", "https://")):
            continue
        try:
            host = urlsplit(website).hostname
        except ValueError:
            continue
        name = row.get("name") or ""
        if not host or not name or not link.startswith("https://www.ycombinator.com/companies/"):
            continue
        key = host.removeprefix("www.").lower()
        if key in seen:
            continue
        place = row.get("all_locations") or ""
        market = country(place)
        if not market or (query.market and query.market.casefold() not in {market.casefold(), place.casefold()}
                          and country(query.market) != market):
            continue
        excerpt = " ".join((row.get("one_liner") or row.get("long_description") or "").split())[:650]
        text = " ".join([row.get("industry") or "", *row.get("tags", []), excerpt])
        sector = industry_for(text)
        if not sector or (query.industry and query.industry != sector) or len(excerpt) < 18:
            continue
        matches = words & set(re.findall(r"[a-z0-9][a-z0-9-]+", text.lower()))
        if not matches and not query.industry:
            continue
        seen.add(key)
        candidate = Candidate(key, name[:120], link, website, excerpt, place[:150], market, sector)
        ranked[(sector, market)].append((len(matches), candidate))
    groups = deque(deque(model for _, model in sorted(items, key=lambda pair: (-pair[0], pair[1].key)))
                   for items in sorted(ranked.values(), key=lambda values: (-max(item[0] for item in values), values[0][1].market)))
    output = []
    while groups and len(output) < min(110, query.limit * 3):
        group = groups.popleft()
        output.append(group.popleft())
        if group:
            groups.append(group)
    return output


def search_articles(terms: str) -> list[str]:
    urls, traces = search_query(terms, int(time.time() // 3600))
    if not urls and all(trace["status"] in FAILURES for trace in traces):
        raise FetchError("article_search_unavailable")
    return list(urls)
