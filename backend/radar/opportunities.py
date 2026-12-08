"""Identify a bounded product workflow and keep its proposal separate from observed facts."""
from dataclasses import dataclass
import re
from urllib.parse import urlsplit

from .audit import fragment
from .extraction import same_site
from .legal import governing_activity, license_inventory_proof, scope_rules, verified_license_edition
from .search import canonical


@dataclass(frozen=True)
class Capability:
    key: str
    pattern: str
    title: str
    buyer: str
    problem: str
    operations: tuple[str, ...]
    excludes: tuple[str, ...]


CAPABILITIES = (
    Capability("speech-production", r"text[ -]to[ -]speech|(?:generate|convert).{0,35}(?:natural|realistic|synthetic) speech",
               "Озвучивание корпоративных инструкций", "Команды внутреннего обучения и базы знаний",
               "Повторная запись озвучки задерживает обновление инструкций.",
               ("Принять сценарий", "Озвучить разрешённым синтетическим голосом", "Выгрузить аудиофайл"),
               ("Клонирование голосов", "Продажа чужого контента", "Реализация образовательных программ")),
    Capability("interface-prototype", r"interactive prototyp|interface design|design.{0,30}user interfaces|prototyp(?:e|ing).{0,55}(?:interactive flows|stakeholders|collaborat)",
               "Согласование прототипов внутренних интерфейсов", "Продуктовые команды малого бизнеса",
               "Правки к интерфейсу теряются между обсуждением и передачей макета в разработку.",
               ("Загрузить экран", "Оставить замечание на экране", "Подтвердить версию"),
               ("Универсальная графическая редактура", "Маркетплейс шаблонов")),
    Capability("asset-templates", r"brand templates|branded templates|brand kit|(?:resize|creat\w+).{0,30}marketing assets",
               "Сборка брендированных промоматериалов", "Маркетинговые команды сетевых компаний",
               "Подразделения тратят время на правки материалов под разные форматы и нарушают бренд-гайд.",
               ("Выбрать утверждённый шаблон", "Подставить текст и фотографию", "Экспортировать вариант"),
               ("Лицензирование сторонней медиатеки", "Продажа рекламы", "Торговля чужими активами")),
    Capability("applicant-tracking", r"applicant tracking|recruiting crm|recruitment crm|manage (?:your )?candidates",
               "Воронка кандидатов для агентств", "Рекрутинговые агентства и кадровые команды",
               "Рекрутеры дублируют статусы соискателей в таблицах и теряют историю контактов.",
               ("Завести карточку кандидата", "Обновить этап найма", "Выгрузить отчёт по вакансии"),
               ("Услуги трудоустройства от имени оператора", "Автоматический отказ", "Расчёты за клиента")),
    Capability("support-routing", r"(?:route|assign).{0,30}(?:tickets|support conversations)|(?:support|shared) inbox",
               "Маршрутизация заявок поддержки", "Руководители небольших служб поддержки",
               "Входящие заявки поступают в несколько каналов и остаются без ответственного.",
               ("Принять обращение", "Назначить очередь и ответственного", "Выгрузить сводку SLA"),
               ("Ответ без проверки оператором", "Продажа данных об обращениях")),
    Capability("ecommerce-inventory", r"inventory (?:tracking|management)|manage.{0,15}stock levels",
               "Сверка остатков для интернет-магазинов", "Операционные команды небольших магазинов",
               "Ответственные видят расхождения только после отмены заказов.",
               ("Импортировать выгрузки", "Сопоставить SKU", "Показать расхождения"),
               ("Хранение товаров", "Приём платежей покупателей", "Ведение склада за клиента")),
    Capability("appointment-scheduling", r"(?:appointment|meeting|online) scheduling|book meetings|(?:customizable|booking) page",
               "Запись на консультацию для сервисных команд", "Команды продаж и клиентского обслуживания",
               "Согласование времени встречи отнимает несколько переписок.",
               ("Опубликовать доступные интервалы", "Принять запись", "Отправить подтверждение"),
               ("Приём денег за чужую консультацию", "Оказание консультационной услуги от имени клиента")),
    Capability("form-intake", r"form builder|online (?:form|survey)|create.{0,12}forms|collect.{0,20}responses",
               "Сбор входящих брифов для небольших команд", "Аккаунт-менеджеры агентств и сервисных команд",
               "Неполные заявки увеличивают число уточнений перед оценкой работы.",
               ("Собрать форму брифа", "Проверить обязательные поля", "Передать ответ ответственному"),
               ("Составление юридических заключений", "Обработка медицинских анкет")),
    Capability("internal-wiki", r"company wiki|(?:shared|team) knowledge base|(?:publish|manage).{0,30}internal documentation",
               "Обновление инструкций команды", "Руководители небольших распределённых команд",
               "У сотрудников остаются разные версии одной рабочей инструкции.",
               ("Опубликовать инструкцию", "Зафиксировать версию", "Отметить ознакомление"),
               ("Создание публичной социальной сети", "Перепродажа чужого контента")),
    Capability("code-review", r"source code management|merge requests|(?:collaborative|automated) code review",
               "Согласование правок в репозитории", "Руководители небольших команд разработки",
               "Требования к согласованию правок расходятся между репозиториями.",
               ("Подключить разрешённый репозиторий", "Назначить рецензента", "Сохранить журнал согласований"),
               ("Удалённое выполнение непроверенного кода", "Хранение секретов клиента")),
)

