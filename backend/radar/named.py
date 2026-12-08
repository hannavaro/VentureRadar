"""Resolve named companies from public indexes without supplied evidence URLs."""
import json
import re
import time
from urllib.parse import quote, urlencode, urlsplit

from .contracts import ResearchQuery
from .discovery import Candidate, DIRECTORY, country, directory, industry_for
from .mature import WIKI, index_rows, resolve
from .public_web import FetchError, request

WIKIDATA = "https://www.wikidata.org/w/api.php"


def name_key(name: str) -> str:
    return re.sub(r"[^\w]+", "", name.casefold())


def wiki_named(name: str, hour: int) -> Candidate | None:
    params = {"action": "query", "list": "search", "srsearch": name, "srlimit": 6, "format": "json"}
    response = request(WIKI + "/w/api.php?" + urlencode(params), limit=200_000)
    if response.status != 200:
        raise FetchError(f"wikipedia_http_{response.status}")
    for row in json.loads(response.body).get("query", {}).get("search", []):
        title = row["title"]
        label = re.sub(r"\s*\([^()]+\)$", "", title)
        label = re.sub(r"\s+(?:Markets|Technologies|Software|Inc\.?)$", "", label, flags=re.I)
        if name_key(label) != name_key(name):
            continue
        url = WIKI + "/wiki/" + quote(title.replace(" ", "_"), safe="()")
        match = resolve((name, url, "", "", "", 0, ()), hour)
        if match:
            return match
    return None


def wikidata_json(params: dict) -> dict:
    response = request(WIKIDATA + "?" + urlencode({**params, "format": "json", "maxlag": 5}), limit=350_000)
    if response.status != 200:
        raise FetchError(f"wikidata_http_{response.status}")
    data = json.loads(response.body)
    if "error" in data:
        raise FetchError("wikidata_" + str(data["error"].get("code", "api_error")))
    return data


def wikidata_named(name: str) -> Candidate | None:
    results = wikidata_json({"action": "wbsearchentities", "search": name, "language": "en", "limit": 4}).get("search", [])
    for row in results:
        label = re.sub(r"\s+(?:Markets|Technologies|Software|Inc\.?)$", "", row.get("label", ""), flags=re.I)
        if name_key(label) != name_key(name) or not re.fullmatch(r"Q\d+", row.get("id", "")):
            continue
        description = row.get("description", "")
        if not re.search(r"company|software|provider|service|platform|brokerage|corporation", description, re.I):
            continue
        entity = wikidata_json({"action": "wbgetentities", "ids": row["id"], "props": "claims"})["entities"][row["id"]]
        for claim in entity.get("claims", {}).get("P856", []):
            website = claim["mainsnak"].get("datavalue", {}).get("value", "")
            site = urlsplit(website)
            if site.scheme not in {"https", "http"} or not site.hostname or claim.get("rank") == "deprecated":
                continue
            market = country(description) or ("США" if re.search(r"\b(?:American|U\.S\.)\b", description) else "")
            return Candidate(site.hostname.removeprefix("www."), name, "https://www.wikidata.org/wiki/" + row["id"],
                             website, description, "", market, industry_for(description) or "B2B SaaS",
                             scenario="mature", discovery_url="https://www.wikidata.org/")
    return None


def named_candidates(names: list[str], query: ResearchQuery) -> tuple[list[Candidate], list[dict]]:
    hour = int(time.time() // 3600)
    errors = []
    try:
        rows = directory(hour)
    except (FetchError, ValueError) as error:
        rows = []
        errors.append({"company": "YC OSS", "code": getattr(error, "code", "directory_invalid")})
    try:
        index = index_rows(hour)
    except (FetchError, ValueError) as error:
        index = []
        errors.append({"company": "Wikipedia", "code": getattr(error, "code", "index_invalid")})
    accepted = []
    seen = set()
    for name in names:
        match = None
        for row in rows:
            if not isinstance(row, dict):
                continue
            if name_key(row.get("name") or "") != name_key(name):
                continue
            website, profile = row.get("website") or "", row.get("url") or ""
            site = urlsplit(website)
            place = row.get("all_locations") or ""
            market = country(place)
            if not market or site.scheme not in {"https", "http"} or not site.hostname or not profile.startswith("https://www.ycombinator.com/companies/"):
                continue
            overview = " ".join((row.get("one_liner") or row.get("long_description") or "").split())[:500]
            industry = industry_for(overview + " " + str(row.get("industry", ""))) or "B2B SaaS"
            match = Candidate(site.hostname.removeprefix("www."), row["name"], profile, website, overview,
                              place[:150], market, industry, discovery_url=DIRECTORY)
            break
        if not match:
            for entry in index:
                if name_key(entry[0]) == name_key(name) and (match := resolve(entry, hour)):
                    break
        if not match:
            try:
                match = wiki_named(name, hour)
            except (FetchError, ValueError, KeyError) as error:
                errors.append({"company": name, "code": getattr(error, "code", "wikipedia_invalid")})
        if not match:
            try:
                match = wikidata_named(name)
            except (FetchError, ValueError, KeyError) as error:
                errors.append({"company": name, "code": getattr(error, "code", "wikidata_invalid")})
        if not match:
            errors.append({"company": name, "code": "name_not_resolved"})
        elif match.key not in seen and (not query.market or query.market.casefold() in {match.market.casefold(), match.location.casefold()}) and (not query.industry or query.industry == match.industry):
            accepted.append(match)
            seen.add(match.key)
    return accepted, errors
