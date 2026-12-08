from datetime import date, datetime, timezone
from hashlib import sha256
import re
from urllib.parse import urlsplit

from .audit import fragment, financial_mentions
from .contracts import Finding, ResearchQuery
from .discovery import Candidate
from .extraction import Material, same_site
from .legal import RU_BUSINESS, RU_FINANCE, RU_LICENSE, governing_activity, license_summary, rule_sources
from .opportunities import gate_new_scope, scope_for
from .provider_evidence import company_key
from .rating import factor_details, launch_phases
from .workflow import describe

RECURRING = re.compile(r"\b(?:billed (?:annually|monthly)|(?:monthly|annual|yearly) (?:subscription|billing)|subscription (?:will )?(?:automatically )?renew(?:s)?)\b"
                       r"|(?:US\$|\$|USD|€|£|EUR|GBP)\s*[1-9]\d*(?:[.,]\d+)?\s*"
                       r"(?:(?:/\s*|per\s+)(?:seat|user|member)\s*)?(?:/\s*|per\s+)(?:mo|month|year|yr)\b", re.I)
COMMISSION = re.compile(r"\b(?:commission|transaction fee) (?:fee )?(?:on|for|per) (?:each |every )?(?:completed )?(?:sale|order|transaction)\b", re.I)
USD_MONTH = re.compile(r"(?:US\$|\$|USD\s*)\s*(\d{1,4}(?:\.\d{1,2})?)\s*(?:USD\s*)?"
                       r"(?:(?:/\s*|per\s+)(?:seat|user|member)\s*)?(?:/\s*|per\s+)(?:mo|month)\b", re.I)
RISK = {
    "lending": re.compile(r"\b(?:we|the platform) (?:lend(?:s)? money|issue(?:s)? loans)\b", re.I),
    "insurance": re.compile(r"\b(?:we|the platform) underwrite(?:s)? insurance\b", re.I),
    "custody": re.compile(r"\b(?:(?:we|the platform) (?:hold(?:s)?|safeguard(?:s)?) (?:client|customer|your) (?:funds|money)"
                          r"|our (?:regulatory )?obligation is to hold all of (?:it|your money))\b", re.I),
}
NO_CUSTODY = re.compile(r"\b(?:we|the platform) (?:do|does) not (?:hold|custody|store) (?:any )?(?:client|customer|user) (?:funds|money)\b", re.I)
NO_CREDIT = re.compile(r"\b(?:we|the platform) (?:do|does) not (?:lend|provide (?:loans|credit)|issue loans)\b", re.I)
NO_INSURANCE = re.compile(r"\b(?:we|the platform) (?:do|does) not (?:underwrite|offer|provide) insurance\b", re.I)
SOFTWARE = re.compile(r"\b(?:software|saas|workflow automation|analytics platform|recruitment platform|applicant tracking|ATS (?:and|&) CRM|"
                      r"text[- ]to[- ]speech|data platform|developer platform|web application|web-based tool)\b", re.I)
COMMERCIAL = re.compile(r"\b(?:for|helps?|serves?|(?:used|built|trusted) by) (?:[a-z&-]+ ){0,4}(?:businesses|merchants|companies|teams|retailers|employers|agencies|organizations|developers|enterprises|firms)\b", re.I)
PERSONAL = re.compile(r"\b(?:for|helps?|serves?) (?:[a-z-]+ ){0,3}(?:shoppers|individuals|households|consumers)\b", re.I)
TRADING = re.compile(r"\b(?:our trading platform|(?:we are|is) (?:an? |the )?(?:global |online )?(?:charting and )?trading platform|"
                     r"execute (?:your )?(?:stock|cryptocurrency|securities) trades|"
                     r"connect your (?:brokerage )?account,? and execute trades directly (?:on|in)\b|"
                     r"trade directly (?:from|on) .{0,95}\bbrokers?\b|"
                     r"trade (?:directly )?(?:through|via|with) (?:your |a |our |supported )?broker|"
                     r"buy and sell (?:stocks|securities|options with)|trade (?:stocks(?:,| and)\s+(?:options|etfs)|options and futures)|"
                     r"commission[- ]free (?:investing and )?(?:stock |options |securities )?trading (?:app|platform)\b|"
                     r"our automated trading|government agencies only|exclusively for the government)\b", re.I)
