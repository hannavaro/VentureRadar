"""Derive catalog labels from reported product capabilities, independent of model wording."""
from dataclasses import dataclass
import re


@dataclass(frozen=True)
class Workflow:
    niche: str
    title: str
    buyer: str
    official: bool = False


# Match specific product capabilities before broad industry terms.
RULES = [
    (r"mobile attribution|(?:ad|marketing|app) attribution|attribution measurement", "marketing attribution", "Атрибуция маркетинговых расходов", "Маркетологи и аналитики"),
    (r"applicant tracking|\bats[/&+-]crm\b|\bats\s+(?:and|&)\s+crm|recruit(?:ing|ment) crm|candidate pipeline", "recruitment applicant tracking", "Управление подбором и базой кандидатов", "Рекрутинговые команды"),
    (r"workforce management|staff scheduling|employee shift planning", "staff scheduling workforce", "Планирование смен и загрузки сотрудников", "Операционные и кадровые команды"),
    (r"regulatory compliance|compliance (?:tools?|software|automation)|automate.{0,16}compliance", "regulatory compliance workflow", "Автоматизация регуляторных проверок", "Команды комплаенса"),
    (r"security automation|security orchestration|security incident response", "security response automation", "Автоматизация реагирования на инциденты", "Команды информационной безопасности"),
    (r"social trading|online broker|stockbroker|securities brokerage", "investing brokerage analytics", "Аналитика и операции на финансовых рынках", "Участники финансовых рынков"),
    (r"(?:cross.border|international) logistics|cross.border shipping", "cross border shipping", "Управление трансграничной доставкой", "Компании с международными отправлениями"),
    (r"\b3pl\b|fulfil+l?ment|amazon.{0,18}(?:like|level|prime)?.{0,14}logistics", "ecommerce fulfillment", "Фулфилмент интернет-магазинов", "Интернет-магазины"),
    (r"cacheable|api gateway|cache invalidation", "api caching", "Кеширование и шлюз API", "Команды разработки API"),
    (r"privileged access management|privileged access|privileged identity", "privileged access", "Управление привилегированным доступом", "Команды безопасности и инфраструктуры"),
    (r"\btelematics\b", "fleet telematics api", "API телематики автопарков", "Команды, использующие данные автопарков"),
    (r"mobile.{0,25}observability|observability.{0,20}mobile", "mobile application observability", "Наблюдаемость мобильных приложений", "Команды мобильной разработки"),
    (r"open.{0,14}source.{0,24}data observability|data observability|data pipeline monitoring", "data pipeline observability", "Мониторинг качества потоков данных", "Инженеры данных"),
    (r"insecure code|vulnerabilit.{0,32}code|code.{0,32}vulnerabilit|application security testing|code security.{0,25}fix", "code vulnerability remediation", "Поиск и исправление уязвимостей в коде", "Команды разработки и безопасности"),
    (r"exam prep|exam preparation|study tools|test preparation", "exam preparation", "Подготовка к экзаменам", "Учащиеся и преподаватели"),
    (r"grading (?:essays|assignments)|teacher assistant", "teacher assignment grading", "Автоматизация проверки учебных работ", "Преподаватели"),
    (r"subscription.{0,20}revenue management|subscription billing|subscription management", "subscription billing", "Управление подписками и выручкой", "Компании с подписочной выручкой"),
    (r"(?:financial data|accounting data).{0,24}api|\bapi\b.{0,35}(?:business financial data|accounting data)", "business financial data api", "API финансовых данных компаний", "Разработчики финансовых продуктов"),
    (r"finance (?:and operations|automation|operations)|automate finance|financial workflow automation", "finance operations", "Автоматизация финансовых операций", "Финансовые команды"),
    (r"data from any website|web scraping|structured.{0,16}web data|web data extraction", "web data extraction", "Извлечение данных с сайтов", "Команды, использующие данные из открытого веба"),
    (r"browser automation|automate.{0,16}browser", "browser workflow automation", "Автоматизация задач в браузере", "Команды с повторяемыми веб-задачами"),
    (r"graph.vector database|vector.{0,15}database|embedding database", "vector database", "Векторная база данных", "Команды разработки приложений"),
    (r"business intelligence as code|analytics as code|dashboards as code", "analytics as code", "Бизнес-аналитика как код", "Аналитики и инженеры данных"),
    (r"restaurants? .{0,50}(?:whatsapp|pos)|restaurant solution", "restaurant ordering pos", "Онлайн-заказы и касса для ресторанов", "Рестораны"),
    (r"whatsapp.{0,22}(?:selling|sales|acquisition)|(?:selling|sales|acquisition).{0,22}whatsapp", "whatsapp sales acquisition", "Привлечение клиентов и продажи в WhatsApp", "Команды продаж и маркетинга"),
    (r"marketing automation for event|event marketing|event promoters", "event marketing", "Автоматизация маркетинга мероприятий", "Организаторы мероприятий"),
    (r"\b3d art\b|3d design suite|3d content creation", "3d art creation", "Создание 3D-графики", "Дизайнеры и художники"),
    (r"identity and fraud|identity verification|identity checks", "identity fraud verification", "Проверка личности и выявление мошенничества", "Продукты с проверкой пользователей"),
    (r"sdk for rcs|\brcs messaging\b|\brcs\b.{0,25}texting", "rcs messaging api", "API доставки сообщений RCS", "Команды, внедряющие каналы коммуникации"),
    (r"(?:test(?:ing)?|verif(?:y|ication)).{0,24}mobile app|mobile app.{0,25}(?:test|verif)", "mobile app testing", "Тестирование мобильных приложений", "Команды мобильной разработки и QA"),
    (r"(?:customer support|customer service).{0,24}(?:agent|automat)|(?:agent|automat).{0,28}customer support", "customer support automation", "Автоматизация клиентской поддержки", "Команды клиентской поддержки"),
    (r"\bpayments? platform\b|payments? infrastructure|payments? processing", "payment processing", "Платёжная инфраструктура для бизнеса", "Компании с онлайн-платежами"),
    (r"design agent|design.{0,22}(?:collaboration|prototyping)|design to code", "digital product design", "Проектирование цифровых интерфейсов", "Дизайнеры цифровых продуктов"),
    (r"expense management|spend management|manage.{0,20}company expenses", "company expense management", "Управление расходами компании", "Финансовые команды"),
    (r"(?:supply chain|shipping).{0,24}management|logistic management system", "shipping management", "Управление отправками и доставкой", "Логистические команды"),
    (r"warehouse automation|automate.{0,22}warehouse", "warehouse automation", "Автоматизация складских операций", "Операторы складов"),
    (r"marketing attribution|multi.touch attribution", "marketing attribution", "Атрибуция маркетинговых расходов", "Маркетологи и аналитики"),
    (r"learning management system|elearning platform|e.learning platform", "online learning platform", "Платформа онлайн-обучения", "Преподаватели и команды обучения"),
]
PATTERNS = [(re.compile(pattern, re.I), Workflow(niche, title, buyer)) for pattern, niche, title, buyer in RULES]
STOP_WORDS = {"the", "for", "with", "and", "your", "our", "best", "platform", "software", "solution", "solutions", "tool", "tools", "using"}
SECTOR_LABELS = {"B2B SaaS": "Корпоративное ПО", "AI и данные": "Инструменты ИИ и данных", "E-commerce": "Электронная торговля",
                 "Кибербезопасность": "Инструменты безопасности", "Образование": "Образовательный сервис",
                 "Логистика": "Логистический сервис", "HR Tech": "Кадровые инструменты", "Финтех": "Финансовый сервис"}


def describe(description: str, official_title: str = "", *, sector: str = "", company: str = "") -> Workflow:
    for pattern, workflow in PATTERNS:
        if pattern.search(description):
            return workflow
        if pattern.search(official_title):
            return Workflow(workflow.niche, workflow.title, workflow.buyer, official=True)
    words = [token.lower() for token in re.findall(r"\w+", description) if len(token) > 2 and token.lower() not in STOP_WORDS]
    niche = " ".join(dict.fromkeys(words[:8]))[:100]
    title = SECTOR_LABELS.get(sector, "Цифровой продукт")
    if company:
        title = f"{title} по примеру {company}"[:120]
    return Workflow(niche, title, "Предстоит уточнить профиль покупателя")
