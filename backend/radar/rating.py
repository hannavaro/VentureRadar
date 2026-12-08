import re
from urllib.parse import urlsplit

from .audit import fragment
from .search import canonical

FACTOR_KEYS = ("firstPayment", "demand", "mvp", "buyers", "economics", "competition")
DEMAND = re.compile(r"\b(?:customers?|users?|teams?|companies|organizations?|responses?|subscribers?|businesses|visits?)\b", re.I)
COMMERCIAL = {"company", "pricing", "publication", "reviews"}


def venture_score(factors, weights, checks):
    if (len(checks) != 5 or any(check["result"] != "passed" for check in checks)
            or len(factors) != 6 or len(weights) != 6 or sum(weights) != 100
            or any(type(weight) is not int or not 0 <= weight <= 100 for weight in weights)
            or any(type(score) is not int or not 0 <= score <= 100 for score in factors)):
        return None
    return (sum(score * weight for score, weight in zip(factors, weights)) + 50) // 100


def factor_details(proposal, materials, model_id, site, tariff, estimate, plan, opportunity=None):
    indexed = {canonical(item.url): item for item in materials if item.status == "ok" and item.kind in COMMERCIAL}
    provided = {item.kind: item for item in proposal.factors} if proposal else {}
    first_party = (urlsplit(site).hostname or "").removeprefix("www.")
    reference = opportunity.get("productEvidence") if opportunity else None
    commercial = bool(tariff or (opportunity and opportunity["commercialModel"]["tariffEvidence"]))
    details = []
    for kind in FACTOR_KEYS:
        item = provided.get(kind)
        anchors = []
        if item:
            for citation in item.evidence:
                material = indexed.get(canonical(str(citation.url)))
                if material and (proof := fragment(material, model_id, citation.quote)):
                    anchors.append(proof)
        basis = {
            "firstPayment": bool(plan and proposal and proposal.firstPayment and commercial),
            "demand": any(re.search(r"\d", proof["quote"]) and DEMAND.search(proof["quote"]) for proof in anchors),
            "mvp": bool(estimate and proposal and len(proposal.work) >= 3),
            "buyers": bool(proposal and proposal.buyer),
            "economics": commercial,
            "competition": any((host := (urlsplit(proof["url"]).hostname or "").removeprefix("www.")) != first_party
                               and not host.endswith("." + first_party) for proof in anchors),
        }[kind]
        if not anchors and reference and kind in {"firstPayment", "mvp"}:
            anchors = [reference]
        verified = bool(item and anchors and basis)
        details.append({"kind": kind, "score": item.score if verified else None,
                        "assertionType": "insufficient" if not verified else "estimate" if kind in {"firstPayment", "mvp", "economics"} else "inference",
                        "rationale": item.rationale if item else "Оценка ожидает исследования по этому показателю.",
                        "assumptions": item.assumptions if item else [], "evidence": anchors,
                        "confidence": "medium" if verified and not item.missing else "low",
                        "missing": (item.missing if item else []) + ([] if verified else ["Подтверждённое основание для балла"])})
    return details


def launch_phases(proposal):
    phases = proposal.plan if proposal else []
    if not phases or phases[0].startDay != 1 or any(phase.endDay < phase.startDay for phase in phases):
        return []
    if any(right.startDay <= left.endDay for left, right in zip(phases, phases[1:])):
        return []
    return [{"range": f"Дни {p.startDay}–{p.endDay}", "title": p.title, "tasks": p.tasks,
             "success": p.success, "stop": p.stop} for p in phases]