LEGAL = re.compile(r"\b(?:does not require (?:a |an )?licen[cs]e|exempt from (?:the )?licen[cs]ing requirement)\b", re.I)
PAYMENT = re.compile(r"\b(?:pay (?:us|(?:all |the )?(?:applicable )?fees)|fees (?:for|are charged)|billed to|"
                     r"charge (?:you|your)|(?:your|a) (?:credit|debit) card|buy a subscription|paid subscription)\b", re.I)
RESTRICTED_MONEY = re.compile(r"\b(?:loans?|lending|underwrit\w*|insurance|custod\w*|"
                              r"hold(?:s|ing)? (?:client|customer) funds|money transfers?|card issu\w*|"
                              r"send (?:money|payments)|(?:make|process|initiate|execute) payments|"
                              r"bank accounts?|wallets?|payment infrastructure)\b", re.I)
AMBIGUOUS_VALUATION = re.compile(r"\b(?:seek(?:s|ing)?|target(?:s|ing)?|could|would|rumou?red?|"
                                 r"potential|undisclosed|reportedly|was not|not yet|expected|in talks)\b", re.I)
VALUATION_SUBJECT = re.compile(r"^(?:the valuation\b|the price .{0,30}the company\b|"
                               r"the company\b|the handbook gives (?:the )?total raised\b)", re.I)
VALUATION_CONTINUATION = re.compile(r"\b(?:the company|it|its)\b", re.I)
PRESS = {"reuters.com", "bloomberg.com", "ft.com", "wsj.com", "techcrunch.com", "cnbc.com", "apnews.com",
         "nytimes.com", "theinformation.com", "sifted.eu", "fortune.com", "forbes.com", "venturebeat.com",
         "bloomberglaw.com", "news.crunchbase.com", "axios.com", "afr.com", "washingtonpost.com"}
INVESTORS = {"a16z.com", "sequoiacap.com", "indexventures.com", "accel.com", "bvp.com", "lightspeedvp.com"}


def final_outcome(checks: list[dict]) -> str:
    if any(check["result"] == "rejected" for check in checks):
        return "rejected"
    return "passed" if len(checks) == 5 and all(check["result"] == "passed" for check in checks) else "review"


def identity_matches(company: str, text: str) -> bool:
    primary = company.split("(", 1)[0].strip()
    alias = re.search(r"\(([^()]+)\)$", company)
    names = {primary, company_key(primary)}
    if alias and len(alias[1]) >= 4 and alias[1].casefold() not in {"company", "business"}:
        names.add(alias[1])
    return any(name and re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text, re.I) for name in names)


def sentences(material: Material) -> list[str]:
    return [item for chunk in re.split(r"\n+|(?<=[.!?])\s+(?=[A-ZА-Я])", material.text)
            if 12 <= len(item := " ".join(chunk.split())) <= 470]


def normalize_niche(value: str) -> str:
    aliases = {"management": "", "software": "", "platform": "", "automation": "", "and": "", "for": "",
               "recruitment": "hiring", "recruiting": "hiring", "ecommerce": "commerce", "e-commerce": "commerce",
               "invoicing": "invoice", "invoices": "invoice", "warehousing": "warehouse", "logistic": "logistics",
               "workflows": "workflow", "subscriptions": "subscription"}
    words = re.findall(r"[^\W_][\w-]*", value.lower())
    return " ".join(sorted(set(aliases.get(word, word) for word in words) - {""}))


def niche_duplicate(left: str, right: str) -> bool:
    a, b = set(left.split()), set(right.split())
    return bool(a and b and (a == b or (len(a & b) >= 2 and len(a & b) / len(a | b) >= .7)))


