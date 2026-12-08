"""Deterministic evidence validation, independent of model generation."""
from datetime import date
from hashlib import sha256
import re


NUMBER = r"(?<![A-Z])(?P<currency>US\$|USD|\$|EUR|€|GBP|£|CAD|C\$|AUD|A\$)\s*(?P<value>\d+(?:,\d{3})*(?:\.\d+)?)\s*(?P<unit>billion|million|bn|mn|[BM])\b"
VALUE_TERMS = r"(?:post[- ]money\s+(?:company\s+)?valuation|valuation)"
VALUATION = re.compile(
    r"(?:valued\s+at|valu(?:es|ed)\s+.{1,55}?\s+at|(?:company['’]s\s+)?" + VALUE_TERMS
    + r"\s+(?:after (?:this|the|its) (?:(?:financing|funding|investment) )?round\s+)?(?:of|at|to|is|was))"
    + r"\s+(?:around\s+|approximately\s+|about\s+|close to\s+|over\s+|more than\s+)?" + NUMBER,
    re.I,
)
MONEY_TYPES = (
    ("valuation", VALUATION),
    ("valuation", re.compile(NUMBER + r"\s+(?:\([^)]{1,40}\)\s+)?(?:post[- ]money\s+|company\s+)?valuation\b", re.I)),
    ("acquisition", re.compile(r"(?:acquire[ds]?|acquisition price).{0,95}?\sfor\s+" + NUMBER, re.I)),
    ("market_cap", re.compile(r"market cap(?:itali[sz]ation)?\s+(?:was|of|at|reached|stood at)\s+(?:approximately\s+)?" + NUMBER, re.I)),
    ("funding", re.compile(r"(?:raised|raises|raising|closed|announced)\s+(?:a\s+)?" + NUMBER, re.I)),
    ("revenue", re.compile(r"(?:revenue|annual recurring revenue)\s+(?:at|of|exceeded)\s+" + NUMBER, re.I)),
)


def exact_quote(text: str, proposed: str) -> str | None:
    if not proposed.strip() or len(proposed) > 550:
        return None
    found = re.search(r"\s+".join(re.escape(token) for token in proposed.split()), text)
    return found.group() if found else None


def fragment(source, model_id: str, proposed: str) -> dict | None:
    quote = exact_quote(source.text, proposed)
    if source.status != "ok" or not quote:
        return None
    source_id = source.id(model_id)
    return {"sourceId": source_id, "fragmentId": sha256(f"{source_id}:{quote}".encode()).hexdigest()[:20],
            "quote": quote, "url": source.url, "published": source.published, "type": source.kind,
            "collected": date.today().isoformat(), "confidence": "high" if source.kind in {"company", "pricing", "registry"} else "medium"}


def money_mentions(line: str):
    for kind, value, currency in financial_mentions(line):
        if currency == "USD":
            yield kind, value


def financial_mentions(line: str):
    used = set()
    for kind, pattern in MONEY_TYPES:
        for match in pattern.finditer(line):
            if match.span("value") in used:
                continue
            used.add(match.span("value"))
            currency = match["currency"].upper()
            currency = {"US$": "USD", "$": "USD", "€": "EUR", "£": "GBP", "C$": "CAD", "A$": "AUD"}.get(currency, currency)
            multiplier = 1000 if match["unit"].lower() in {"billion", "bn", "b"} else 1
            yield kind, float(match["value"].replace(",", "")) * multiplier, currency
