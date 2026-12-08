"""Use SEC filings as primary material once a declared SEC contact is configured."""
from functools import lru_cache
import json
import os
import re
import time
from threading import Lock

from .public_web import FetchError, request


_lock = Lock()
_next = 0.0
_blocked_until = 0.0


def issuer_name(name: str) -> str:
    return re.sub(r"\b(?:incorporated|corporation|corp|inc|ltd|plc)\b|[^a-z0-9]", "", name.casefold())


def sec_json(url: str, contact: str):
    global _next, _blocked_until
    with _lock:
        now = time.monotonic()
        if now < _blocked_until:
            raise FetchError("sec_provider_paused")
        time.sleep(max(0, _next - now))
        try:
            response = request(url, limit=2_400_000, redirects=0, user_agent="VentureRadarResearch/2.2 " + contact)
        finally:
            _next = time.monotonic() + 1
        if response.status in {403, 429}:
            _blocked_until = time.monotonic() + 900
        if response.status != 200:
            raise FetchError(f"sec_http_{response.status}")
        return json.loads(response.body)


@lru_cache(maxsize=3)
def tickers(contact: str, _day: int):
    return sec_json("https://www.sec.gov/files/company_tickers.json", contact)


@lru_cache(maxsize=48)
def submissions(cik: int, contact: str, _day: int):
    return sec_json(f"https://data.sec.gov/submissions/CIK{cik:010d}.json", contact)


def filing_links(company: str) -> tuple[tuple[str, ...], str]:
    contact = os.getenv("RADAR_SEC_CONTACT", "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", contact):
        return (), "SEC fair access: контакт приложения не настроен"
    try:
        day = int(time.time() // 86400)
        issuer = issuer_name(company)
        identifiers = {int(row["cik_str"]) for row in tickers(contact, day).values()
                       if issuer_name(row["title"]) == issuer}
        if len(identifiers) != 1:
            return (), "Однозначный CIK эмитента не найден"
        cik, = identifiers
        data = submissions(cik, contact, day)
        if issuer_name(data["name"]) != issuer:
            return (), "Имя эмитента не совпало"
        recent = data["filings"]["recent"]
        links = []
        for form, accession, document in zip(recent["form"], recent["accessionNumber"], recent["primaryDocument"]):
            if form not in {"10-K", "10-Q", "20-F", "F-1", "S-1"} or not re.fullmatch(r"[\d-]{20}", accession) or not re.fullmatch(r"[A-Za-z0-9._-]+\.html?", document):
                continue
            links.append(f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession.replace('-', '')}/{document}")
            if len(links) == 2:
                break
        return tuple(links), "Отчётность и раскрытия эмитента"
    except (FetchError, ValueError, TypeError, KeyError) as error:
        return (), getattr(error, "code", "Некорректный ответ EDGAR")