def analyze_evidence(candidate: Candidate, sources: list[Material], query: ResearchQuery, model_id: str) -> tuple[list[dict], dict, dict]:
    available = [source for source in sources if source.status == "ok"]
    first_party = [source for source in available if source.kind in {"company", "pricing"}]
    gathered: dict[str, str] = {}

    def matching(materials: list[Material], pattern: re.Pattern) -> list[tuple[Material, str]]:
        return [(source, line) for source in materials for line in sentences(source) if pattern.search(line)]

    def cite(items: list[tuple[Material, str]]) -> list[str]:
        for source, line in items:
            gathered.setdefault(source.url, line)
        return list(dict.fromkeys(source.id(model_id) for source, _ in items))[:6]

    checks = []

    def check(result: str, explanation: str, items=None, missing=None, contradictions=None):
        proof = [item for source, quote in (items or [])[:6] if (item := fragment(source, model_id, quote))]
        if result != "review" and not proof:
            result = "review"
            explanation = "Точная цитата не подтверждена в сохранённом материале."
            missing = [*(missing or []), "Проверяемый фрагмент первоисточника"]
        checks.append({"index": len(checks), "result": result, "explanation": explanation,
                       "sourceIds": cite(items or []), "confidence": "medium" if result != "review" else "low",
                       "missing": missing or [], "contradictions": contradictions or [],
                       "evidence": proof})

    jurisdiction = query.jurisdiction
    legal_evidence = [(source, line) for source, line in matching([s for s in available if s.kind == "registry"], LEGAL)
                      if jurisdiction and identity_matches(candidate.company, source.text)
                      and jurisdiction.casefold() in source.text.casefold()]
    online = matching(first_party, SOFTWARE)
    scope_text = " ".join(line for source in first_party if source.kind == "company"
                          for line in sentences(source) if SOFTWARE.search(line) or COMMERCIAL.search(line))
    regulatory = governing_activity(scope_text, jurisdiction)
    rule_docs = [source for source in available if source.kind == "registry" and source.url == RU_LICENSE and
                 source.url in rule_sources(jurisdiction) and license_summary(source.text)]
    rule_quotes = [(source, line) for source in rule_docs for line in sentences(source) if license_summary(line)]
    guidance = [(source, line) for source in available if source.kind == "registry" and source.url in {RU_BUSINESS, RU_FINANCE}
                for line in sentences(source) if re.search(r"внесение .{0,30}в государственный реестр|только при наличии лицензии", line, re.I)]
    if legal_evidence and online:
        check("passed", f"Онлайн-продукт и исключение из лицензирования подтверждены для {jurisdiction}.", legal_evidence[:2] + online[:1])
    elif regulatory:
        check("review", f"Предварительно требуется проверка деятельности «{regulatory.activity}». {regulatory.requirements}",
              online[:1] + rule_quotes[:1] + guidance[:1], ["Конкретная роль оператора и применимый специальный режим"])
    elif rule_quotes and online and not RESTRICTED_MONEY.search(scope_text):
        check("review", "Зафиксирован перечень лицензируемых видов деятельности. Для предварительного вывода нужны границы предлагаемого ПО и роль оператора.",
              online[:1] + rule_quotes[:1], ["Роль оператора и условия предоставления продукта"])
    else:
        check("review", "Правовой статус запуска требует проверки в выбранной юрисдикции.", online[:1] + guidance[:1],
              [f"Актуальное разъяснение регулятора для {jurisdiction}" if jurisdiction else "Юрисдикция запуска и требования регулятора"])

    tariff_and_terms = [source for source in first_party if source.kind == "pricing" or "terms" in urlsplit(source.url).path.lower()]
    subscriptions = [(source, line) for source, line in matching(tariff_and_terms, RECURRING)
                     if not re.search(r"\b(?:free trial|free tier|free plan)\b", line, re.I) and not re.search(
                         r"(?:US\$|\$|USD|€|£|EUR|GBP)\s*0(?:[.,]0+)?\s*(?:/|per\b)", line, re.I)]
    commissions = matching(tariff_and_terms, COMMISSION)
    recurring = subscriptions + commissions
    tariff_conflicts = matching([source for source in first_party if source.kind == "pricing"],
                                re.compile(r"\bone.time payment only\b", re.I))
    if recurring and tariff_conflicts:
        check("review", "В опубликованных тарифах есть противоречие о регулярности оплаты.", recurring[:2] + tariff_conflicts[:2],
              ["Характер оплаты по действующему тарифу"], ["Регулярная оплата и только разовый платёж"])
    elif tariff_conflicts:
        check("rejected", "Действующее предложение описывает только разовую оплату.", tariff_conflicts[:1])
    elif recurring:
        check("passed", "Официальное описание содержит подписочный период или комиссию за повторяющиеся операции.", recurring[:2])
    else:
        check("review", "Периодичность выручки по открытым материалам не подтверждена.",
              missing=["Официальный подписочный тариф или комиссия за повторяющиеся операции"])

    risks_by_type = {kind: matching(first_party, pattern) for kind, pattern in RISK.items()}
    risks = [item for evidence in risks_by_type.values() for item in evidence]
    payment = matching(tariff_and_terms, PAYMENT)
    sensitive = matching(first_party, RESTRICTED_MONEY)
    own_product = [item for item in online if item[0].kind == "company" and "geo-restriction." not in urlsplit(item[0].url).netloc]
    noncustody = matching(first_party, NO_CUSTODY)
    no_credit, no_insurance = matching(first_party, NO_CREDIT), matching(first_party, NO_INSURANCE)
    exclusions = {"lending": no_credit, "insurance": no_insurance, "custody": noncustody}
    unopposed = [item for kind, items in risks_by_type.items() if not exclusions[kind] for item in items]
    if unopposed:
        check("rejected", "Материал компании прямо описывает операции из списка ограничений.", unopposed[:2])
    elif risks:
        conflicting = [item for kind, items in risks_by_type.items() if items for item in exclusions[kind]]
        check("review", "В источниках противоречиво описана роль продукта в одной и той же финансовой операции.",
              risks[:2] + conflicting[:2], ["Роль компании по действующим условиям"], ["Участие в операции и отказ от неё"])
    elif noncustody and no_credit and no_insurance:
        check("passed", "Условия продукта прямо исключают кредитование, страхование и хранение средств.",
              noncustody[:1] + no_credit[:1] + no_insurance[:1])
    elif own_product and recurring and payment and not sensitive:
        check("passed", "Предварительная оценка описанного предложения: оператор предоставляет ПО и взимает плату за доступ. Условия и функции не указывают на распоряжение клиентскими средствами, кредитование или принятие страхового риска.",
              own_product[:1] + recurring[:1] + payment[:1])
    else:
        check("review", "Доступные материалы не проясняют финансовую роль оператора.", noncustody[:1] + sensitive[:2],
              ["Кто получает плату за продукт, кто распоряжается клиентскими средствами и принимает финансовый риск"])

    if checks[0]["result"] == "review" and rule_quotes and checks[2]["result"] == "passed" and own_product and payment and not regulatory and not sensitive:
        items = rule_quotes[:1] + own_product[:1] + payment[:1]
        checks[0].update(result="passed", explanation="Предварительная оценка ограничена продажей доступа к описанному ПО в России. По перечню 99-ФЗ для этой деятельности специальная лицензия не выявлена. Регистрация, клиентские условия и применимость 152-ФЗ проверяются отдельно.",
                         evidence=[fragment(source, model_id, line) for source, line in items], sourceIds=cite(items),
                         confidence="medium", missing=[])

    excluded = matching(first_party, TRADING)
    commercial = [(source, line) for source, line in matching(first_party, COMMERCIAL) if SOFTWARE.search(line)]
    if excluded:
        check("rejected", "Официальное описание указывает на трейдинг или продукт исключительно для госзаказчиков.", excluded[:2])
    elif commercial:
        check("passed", "Открытое предложение описывает программный рабочий процесс для коммерческих клиентов.", commercial[:2])
    else:
        check("review", "Не подтверждён полный профиль покупателей и операций.", online[:1],
              ["Описание коммерческого применения и ограничения по типу клиентов"])

    confirmed = []
    observations = []
    financial_facts = []
    today = datetime.now(timezone.utc).date()
    for source in available:
        if source.kind not in {"publication", "company", "registry"} or not source.published:
            continue
        try:
            age = (today - date.fromisoformat(source.published)).days
        except ValueError:
            continue
        if age < 0:
            continue
        headline = identity_matches(candidate.company, source.title)
        lines = sentences(source)
        host = (urlsplit(source.url).hostname or "").removeprefix("www.")
        wire = host == "finance.yahoo.com" and bool(re.search(r"\(Reuters\)|©\s*Reuters", source.text[:1400], re.I))
        reliable = source.kind in {"company", "registry"} or wire or any(
            host == domain or host.endswith("." + domain) for domain in PRESS | INVESTORS
        )
        for index, line in enumerate(lines):
            issuer_voice = source.kind == "company" and headline and re.search(r"\b(?:we|our|us)\b", line, re.I)
            continuation = headline and (VALUATION_SUBJECT.search(line) or (
                index and identity_matches(candidate.company, lines[index - 1]) and VALUATION_CONTINUATION.search(line)
                and re.search(r"valuat|market capitali[sz]ation", line, re.I)))
            if not (identity_matches(candidate.company, line) or issuer_voice or continuation):
                continue
            current_claim = re.split(r"\b(?:doubling|up from|compared (?:to|with))\b", line, maxsplit=1, flags=re.I)[0].rstrip(" ,;")
            for kind, number, currency in financial_mentions(current_claim):
                proof = fragment(source, model_id, current_claim)
                if not proof:
                    continue
                financial_facts.append({"kind": kind, "amountMillions": number, "currency": currency, **proof})
                inside_transaction = bool(re.search(r"\b(?:investment|stake|round) valued at\b", current_claim, re.I))
                if (kind in {"valuation", "market_cap"} and currency == "USD"
                        and not inside_transaction and not AMBIGUOUS_VALUATION.search(current_claim)):
                    observation = (number, source, current_claim)
                    observations.append(observation)
                    if reliable:
                        confirmed.append(observation)
    # Keep historical rounds as facts, but compare recent reports of the latest event.
    relevant = confirmed or observations
    if relevant:
        newest = max(date.fromisoformat(source.published) for _, source, _ in relevant)
        relevant = [(value, source, line) for value, source, line in relevant if (newest - date.fromisoformat(source.published)).days <= 35]
    confirmed = relevant if confirmed else []
    primary_hosts = {(urlsplit(source.url).hostname or "").removeprefix("www.") for _, source, _ in confirmed}
    publication_hosts = {(urlsplit(source.url).hostname or "").removeprefix("www.") for _, source, _ in confirmed
                         if source.kind in {"publication", "registry"}}
    independent = len(primary_hosts) >= 2 and bool(publication_hosts) and len({line.casefold() for _, _, line in confirmed}) >= 2
    amount = max((value for value, _, _ in confirmed), default=None)
    evidence = [(source, line) for _, source, line in relevant]
    competing = len({value for value, _, _ in relevant}) > 1
    if competing:
        check("review", "Источники содержат разные оценки компании.", evidence[:4], ["Дата и контекст каждой оценки"],
              ["Расхождение подтверждённых сумм оценки"])
    elif amount is not None and amount >= 270:
        explanation = ("Датированная оценка аналога соответствует порядку 300 млн USD или выше. "
                       "Стоимость могла измениться после публикации.")
        if independent:
            explanation += " Найден второй источник."
        check("passed", explanation, evidence[:4])
        if any(source.kind == "company" for _, source, _ in confirmed):
            checks[-1]["confidence"] = "high"
    else:
        check("review", "Достаточного подтверждения требуемой оценки аналога нет.", evidence[:3],
              ["Датированная оценка компании от 300 млн USD из надёжного источника. Привлечённый капитал учитывается отдельно."])

    prices = matching([source for source in first_party if source.kind == "pricing"], USD_MONTH)
    tariff = min(((value, source, line) for source, line in prices if (value := float(USD_MONTH.search(line)[1])) > 0),
                 default=None, key=lambda x: x[0])
    price = {"value": tariff[0], "currency": "USD", "sourceIds": cite([(tariff[1], tariff[2])])} if tariff else {}
    payment = "Подписка" if subscriptions else "Комиссия" if commissions else "Не установлена"
    return checks, {"valuation": amount if not competing else None,
                    "quoteByURL": gathered, "payment": payment, "financialFacts": financial_facts[:16]}, price


