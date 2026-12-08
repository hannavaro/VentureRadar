"""Rules for a preliminary assessment of the proposed activity in its launch jurisdiction."""
from dataclasses import dataclass
from datetime import date, datetime
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import re

RU_LICENSE = "https://pravo.gov.ru/proxy/ips/?docbody=&nd=102147413"
RU_DATA = "https://pravo.gov.ru/proxy/ips/?docbody=&nd=102108261"
RU_FINANCE = "https://cbr.ru/admissionfinmarket/"
RU_BUSINESS = "https://www.nalog.gov.ru/create_business/ul/creation/"
RU_DATA_GUIDANCE = "https://mintrud.gov.ru/docs/laws/130"
RU_REGISTRY = "https://www.nalog.gov.ru/create_business/"
RU_PRIVACY_NOTICE = "https://pd.rkn.gov.ru/operators-registry/notification/"
RULESET_VERSION = "ru-2026-12-05.2"


@dataclass(frozen=True)
class Rule:
    activity: str
    pattern: re.Pattern
    requirements: str


RUSSIAN_RULES = [
    Rule("Ведение расчётов и хранение средств", re.compile(r"hold(?:s|ing)? (?:client|customer) funds|payment (?:processing|institution)|transfer (?:money|funds)", re.I),
         "Проверить роль в переводе средств, идентификацию клиентов и допуск Банка России."),
    Rule("Кредитование", re.compile(r"lend(?:s|ing)? money|issue(?:s)? loans|consumer credit", re.I),
         "Проверить статус кредитора, категорию клиентов и применимые требования Банка России."),
    Rule("Страхование", re.compile(r"underwrit\w* insurance|insurance coverage", re.I),
         "Проверить, кто выступает страховщиком, принимает риск и заключает договор."),
    Rule("Медицинская деятельность", re.compile(r"medical diagnos|medical service|patient treatment|telemedicine", re.I),
         "Проверить, оказывает ли оператор медицинскую услугу и требуется ли лицензия."),
    Rule("Образовательная деятельность", re.compile(r"accredit\w+ courses?|educational activit|provide(?:s)? education|deliver(?:s)? (?:online )?classes", re.I),
         "Разграничить поставку ПО и реализацию образовательных программ."),
    Rule("Другая регулируемая деятельность", re.compile(r"biometric identification|gambling|execute trades|qualified electronic signature|cryptographic protection", re.I),
         "Определить специальный правовой режим, ограничения и требования к допуску."),
]


def rule_sources(jurisdiction: str) -> tuple[str, ...]:
    return (RU_LICENSE, RU_DATA, RU_FINANCE, RU_BUSINESS, RU_DATA_GUIDANCE) if jurisdiction.casefold() in {"россия", "рф", "russia"} else ()


def governing_activity(text: str, jurisdiction: str) -> Rule | None:
    if rule_sources(jurisdiction):
        return next((rule for rule in RUSSIAN_RULES if rule.pattern.search(text)), None)
    return None


def license_summary(text: str) -> bool:
    return bool(re.search(r"(?:статья\s*12\.?\s*)?перечень видов деятельности,? на которые требуются лицензии", text, re.I))


def verified_license_edition(materials) -> str | None:
    for source in materials:
        if source.kind == "registry" and source.status == "ok" and (archived := archived_license()):
            if source.url == archived["copyUrl"] and sha256(source.text.encode()).hexdigest() == archived["sha256"]:
                return archived["edition"]
        if source.url != RU_LICENSE or source.kind != "registry" or source.status != "ok" or not license_summary(source.text):
            continue
        header = " ".join(source.text[:1200].split())
        match = re.search(r"99\s*[-–‑]\s*ФЗ.{0,220}?(?:редакция|ред\.)\s+от\s+(\d{2}\.\d{2}\.\d{4})", header, re.I)
        if match:
            try:
                edition = datetime.strptime(match[1], "%d.%m.%Y").date()
            except ValueError:
                continue
            if edition <= date.today() and not re.search(r"не вступивш|вступает в силу", header, re.I):
                return edition.isoformat()
    return None