# These limited pilots sell only an interface for business submissions or bookings.
INFORMATION_PILOTS = {"form-intake", "appointment-scheduling", "internal-wiki"}
REGULATED_OPERATIONS = re.compile(
    r"кредитован|выдач\w+ займов|страхован|прием\w* (?:денег|платежей).*клиент|хранени\w+ (?:средств|денег)|"
    r"медицинск\w+ услуг|телемедицин|государственн\w+ услуг|биржев\w+ торгов|"
    r"криптографическ\w+ (?:защит|средств|услуг)|шифровани\w+ (?:на заказ|для клиентов)|"
    r"реализаци\w+ образовательн\w+ программ", re.I)
BILLING_ROLE = re.compile(r"\b(subscription|billed|fees?|billing|payment processor|payment gateway|per month|per year|"
                          r"annually|monthly|pay (?:us|upfront)|paid plan)\b", re.I)


def trusted_product_source(source, website: str) -> bool:
    actual, expected = urlsplit(source.url), urlsplit(website)
    if source.status != "ok" or source.kind not in {"company", "pricing"} or not actual.hostname or not expected.hostname:
        return False
    host = actual.hostname.removeprefix("www.")
    root = expected.hostname.removeprefix("www.")
    return (host == root or host.endswith("." + root)) and not re.search(r"/(?:blog|news|newsroom|press|customers)(?:/|$)", actual.path, re.I)


def classify_evidence(candidate, materials, model_id: str) -> list[tuple[Capability, dict, list[dict]]]:
    matches = []
    sources = [source for source in materials if trusted_product_source(source, candidate.website)]
    for capability in CAPABILITIES:
        proof, pricing = None, []
        for source in sources:
            for line in re.split(r"\n+|(?<=[.!?])\s+(?=[A-ZА-Я])", source.text):
                if 20 <= len(line) <= 460 and re.search(capability.pattern, line, re.I):
                    linked = fragment(source, model_id, line)
                    if linked and source.kind == "pricing":
                        pricing.append(linked)
                    elif linked and proof is None:
                        proof = linked
                    break
        if proof or pricing:
            matches.append((capability, proof or pricing[0], pricing))
    return matches