def launch_plan(buyer: str, name: str) -> list[dict]:
    return [
        {"range": "Дни 1–14", "title": "Проверить рабочий процесс",
         "tasks": [f"Провести 10 интервью. Аудитория: {buyer}.", f"Посчитать ручные операции в процессе «{name}»."],
         "success": "Трое покупателей показывают одинаковую регулярную проблему.", "stop": "Проблема редкая или не стоит денег."},
        {"range": "Дни 15–35", "title": "Предложить платный пилот",
         "tasks": ["Согласовать измеримый результат и цену.", "Провести предпродажу или выставить счёт за пилот до разработки."],
         "success": "Два клиента согласовали пилот, один оплатил счёт.", "stop": "После двух вариантов предложения нет готовности платить."},
        {"range": "Дни 36–60", "title": "Собрать ограниченный MVP",
         "tasks": [f"Поддержать только один процесс «{name}».", "Сделать ввод данных, получение результата и журнал проверки."],
         "success": "Пилотный покупатель завершил процесс на согласованных данных.", "stop": "Интеграции выходят за пределы бюджета."},
        {"range": "Дни 61–90", "title": "Проверить продление",
         "tasks": ["Подключить первых клиентов и собрать результаты.", "Сверить расходы и проверить готовность продлить оплату."],
         "success": "Есть измеримый эффект и повторная оплата.", "stop": "Покупатели не продлевают подписку или расходы превышают выручку."},
    ]