@lru_cache(maxsize=1)
def archived_license():
    path = Path(__file__).with_name("legal_sources") / "ru-99fz-article12.json"
    if not path.is_file():
        return None
    item = json.loads(path.read_text(encoding="utf-8"))
    if (item["officialUrl"] != RU_LICENSE or item["schema"] != 1
            or date.fromisoformat(item["effectiveFrom"]) > date.today()
            or sha256(item["text"].encode()).hexdigest() != item["sha256"]):
        return None
    return item


ARTICLE_12_LIST = re.compile(
    r"(?P<intro>1\.\s+В соответствии с настоящим Федеральным законом лицензированию подлежат следующие виды деятельности:)\s*"
    r"(?P<items>.*?)\b2\.\s+Положениями о лицензировании", re.I | re.S)
ARTICLE_12_EXHAUSTIVE = re.compile(
    r"3\.\s+Введение лицензирования иных видов деятельности возможно только путем внесения изменений"
    r"\s+в предусмотренный настоящим Федеральным законом перечень видов деятельности, на которые требуются лицензии\.",
    re.I)


def license_inventory_proof(source) -> tuple[str, str] | None:
    if not verified_license_edition([source]):
        return None
    article = ARTICLE_12_LIST.search(source.text)
    if not article or not (exhaustive := ARTICLE_12_EXHAUSTIVE.search(source.text, article.end())):
        return None
    # Require the complete numbered inventory, including numbered items that have lost force.
    items = {int(number) for number in re.findall(r"(?<![\d.])(\d+)\)", article["items"])}
    if not set(range(1, 60)) <= items:
        return None
    return article["intro"], exhaustive.group()


_LICENSING = ("99-ФЗ, статья 12", RU_LICENSE, "licensing",
              "Сверить точные операции пилота со специальными режимами и действующим перечнем.",
              "Отдельные требования возникают при регулируемых функциях, включая криптографическую защиту и телемедицину.")
RULESET = {key: _LICENSING for key in ("software", "saas", "information", "analytics", "education", "medical")}
RULESET.update({
    "registration": ("129-ФЗ, государственная регистрация", RU_REGISTRY, "registration",
                     "Установить форму бизнеса и порядок регистрации до оказания платной услуги.",
                     "Учесть режим и статус исполнителя."),
    "personal-data": ("152-ФЗ, статьи 6, 18 и 22", RU_PRIVACY_NOTICE, "personal-data",
                      "Определить цель, состав данных и обязанности оператора по хранению и уведомлению.",
                      "Уведомление и локализация зависят от применимости предусмотренных законом исключений."),
    "finance": ("Банковские операции и допуск", RU_FINANCE, "licensing",
                "Установить, кто выдаёт кредит, принимает деньги или исполняет поручения клиента.", "Зависит от статуса стороны договора."),
    "payment": ("161-ФЗ, статьи 3–5 и 11", "https://www.cbr.ru/explan/psystem/", "sector",
                "Разграничить выручку оператора за собственное ПО и услугу перевода чужих средств.",
                "Платёжная инфраструктура клиента и эквайринг требуют проверки роли сторон."),
    "insurance": ("4015-1, страховая деятельность", RU_FINANCE, "licensing",
                  "Проверить, кто принимает риск и обязан выплачивать возмещение.", "Необходимо определить роль посредника."),
    "custody": ("161-ФЗ, операции со средствами", "https://www.cbr.ru/explan/psystem/", "sector",
                "Проверить, кто имеет право распоряжения средствами или ведёт остатки для третьих лиц.",
                "Описание интерфейса само по себе не устанавливает роли по договору."),
})


def scope_rules(jurisdiction: str, *activities: str, license_edition: str | None = None) -> list[dict]:
    if not rule_sources(jurisdiction):
        return []
    return [{
        "version": RULESET_VERSION, "checkedAt": "2026-12-05", "jurisdiction": "Россия",
        "activity": key, "basis": RULESET[key][0], "url": RULESET[key][1], "category": RULESET[key][2],
        "applicability": RULESET[key][3], "exceptions": RULESET[key][4],
        "limitations": "Требуется сверка действующей редакции и договорной схемы конкретного пилота.",
        "effectiveEdition": license_edition if RULESET[key][1] == RU_LICENSE else None,
    } for key in dict.fromkeys(activities) if key in RULESET]
