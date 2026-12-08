"""Independent discovery index. Its figures prioritize candidates, never prove valuations."""
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
import re
import time
from urllib.parse import urljoin, urlsplit

from lxml import html

from .contracts import ResearchQuery
from .discovery import Candidate, country, industry_for
from .public_web import FetchError, document

INDEX = "https://en.wikipedia.org/wiki/List_of_unicorn_startup_companies"
WIKI = "https://en.wikipedia.org"


def clean(element) -> str:
    return " ".join(re.sub(r"\[\d+\]", "", element.text_content()).split())


def article_url(links: list[str]) -> str:
    for link in links:
        value = urljoin(INDEX, link)
        parsed = urlsplit(value)
        if parsed.scheme == "https" and parsed.hostname == "en.wikipedia.org" and parsed.path.startswith("/wiki/"):
            return value
    return ""


@lru_cache(maxsize=2)
def index_rows(hour: int) -> list[tuple]:
    page = html.fromstring(document(INDEX, limit=5_000_000).body)
    rows = []
    for table in page.xpath("//table[contains(@class,'wikitable')]"):
        header = [clean(cell).lower() for cell in table.xpath("(.//tr)[1]/th")]
        if len(header) < 5 or "company" not in header[0] or "valuation" not in header[1] or "industry" not in header[3]:
            continue
        for row in table.xpath(".//tr")[1:]:
            cells = row.xpath("./td|./th")
            if len(cells) < 5:
                continue
            label, amount, _, industry, location = [clean(cell) for cell in cells[:5]]
            label = re.sub(r"\s*\((?:company|business)\)$", "", label, flags=re.I)
            market = country(location)
            article = article_url(cells[0].xpath(".//a/@href"))
            if not (label and market and article and re.fullmatch(r"\d+(?:\.\d+)?", amount.replace(",", ""))):
                continue
            reference_ids = [urlsplit(href).fragment for href in row.xpath(".//sup//a/@href")
                             if urlsplit(href).fragment.startswith("cite_note")]
            refs = []
            for key in reference_ids[:2]:
                refs.extend(page.xpath("//*[@id=$identity]//a[contains(@class,'external')]/@href", identity=key)[:1])
            rows.append((label, article, location, market, industry, float(amount.replace(",", "")), tuple(refs)))
    if not rows:
        raise FetchError("mature_index_empty")
    return rows


def resolve(row: tuple, hour: int) -> Candidate | None:
    name, profile, location, market, industry, _, references = row
    try:
        page = html.fromstring(document(profile, limit=2_500_000).body)
    except (FetchError, ValueError):
        return None
    urls = page.xpath("//table[contains(@class,'infobox')]//tr[th[contains(translate(normalize-space(.),'WEBSITE','website'),'website')]]//a[@rel='nofollow']/@href")
    if not urls:
        urls = page.xpath("//table[contains(@class,'infobox')]//tr[th[contains(translate(normalize-space(.),'WEBSITE','website'),'website')]]//a/@href")
    site = next((url for url in urls if url.startswith("https://") and urlsplit(url).hostname and "wikipedia.org" not in urlsplit(url).hostname), "")
    paragraphs = [clean(node) for node in page.xpath("//div[contains(@class,'mw-parser-output')]/p | //section[@data-mw-section-id='0']/p")]
    overview = next((line[:500] for line in paragraphs if len(line) > 85), "")
    sector = industry_for(industry + " " + overview)
    if not sector and re.search(r"application|platform|software|tool|brokerage", overview, re.I):
        sector = "B2B SaaS"
    if not site or not overview or not sector:
        return None
    citations = []
    for paragraph in page.xpath("//p"):
        paragraph_text = clean(paragraph)
        if not re.search(r"valuation|valued at|market capitali[sz]ation|investment round", paragraph_text, re.I):
            continue
        for locator in paragraph.xpath(".//a[starts-with(@href,'#cite_note')]/@href"):
            citations.extend(page.xpath("//*[@id=$identity]//a[contains(@class,'external')]/@href", identity=locator[1:])[:1])
    rooted = sorted(set(citations), key=lambda url: (urlsplit(url).hostname != urlsplit(site).hostname, -citations.index(url)))
    refs = tuple(dict.fromkeys([*rooted[:3], *references]))
    return Candidate(urlsplit(site).hostname.removeprefix("www."), name, profile, site, overview, location, market, sector, "mature", INDEX, refs)


def mature_candidates(query: ResearchQuery, terms: list[str], streams: int) -> list[Candidate]:
    groups = defaultdict(list)
    keywords = set(re.findall(r"[a-z]{4,}", " ".join(terms).lower())) - {"software", "companies", "business", "startup"}
    for row in index_rows(int(time.time() // 3600)):
        sector = industry_for(row[4])
        if row[5] < .3 or (query.market and query.market.casefold() not in {row[2].casefold(), row[3].casefold()}) or (query.industry and sector != query.industry):
            continue
        overlap = len(keywords & set(re.findall(r"[a-z]{4,}", row[4].lower())))
        groups[(row[3], sector)].append((overlap, row))
    buckets = deque(deque(row for _, row in sorted(items, key=lambda x: -x[0])) for items in sorted(groups.values(), key=lambda items: -max(x[0] for x in items)))
    selected = []
    while buckets and len(selected) < min(49, max(10, query.limit * 2)):
        group = buckets.popleft()
        selected.append(group.popleft())
        if group:
            buckets.append(group)
    hour = int(time.time() // 3600)
    with ThreadPoolExecutor(max_workers=streams) as pool:
        resolved = pool.map(lambda row: resolve(row, hour), selected)
        return [item for item in resolved if item is not None and (not query.industry or item.industry == query.industry)]