def mvp_estimate(description: str, owner_budget: int | None, team: int, proposal=None) -> dict | None:
    if proposal and len(proposal.work) >= 3 and all(item.hoursLow <= item.hoursHigh for item in proposal.work):
        scope = [(item.title, item.hoursLow, item.hoursHigh) for item in proposal.work]
        if {"interface", "backend"} <= {item.category for item in proposal.work}:
            return estimate_from_scope(scope, owner_budget, team)
    scope = [("Интерфейс и сценарий пользователя", 20, 42), ("Серверная логика, данные и проверки", 24, 58)]
    if re.search(r"\b(api|sdk|integrat\w*|webhook|data pipeline)\b", description, re.I):
        scope.append(("Подключение одной внешней системы", 18, 60))
    if re.search(r"\b(ai|machine learning|agentic)\b", description, re.I):
        scope.append(("Компонент AI и проверка качества", 20, 60))
    if re.search(r"\b(financial|identity|payment|security)\b", description, re.I):
        scope.append(("Безопасность данных и проверка ограничений", 16, 44))
    if len(scope) == 2 and not SOFTWARE.search(description):
        return None
    scope.extend([("Интервью и привлечение пилотных клиентов", 12, 28), ("Запуск, инфраструктура и поддержка", 8, 24)])
    return estimate_from_scope(scope, owner_budget, team)