def proposed_scope(candidate, materials, checks, model_id, payment, jurisdiction, proposal):
    scope = proposal.scope
    own = {canonical(item.url): item for item in materials if item.kind in {"company", "pricing"}
           and item.status == "ok" and same_site(item.url, candidate.website)}

    def evidence(cite):
        source = own.get(canonical(str(cite.url)))
        return fragment(source, model_id, cite.quote) if source else None

    product = evidence(scope.productEvidence)
    if not product:
        return None
    buyer = evidence(scope.buyerEvidence)
    billing = [proof for item in scope.billingEvidence if (proof := evidence(item)) and BILLING_ROLE.search(proof["quote"])]
    recurring = checks[1]["result"] == "passed" and bool(billing)
    exposure = scope.financialRole
    violations = REGULATED_OPERATIONS.search(" ".join(scope.operations))
    own_sales = scope.role == "software_supplier" and exposure == "own_revenue" and bool(billing) and not violations
    eligible = (scope.delivery == "online" and scope.role == "software_supplier" and
                scope.legalActivity == "ordinary_software" and own_sales and
                scope.marketRole == "commercial_product" and bool(buyer))
    value_ids = [item["sourceId"] for item in checks[4]["evidence"]] if checks[4]["result"] == "passed" else []
    comparable = bool(value_ids and recurring and buyer)
    return {
        "key": "proposal", "title": proposal.title, "product": product["url"], "problem": scope.problem,
        "buyer": proposal.buyer, "jurisdiction": jurisdiction, "operations": scope.operations,
        "excludedOperations": scope.exclusions, "activities": [scope.role, scope.legalActivity],
        "rules": scope_rules(jurisdiction, "software", "personal-data", "payment", "registration",
                             license_edition=verified_license_edition(materials)),
        "moneyFlow": {"kind": "assumption", "payer": proposal.buyer, "processor": "Платёжный провайдер по договору",
                      "recipient": "Оператор продукта", "purpose": "Оплата собственного предложения оператора",
                      "thirdPartyFunds": exposure == "client_funds", "credit": exposure == "lending",
                      "insurance": exposure == "underwriting", "analogEvidenceIds": [item["sourceId"] for item in billing]},
        "productEvidence": {**product, "kind": "direct", "claim": "Подтверждённый рабочий процесс аналога"},
        "offerCandidates": [],
        "commercialModel": {"suggested": proposal.revenue, "observed": payment if recurring else None,
                            "tariffEvidence": [item["sourceId"] for item in billing] if recurring else []},
        "comparable": {"status": "verified" if comparable else "needs_review", "company": candidate.company,
                       "productEvidenceIds": [product["sourceId"]], "valuationEvidenceIds": value_ids,
                       "missing": "" if comparable else "Нужны связанные доказательства о покупателе, тарифе и оценке."},
        "basis": "Расчётная гипотеза оператора на основе проверенных материалов об аналоге",
        "assessment": {"ordinarySoftware": eligible, "ownSales": own_sales, "billing": billing,
                       "commercialProduct": scope.marketRole == "commercial_product" and bool(buyer),
                       "buyerEvidence": buyer},
    }


def scope_for(candidate, materials, checks: list[dict], model_id: str, payment: str, jurisdiction: str, proposal=None) -> dict | None:
    if proposal and proposal.scope:
        return proposed_scope(candidate, materials, checks, model_id, payment, jurisdiction, proposal)
    candidates = classify_evidence(candidate, materials, model_id)
    if not candidates:
        return None
    capability, proof, tariff_context = max(candidates, key=lambda match: len(match[2]))
    subscription_sources = {item["sourceId"] for item in checks[1].get("evidence", [])}
    scoped_tariffs = [item for item in tariff_context if item["sourceId"] in subscription_sources]
    comparable_sources = [item["sourceId"] for item in checks[4].get("evidence", [])] if checks[4]["result"] == "passed" else []
    # The valuation check already verifies that the named issuer matches the company.
    # Product and pricing evidence come from the company's own material.
    comparable_status = "verified" if proof and scoped_tariffs and comparable_sources else "needs_review"
    return {
        "key": capability.key, "title": capability.title, "product": proof["url"], "problem": capability.problem,
        "buyer": capability.buyer, "jurisdiction": jurisdiction, "operations": list(capability.operations),
        "excludedOperations": [*capability.excludes, "Хранение средств клиента", "Кредитование", "Страхование"],
        "activities": ["saas", "software"],
        "rules": scope_rules(jurisdiction, "saas", "software", "personal-data", "payment", "registration",
                             license_edition=verified_license_edition(materials)),
        "moneyFlow": {"kind": "assumption", "payer": "Компания-покупатель", "processor": "Банк или эквайер по договору",
                      "recipient": "Оператор продукта", "purpose": "Оплата доступа к собственному ПО",
                      "thirdPartyFunds": False, "credit": False, "insurance": False,
                      "analogEvidenceIds": [item["sourceId"] for item in scoped_tariffs]},
        "productEvidence": {**proof, "kind": "direct", "claim": "В продукте наблюдается указанный рабочий процесс"},
        "offerCandidates": [{"key": item.key, "title": item.title, "evidenceId": citation["sourceId"], "url": citation["url"]}
                            for item, citation, _ in candidates],
        "commercialModel": {"suggested": "Подписка", "observed": payment if scoped_tariffs else None,
                            "tariffEvidence": [item["sourceId"] for item in scoped_tariffs]},
        "comparable": {"status": comparable_status, "company": candidate.company,
                       "productEvidenceIds": [proof["sourceId"]], "valuationEvidenceIds": comparable_sources,
                       "missing": "" if comparable_status == "verified" else "Связать датированную оценку с компанией и подтвердить тариф на выбранный рабочий процесс."},
        "basis": "Расчётная гипотеза запуска на основе наблюдаемой функции зарубежного продукта",
    }


