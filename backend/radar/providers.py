from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
from typing import Protocol

from openai import APIConnectionError, APIStatusError, APITimeoutError, OpenAI
from pydantic import ValidationError

from . import provider_settings as settings
from .provider_contracts import ResearchResult, instructions
from .search import canonical

log = logging.getLogger(__name__)


@dataclass
class ProviderResult:
    research: ResearchResult
    source_ids: dict[str, list[str]]
    response_id: str | None = None

    def bundle(self):
        return {"research": self.research.model_dump(mode="json", exclude_none=True), "source_ids": self.source_ids,
                "response_id": self.response_id}


class ResearchProvider(Protocol):
    def research(self, row: dict, targets=()) -> ProviderResult: ...


def provider_error(error: Exception) -> str:
    if isinstance(error, APITimeoutError):
        return "OpenAI не ответил вовремя. Резерв сохранён до сверки."
    status = getattr(error, "status_code", None)
    code = getattr(error, "code", None)
    if code in {"unsupported_country_region_territory", "country_not_supported"}:
        return "OpenAI недоступен в текущем регионе."
    if code in {"insufficient_quota", "billing_hard_limit_reached"}:
        return "Исчерпан баланс или квота проекта OpenAI."
    return {401: "Ключ OpenAI неверный или отозван.", 403: "Проекту запрещён доступ к ресурсу OpenAI.",
            404: "Модель недоступна для проекта OpenAI.", 429: "Превышен лимит частоты запросов OpenAI.",
            400: "OpenAI отклонил параметры запроса."}.get(status, "Связь с OpenAI временно недоступна.")


def structured_schema(model):
    def normalize(node):
        if isinstance(node, dict):
            result = {key: normalize(value) for key, value in node.items() if key not in {"format", "default"}}
            if "properties" in result:
                result["required"] = list(result["properties"])
            return result
        if isinstance(node, list):
            return [normalize(value) for value in node]
        return node
    return normalize(model.model_json_schema())


def search_sources(output):
    sources = {}
    for item in output:
        if item.get("type") == "web_search_call":
            action = item.get("action") or {}
            for raw in [action, *(action.get("sources") or [])]:
                if isinstance(raw, dict) and (url := canonical(raw.get("url") or "")):
                    sources.setdefault(url, set()).add(item["id"])
        elif item.get("type") == "message":
            for content in item.get("content") or []:
                for annotation in content.get("annotations") or []:
                    if annotation.get("type") == "url_citation" and (url := canonical(annotation.get("url") or "")):
                        sources.setdefault(url, set()).add(item["id"])
    return {url: sorted(identifiers) for url, identifiers in sources.items()}


def request(key, model, phase, schema, prompt, *, job_id=None, effort="low", output=500, search_limit=0):
    options = dict(model=model, input=prompt, reasoning={"effort": effort}, store=False, service_tier="default",
                   max_output_tokens=output, text={"format": {"type": "json_schema", "name": schema.__name__,
                                                             "strict": True, "schema": structured_schema(schema)}})
    if search_limit:
        options.update(tools=[{"type": "web_search", "search_context_size": "low"}],
                       tool_choice={"type": "web_search"}, max_tool_calls=search_limit,
                       include=["web_search_call.action.sources"])
    client = OpenAI(api_key=key, base_url="https://api.openai.com/v1", timeout=110, max_retries=0)
    try:
        try:
            identifier = settings.reserve(job_id, phase, model, len(json.dumps(options, ensure_ascii=False).encode()), output, search_limit)
            response = client.responses.create(**options)
        except (APIStatusError, APIConnectionError) as error:
            status = getattr(error, "status_code", None)
            state = "rejected" if status in {400, 401, 403, 404, 422, 429} else "unknown"
            settings.settle(identifier, state, request_id=getattr(error, "request_id", None))
            raise settings.ProviderError(provider_error(error)) from None
    finally:
        client.close()
    raw = response.model_dump(mode="json")
    calls = sum(item.get("type") == "web_search_call" for item in raw["output"])
    usage = raw.get("usage")
    amounts = {"input": usage["input_tokens"], "output": usage["output_tokens"],
               "cached": (usage.get("input_tokens_details") or {}).get("cached_tokens", 0),
               "reasoning": (usage.get("output_tokens_details") or {}).get("reasoning_tokens", 0)} if usage else None
    state = "incomplete"
    result = None
    if response.status == "completed":
        try:
            result = schema.model_validate_json(response.output_text)
            state = "complete"
        except ValidationError as error:
            state = "invalid"
            kinds = sorted({item["type"] for item in error.errors(include_url=False, include_context=False,
                                                                   include_input=False)})
            log.warning("OpenAI response schema rejected for job %s: %s", job_id, ", ".join(kinds))
    settings.settle(identifier, state, request_id=response._request_id, response_id=response.id, usage=amounts, searches=calls)
    if result is None:
        raise settings.ProviderError("Ответ OpenAI не завершён или не соответствует схеме. Расходы отражены в журнале.")
    sources = search_sources(raw["output"])
    if search_limit and (not calls or not sources):
        raise settings.ProviderError("Web Search не вернул проверяемых ссылок.")
    return result, sources, response.id


def check_connection():
    key, revision, _ = settings.credentials()
    config = settings.get()
    available = []
    error_message = None
    if not key:
        raise settings.ProviderError("Сохраните ключ OpenAI.")
    try:
        with OpenAI(api_key=key, base_url="https://api.openai.com/v1", timeout=7, max_retries=0) as client:
            listed = {row.id for row in client.models.list()}
        available = [model for model in settings.MODELS if model in listed]
        if not available:
            raise settings.ProviderError("В проекте OpenAI нет доступных моделей из каталога VentureRadar.")
    except (APIStatusError, APIConnectionError) as error:
        error_message = provider_error(error)
    except settings.ProviderError as error:
        error_message = str(error)
    result = {"checkedAt": datetime.now(timezone.utc).isoformat(), "availableModels": available,
              "verifiedModel": config.primaryModel if config.primaryModel in available else None, "error": error_message}
    settings.record_check(revision, result)
    return result


class OpenAIProvider:
    def research(self, row, targets=()):
        key, revision, last = settings.credentials()
        pinned = row["payload"].get("credentialRevision")
        if pinned and pinned != revision:
            raise settings.ProviderError("Ключ OpenAI изменён. Создайте новое исследование с текущим ключом.")
        config = settings.get()
        if not key or not last.get("availableModels"):
            raise settings.ProviderError("Подтвердите подключение OpenAI в настройках.")
        model = row["payload"]["model"]
        if model == settings.ASTRA and not row["payload"].get("confirmExpensive"):
            raise settings.ProviderError("Для GPT-6.2 Astra нужно явное подтверждение расходов.")
        if model not in last.get("availableModels", ()):
            raise settings.ProviderError("Выбранная модель отсутствует в списке доступных моделей OpenAI.")
        if not config.webSearch:
            raise settings.ProviderError("Для нового исследования OpenAI включите Web Search в настройках.")
        searches = min(2, config.maxSearches)
        result, sources, identifier = request(key, model, "research", ResearchResult, instructions(row["payload"], targets),
                                              job_id=row["id"], effort=config.effort, output=config.outputTokens,
                                              search_limit=searches)
        return ProviderResult(result, sources, identifier)


class CodexMCPProvider:
    def research(self, row, targets=()):
        bundle = row["provider_result"]
        return ProviderResult(ResearchResult.model_validate(bundle["research"]), {})
