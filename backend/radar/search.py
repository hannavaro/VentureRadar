"""Independent, bounded search providers. Search results are leads, never evidence."""
from dataclasses import dataclass, replace
from functools import lru_cache
import json
import os
from threading import Lock
import time
from typing import Protocol
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import uuid4

import httpx

from .public_web import FetchError, request


FAILURES = {"blocked", "limited", "unavailable", "configuration", "error", "budget"}
HN_SEARCH = "https://hn.algolia.com/api/v1/search"


def canonical(url: str) -> str:
    parts = urlsplit(url)
    if parts.scheme not in {"https", "http"} or not parts.hostname or parts.username or parts.password:
        return ""
    tracking = {"fbclid", "gclid", "gclsrc", "trk", "gspk", "gsxid", "ps_partner_key", "ps_xid"}
    params = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
              if not key.startswith("utm_") and key not in tracking]
    return urlunsplit((parts.scheme, parts.netloc.lower(), parts.path or "/", urlencode(params), ""))


@dataclass(frozen=True)
class SearchResult:
    status: str
    urls: tuple[str, ...] = ()
    reason: str = ""
    http: int | None = None
    request_id: str | None = None


class SearchProvider(Protocol):
    name: str

    def search(self, query: str, language: str) -> SearchResult: ...


def hits(values, *, reason="", http=200) -> SearchResult:
    urls = []
    for value in values:
        try:
            if isinstance(value, str) and (link := canonical(value)):
                urls.append(link)
        except ValueError:
            continue
    return SearchResult("ok" if urls else "empty", tuple(dict.fromkeys(urls)), reason, http)


def http_failure(code: int) -> SearchResult:
    status = {401: "blocked", 403: "blocked", 429: "limited", 400: "configuration", 404: "configuration"}.get(code, "unavailable")
    return SearchResult(status, reason=f"HTTP {code}", http=code)


class Searxng:
    name = "searxng"

    def search(self, query: str, language: str) -> SearchResult:
        endpoint = os.environ.get("SEARXNG_URL")
        if not endpoint:
            return SearchResult("configuration", reason="SEARXNG_URL не настроен")
        with httpx.Client(timeout=10, trust_env=False) as client:
            response = client.get(endpoint.rstrip("/") + "/search",
                                  params={"q": query, "format": "json", "language": language})
        if response.status_code != 200:
            return (SearchResult("configuration", reason="HTTP 403 · проверьте JSON и limiter", http=403)
                    if response.status_code == 403 else http_failure(response.status_code))
        data = response.json()
        if not isinstance(data.get("results"), list):
            return SearchResult("configuration", reason="Нет массива results", http=200)
        errors = [(str(name), str(reason)) for name, reason in data.get("unresponsive_engines", [])]
        reason = "; ".join(f"{name}: {detail}" for name, detail in errors)[:350]
        result = hits((item.get("url") for item in data["results"][:8]), reason=reason)
        if result.urls or not errors:
            return result
        text = reason.casefold()
        status = ("limited" if "too many requests" in text or "429" in text else
                  "blocked" if any(word in text for word in ("captcha", "denied", "forbidden", "403")) else "unavailable")
        return SearchResult(status, reason=reason, http=200)


class HackerNews:
    name = "hn-algolia"

    def search(self, query: str, language: str) -> SearchResult:
        response = request(HN_SEARCH + "?" + urlencode({"query": query, "tags": "story", "hitsPerPage": 8}), limit=350_000)
        if response.status != 200:
            return http_failure(response.status)
        return hits(item.get("url") for item in json.loads(response.body)["hits"])


SEARXNG, HN = Searxng(), HackerNews()
_LOCKS = {p.name: Lock() for p in (SEARXNG, HN)}
_NEXT: dict[str, float] = {}
_HOLD: dict[str, tuple[float, SearchResult]] = {}
_USAGE: dict[str, tuple[int, int]] = {}
_BUDGET = {"searxng": 12, "hn-algolia": 45}


@lru_cache(maxsize=512)
def lookup(provider: SearchProvider, query: str, language: str, window: int) -> SearchResult:
    with _LOCKS[provider.name]:
        stamp = time.monotonic()
        hold = _HOLD.get(provider.name)
        if hold and stamp < hold[0]:
            return SearchResult(hold[1].status, reason=f"Пауза провайдера · {hold[1].reason}", http=hold[1].http)
        used_window, used = _USAGE.get(provider.name, (window, 0))
        used = used if used_window == window else 0
        if used >= _BUDGET[provider.name]:
            return SearchResult("budget", reason="Бюджет реальных запросов на пять минут исчерпан")
        time.sleep(max(0, _NEXT.get(provider.name, stamp) - stamp))
        try:
            result = provider.search(query, language)
        except (httpx.TimeoutException, FetchError) as error:
            result = SearchResult("unavailable", reason=getattr(error, "code", "timeout"))
        except httpx.HTTPError as error:
            result = SearchResult("unavailable", reason=type(error).__name__)
        except (ValueError, KeyError, TypeError, AttributeError):
            result = SearchResult("configuration", reason="Неожиданный формат ответа")
        stamp = time.monotonic()
        if result.reason == "SEARXNG_URL не настроен":
            return result
        _USAGE[provider.name] = (window, used + 1)
        _NEXT[provider.name] = stamp + 0.35
        if result.status in {"blocked", "limited", "unavailable"}:
            _HOLD[provider.name] = (stamp + (180 if result.status in {"blocked", "limited"} else 30), result)
        return replace(result, request_id=uuid4().hex)


def trace(provider: str, query: str, result: SearchResult) -> dict:
    return {"provider": provider, "query": query, "count": len(result.urls), "status": result.status,
            "reason": result.reason, "http": result.http, "requestId": result.request_id}


def search_query(terms: str, hour: int, fallback: str | None = None, *, fallback_only: bool = False) -> tuple[tuple[str, ...], tuple[dict, ...]]:
    del hour  # Short cache window allows recovery without discarding the document cache.
    language = "ru" if any("а" <= letter.lower() <= "я" for letter in terms) else "en-US"
    window = int(time.time() // 300)
    attempts = []
    providers = ((HN, fallback or terms),) if fallback_only else ((SEARXNG, terms), (HN, fallback or terms))
    for provider, query in providers:
        result = lookup(provider, query, language, window)
        attempts.append(trace(provider.name, query, result))
        if result.urls:
            return result.urls, tuple(attempts)
    return (), tuple(attempts)