def gate_new_scope(checks: list[dict], opportunity: dict | None, materials=(), model_id: str = "") -> None:
    assessment = opportunity.get("assessment", {}) if opportunity else {}
    if (opportunity and (assessment.get("ordinarySoftware") or opportunity["key"] in INFORMATION_PILOTS)
            and checks[0]["result"] == "review"
            and not checks[0].get("contradictions") and model_id):
        jurisdiction = opportunity["jurisdiction"]
        product = opportunity["productEvidence"]
        if (scope_rules(jurisdiction, "software")
                and not governing_activity(product["quote"], jurisdiction)):
            for source in materials:
                excerpts = license_inventory_proof(source)
                if not excerpts:
                    continue
                evidence = [fragment(source, model_id, excerpt) for excerpt in excerpts]
                if all(evidence):
                    proof = [*evidence, product]
                    checks[0].update(result="passed", confidence="medium", missing=[], evidence=proof,
                                     sourceIds=list(dict.fromkeys(item["sourceId"] for item in proof)),
                                     explanation="Операции ограниченного пилота сверены с перечнем статьи 12 99-ФЗ. "
                                                 "Предварительный вывод относится к описанным функциям, "
                                                 "при исключении регулируемых услуг и отдельной проверке персональных данных.")
                    break
    if assessment and opportunity:
        product = opportunity["productEvidence"]
        semantic_checks = (
            (2, assessment["ownSales"], [product, *assessment["billing"]],
             "Условия оплаты и назначение ПО обосновывают выручку оператора за собственный продукт. "
             "Для пилота заложен внешний платёжный провайдер и исключены финансовые обязательства перед клиентом."),
            (3, assessment["commercialProduct"], [product, assessment["buyerEvidence"]],
             "Рабочий процесс и целевой сегмент обосновывают коммерческое применение описанного продукта."),
        )
        for index, supported, proof, explanation in semantic_checks:
            check = checks[index]
            if supported and check["result"] != "rejected" and not check.get("contradictions"):
                check.update(result="passed", confidence="medium", missing=[], evidence=proof, explanation=explanation,
                             sourceIds=list(dict.fromkeys(item["sourceId"] for item in proof)))
    gaps = {}
    if not opportunity or not opportunity["commercialModel"]["tariffEvidence"]:
        gaps[1] = "Тариф или продление по конкретному продукту, выбранному для гипотезы"
        if not assessment.get("ownSales"):
            gaps[2] = "Границы денежного потока и предполагаемая роль оператора и платёжного провайдера"
    if not opportunity or opportunity["comparable"]["status"] != "verified":
        gaps[4] = "Сопоставимость продукта, покупателей и механизма выручки с крупным аналогом"
    if not opportunity or not any(rule["effectiveEdition"] for rule in opportunity["rules"] if rule["category"] == "licensing"):
        gaps[0] = "Применимость действующей редакции закона и конкретных исключений к модели запуска"
    if not opportunity:
        gaps[3] = "Идентифицированный рабочий процесс и целевой покупатель"
    for index, missing in gaps.items():
        check = checks[index]
        if check["result"] == "passed":
            check.update(result="review", confidence="low", missing=[missing],
                         explanation="Источник относится к зарубежному предложению. Для гипотезы запуска требуется отдельная проверка.")