def estimate_from_scope(scope, owner_budget, team):
    hours_low, hours_high = sum(piece[1] for piece in scope), sum(piece[2] for piece in scope)
    budget_low, budget_high = 25 * hours_low + 50, 65 * hours_high + 400
    effective_team = min(team, 3)
    days = [max(7, round(hours_low / (4 * effective_team) + 10)), round(hours_high / (3 * effective_team) + 16)]
    return {"budget": [budget_low, budget_high], "days": days, "team": effective_team, "ownerBudget": owner_budget,
            "scope": [{"task": task, "hours": [low, high]} for task, low, high in scope],
            "assumption": "Расчётная ставка $25–65 в час и $50–400 на инфраструктуру. Один узкий сценарий пилота."}


def product_quote(candidate, lines):
    def relevance(item):
        source, text = item
        return (int(source.kind == "company"), int(bool(SOFTWARE.search(text))),
                int(bool(COMMERCIAL.search(text))), int(identity_matches(candidate.company, text)), min(len(text), 200))
    return max(lines, key=relevance)


def assemble(candidate: Candidate, finding: Finding | None, materials: list[Material], quoted: tuple[Material, str],
             query: ResearchQuery, competitors: list[dict], model_name: str, owner_budget: int | None = None, team: int = 1,
             proposal=None) -> tuple[dict, list[dict]]:
    model_id = candidate.target_id or "live-" + sha256(candidate.key.encode()).hexdigest()[:24]
    checks, details, price = analyze_evidence(candidate, materials, query, model_id)
    official = next((item for item in materials if item.kind == "company" and item.status == "ok"), None)
    workflow = describe(candidate.description, official.title if official else "", sector=candidate.industry, company=candidate.company)
    opportunity = scope_for(candidate, materials, checks, model_id, details["payment"], query.jurisdiction, proposal)
    gate_new_scope(checks, opportunity, materials, model_id)
    offered = checks[1]["result"] == "passed"
    offer_text = " ".join([candidate.description, quoted[1]])
    commercial, personal = bool(COMMERCIAL.search(offer_text)), bool(PERSONAL.search(offer_text))
    proposed_buyer = opportunity.get("assessment", {}).get("commercialProduct") if opportunity else False
    audience = "B2B" if proposed_buyer or (commercial and not personal) else "B2C" if personal and not commercial else "Не установлена"
    estimate = mvp_estimate(candidate.description, owner_budget, team, proposal)
    if estimate:
        hours_high = sum(item["hours"][1] for item in estimate["scope"])
        estimate["complexity"] = "low" if hours_high <= 120 else "high" if hours_high > 240 else "medium"
    plan = launch_phases(proposal)
    factors = factor_details(proposal, materials, model_id, candidate.website, price, estimate, plan, opportunity)
    alternatives = list(competitors)
    competition = next(item for item in factors if item["kind"] == "competition")
    materials_by_url = {item.url: item for item in materials}
    for citation in competition["evidence"]:
        url = citation["url"]
        if same_site(url, candidate.website) or any(item["url"] == url for item in alternatives):
            continue
        original = materials_by_url[url]
        alternatives.append({"name": original.title[:140], "market": "Уточняется",
                             "url": url, "reason": citation["quote"]})
    evidence = []
    for material in {source.url: source for source in materials}.values():
        excerpt = details["quoteByURL"].get(material.url)
        if material.url == quoted[0].url and not excerpt:
            excerpt = quoted[1]
        evidence.append(material.as_record(model_id, excerpt))
    workflow_source = official.id(model_id) if workflow.official and official else next(
        (item["id"] for item in evidence if item["sourceType"] == "directory"), quoted[0].id(model_id))
    return {
        "origin": "live", "id": model_id, "name": proposal.title if proposal else workflow.title, "analog": candidate.company,
        "industry": candidate.industry, "market": candidate.market, "audience": audience,
        "monetization": details["payment"] if offered else "Не установлена",
        "valuation": details["valuation"], "confidence": "medium" if any(source.kind == "company" and source.status == "ok" for source in materials) else "low",
        "scores": [item["score"] if item["score"] is not None else 0 for item in factors],
        "budget": estimate["budget"][1] if estimate else 0, "days": estimate["days"][1] if estimate else 1, "date": datetime.now(timezone.utc).date().isoformat(),
        "buyer": proposal.buyer if proposal else workflow.buyer, "problem": candidate.description[:460],
        "reason": proposal.firstPayment if proposal else f"Проверить готовность платить за процесс «{workflow.title}» у покупателей «{workflow.buyer}».",
        "mechanism": "Опубликована регулярная оплата. Условия применимости к пилоту нужно проверить." if offered else "Механизм оплаты требует подтверждения.",
        "checks": checks, "live": {"niche": normalize_niche(workflow.niche), "companySite": candidate.website,
             "location": candidate.location, "jurisdiction": query.jurisdiction, "proofSourceId": quoted[0].id(model_id),
             "workflowSourceId": workflow_source,
             "financialFacts": details["financialFacts"], "scoreFactors": [item["score"] for item in factors],
             "scoreEvidence": factors, "estimate": estimate,
             "scenario": candidate.scenario, "profileUrl": candidate.profile_url, "originalProduct": official.title if official else candidate.company,
             "discoveryRefs": candidate.references,
             "inferenceModel": model_name, "scoreReasons": [item["rationale"] for item in factors],
             "plan": plan or launch_plan(workflow.buyer, workflow.title),
             "tariff": price, "financeReason": "Бюджет, клиентская база, расходы и CAC — расчётные допущения для пилота.",
             "competitors": alternatives, "opportunity": opportunity,
             "researchAnalysis": proposal.model_dump(mode="json", exclude={"factors"}) if proposal else None},
    }, evidence
