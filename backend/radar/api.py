from contextlib import asynccontextmanager
from io import BytesIO
import re
from secrets import token_hex
from typing import Annotated, Literal
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from . import guest, provider_settings as providers, storage
from .providers import check_connection
from pydantic import BaseModel, ConfigDict, SecretStr
from .contracts import JobInput, Revision, PerformanceInput
from .exports import router as export_router
from .mcp_api import router as mcp_router
from .monitoring import router as monitoring_router
from .provider_contracts import OwnerProfile
from .workspace import router as workspace_router
from .workspace import WorkspaceData
from .mcp_server import server as codex_server


@asynccontextmanager
async def lifespan(_application):
    storage.migrate()
    async with codex_server.session_manager.run():
        yield


app = FastAPI(title="VentureRadar LIVE", lifespan=lifespan)
app.include_router(mcp_router)
app.include_router(workspace_router)
app.include_router(monitoring_router)
app.include_router(export_router)
app.mount("/codex-transport", codex_server.streamable_http_app())


@app.middleware("http")
async def public_session(request: Request, call_next):
    path = request.scope["path"]
    remote_mcp = path.startswith("/codex-transport/")
    if not guest.enabled():
        if remote_mcp:
            return JSONResponse({"detail": "Маршрут недоступен."}, status_code=404)
        return await call_next(request)
    internal_mcp = path.startswith("/v1/mcp/")
    if remote_mcp or internal_mcp:
        schema = await run_in_threadpool(guest.codex_schema, request.headers.get("authorization", ""))
        if not schema:
            return JSONResponse({"detail": "Подключите Codex через VentureRadar."}, status_code=401)
    else:
        setup = {"/v1/settings/providers/key", "/v1/workspace", "/v1/codex/setup"}
        write = setup | {"/v1/settings/providers", "/v1/settings/providers/check", "/v1/jobs", "/v1/monitor/notifications"}
        if request.method == "POST" and path not in write and not re.fullmatch(r"/v1/jobs/[0-9a-f-]{36}/actions/(pause|resume|cancel)", path):
            return JSONResponse({"detail": "Операция доступна только локально."}, status_code=403)
        token = request.cookies.get(guest.COOKIE)
        create = request.method == "POST" and path in setup
        schema = await run_in_threadpool(guest.browser_schema, token, create=create)
        if not schema and request.method == "POST":
            return JSONResponse({"detail": "Обновите страницу и подключите свой провайдер."}, status_code=403)
        if not schema and path == "/v1/workspace":
            return JSONResponse({"version": 0, "data": WorkspaceData().model_dump(mode="json")})
    reset = storage.guest_schema.set(schema)
    try:
        response = await call_next(request)
        if request.method == "POST" and response.status_code < 300:
            if remote_mcp:
                await run_in_threadpool(storage.mcp_seen)
            elif internal_mcp:
                def notify_worker():
                    with storage.db() as connection:
                        storage.wake_guest(connection)
                await run_in_threadpool(notify_worker)
        return response
    finally:
        storage.guest_schema.reset(reset)


@app.exception_handler(RequestValidationError)
async def safe_validation(_request: Request, _error: RequestValidationError):
    # Validation must not echo any submitted values, including malformed secrets.
    return JSONResponse(status_code=422, content={"detail": "Проверьте формат запроса."})


@app.get("/v1/health")
def health():
    with storage.db() as connection:
        connection.execute("SELECT 1")
    return {"status": "ok", "origin": "live"}


@app.get("/v1/snapshot")
def snapshot():
    return storage.visible_snapshot()


@app.post("/v1/codex/setup")
def codex_setup(request: Request):
    schema = storage.guest_schema.get()
    origin = request.headers.get("x-radar-public-origin", "")
    if not schema or not re.fullmatch(r"https://[a-z0-9-]+\.ngrok-free\.(dev|app)", origin):
        raise HTTPException(403, "Откройте VentureRadar по публичной HTTPS-ссылке.")
    token = token_hex(32)
    with storage.db() as connection:
        connection.execute("UPDATE public.guest_sessions SET codex_digest=%s WHERE schema_name=%s", (guest.digest(token), schema))
        connection.execute("DELETE FROM engine_settings WHERE id=3")
    archive = BytesIO()
    with ZipFile(archive, "w", ZIP_DEFLATED) as files:
        files.writestr("VentureRadar-Codex/.codex/config.toml", f'[mcp_servers.ventureradar_public]\nurl = "{origin}/mcp"\nhttp_headers = {{ Authorization = "Bearer {token}", "ngrok-skip-browser-warning" = "1" }}\n')
        files.writestr("VentureRadar-Codex/README.txt", "Распакуйте архив и откройте папку VentureRadar-Codex в Codex. Подтвердите доверие к проекту и начните новый чат. Ключ доступа в этой папке относится только к вашему сеансу VentureRadar. Не пересылайте архив. Новый архив отзывает предыдущий.\n")
    return Response(archive.getvalue(), media_type="application/zip", headers={"Content-Disposition": 'attachment; filename="VentureRadar-Codex.zip"', "Cache-Control": "no-store"})


class KeyInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    key: SecretStr | None = None


@app.get("/v1/settings/providers")
def provider_status():
    anonymous_guest = guest.enabled() and not storage.guest_schema.get()
    config = providers.ProviderSettings(defaultProvider="openai") if anonymous_guest else providers.get()
    key, revision, checks = providers.credentials()
    search_calls = min(2, config.maxSearches) if config.webSearch else 0
    preview = {model: providers.reservation(model, 12_000, config.outputTokens, search_calls) for model in providers.MODELS}
    return {"settings": config.model_dump(mode="json"), "allowedModels": providers.MODELS, "researchReserve": preview,
            "modelCatalog": providers.catalog(),
            "openai": {"configured": bool(key), "masked": ("••••" + key[-4:]) if key else None,
                       "connected": bool(key and checks.get("availableModels")),
                       "fromEnvironment": revision.startswith("env-"), **checks},
            "codex": {"transport": "streamable-http" if guest.enabled() else "stdio", "tools": 26,
                      **({"lastSeen": None, "jobs": {}, "completed": None} if anonymous_guest else storage.mcp_summary())}}


@app.get("/v1/settings/owner")
def read_owner_profile():
    return storage.owner_profile()


@app.post("/v1/settings/owner")
def save_owner_profile(profile: OwnerProfile):
    return storage.owner_profile(profile.model_dump())


@app.get("/v1/settings/providers/usage")
def usage_history():
    if guest.enabled() and not storage.guest_schema.get():
        return {"estimated": 0, "reserved": 0, "recent": []}
    return providers.history()


@app.post("/v1/settings/providers")
def save_providers(body: providers.ProviderSettings):
    providers.save(body)
    return provider_status()


@app.post("/v1/settings/providers/key")
def key_settings(body: KeyInput):
    key = body.key.get_secret_value().strip() if body.key else None
    if key is not None and not re.fullmatch(r"sk-[A-Za-z0-9_-]{16,510}", key):
        raise HTTPException(422, "Проверьте формат ключа OpenAI.")
    if key is None and providers.credentials()[1].startswith("env-"):
        raise HTTPException(409, "Ключ задан через OPENAI_API_KEY. Удалите переменную из серверной конфигурации.")
    try:
        providers.set_key(key)
    except OSError:
        raise HTTPException(503, "Хранилище секретов VentureRadar недоступно.") from None
    return provider_status()


@app.post("/v1/settings/providers/check")
def check_provider():
    try:
        check_connection()
    except providers.ProviderError as error:
        raise HTTPException(409, str(error)) from None
    return provider_status()


@app.get("/v1/settings/performance")
def get_performance():
    return {"profile": "balanced", "drain": False, **storage.performance(), "search": storage.provider_history()}


@app.post("/v1/settings/performance")
def set_performance(body: PerformanceInput):
    return storage.performance(body.model_dump())

@app.post("/v1/jobs", status_code=202)
def create_job(body: JobInput, idempotency_key: Annotated[str | None, Header(max_length=90)] = None):
    if sum(body.weights) != 100 or any(not 0 <= weight <= 100 for weight in body.weights):
        raise HTTPException(422, "Веса Venture Score должны составлять 100%.")
    if any(not re.fullmatch(r"live-[0-9a-f]{24}", item) for item in body.refreshIds) or (body.criterion is not None and not body.targetModelId):
        raise HTTPException(422, "Выберите досье и критерий для повторной проверки.")
    if body.candidateNames and (body.refreshIds or body.targetModelId or len(body.candidateNames) > body.query.limit):
        raise HTTPException(422, "Именной поиск требует отдельного задания и лимита по числу названий.")
    if body.savedOnly and (body.criterion is not None or not (body.refreshIds or body.targetModelId)):
        raise HTTPException(422, "Для повторной обработки выберите существующие досье целиком.")
    if body.productSourceUrls and (not body.savedOnly or not body.targetModelId or body.refreshIds
                                   or any(not item.startswith("https://") for item in body.productSourceUrls)):
        raise HTTPException(422, "Источники продукта добавляются к одному существующему досье по HTTPS.")
    performance = storage.performance()
    if performance.get("drain"):
        raise HTTPException(409, "Вычисления приостановлены в настройках производительности.")
    settings = providers.get()
    provider = body.provider or settings.defaultProvider
    if storage.guest_schema.get() and (body.savedOnly or body.productSourceUrls or body.refreshIds or body.targetModelId):
        raise HTTPException(422, "Создайте новое исследование в своём рабочем пространстве.")
    model = "codex-mcp"
    replay = storage.job(body.replayFromId) if body.replayFromId else None
    if body.replayFromId and (body.savedOnly or not replay or not replay["provider_result"]
                              or replay["status"] not in {"review", "complete"}):
        raise HTTPException(422, "Выберите завершённое исследование с сохранённым ответом.")
    if replay:
        provider, model = replay["payload"]["provider"], replay["payload"]["model"]
    elif provider == "openai":
        model = body.model or (settings.deepModel if body.query.mode == "deep" else None) or settings.primaryModel
        if model not in providers.MODELS:
            raise HTTPException(422, "Выберите разрешённую модель OpenAI.")
        if not body.savedOnly:
            if model == providers.ASTRA and not body.confirmExpensive:
                raise HTTPException(422, "Подтвердите стоимость запуска на GPT-6.2 Astra.")
            key, revision, last = providers.credentials()
            if not key or model not in last.get("availableModels", ()):
                raise HTTPException(409, "Проверьте подключение OpenAI и доступность модели в настройках.")
            if not settings.webSearch:
                raise HTTPException(409, "Включите Web Search в настройках провайдера.")
    payload = body.model_dump(mode="json")
    payload.update(provider=provider, model=model, profile="balanced")
    if storage.guest_schema.get() and provider == "openai" and not replay:
        payload["credentialRevision"] = revision
    return storage.enqueue(str(uuid4()), idempotency_key, payload, replay["provider_result"] if replay else None)


@app.get("/v1/jobs/{job_id}")
def get_job(job_id: str):
    row = storage.job(job_id)
    if row is None and storage.guest_schema.get():
        token = storage.guest_schema.set(None)
        try:
            row = storage.job(job_id)
        finally:
            storage.guest_schema.reset(token)
    if row is None:
        raise HTTPException(404, "Исследование не найдено.")
    return storage.public_job(row)


@app.post("/v1/jobs/{job_id}/actions/{action_kind}", status_code=204)
def act(job_id: str, action_kind: Literal["pause", "resume", "cancel"]):
    if not storage.action(job_id, action_kind):
        raise HTTPException(409, "Действие недоступно для текущего состояния.")
    return Response(status_code=204)


@app.get("/v1/models/{model_id}")
def get_model(model_id: str):
    result = storage.visible_record("model", model_id)
    if result is None:
        raise HTTPException(404, "Модель не найдена.")
    return result


@app.get("/v1/models/{model_id}/history")
def get_history(model_id: str):
    if storage.guest_schema.get() and storage.record("model", model_id) is None:
        token = storage.guest_schema.set(None)
        try:
            return storage.research_history(model_id)
        finally:
            storage.guest_schema.reset(token)
    return storage.research_history(model_id)


@app.get("/v1/sources/{source_id}")
def get_source(source_id: str):
    result = storage.visible_record("source", source_id)
    if result is None:
        raise HTTPException(404, "Источник не найден.")
    return result


@app.post("/v1/models/{model_id}/checks/{criterion}", status_code=204)
def revise(model_id: str, criterion: int, decision: Revision):
    if not 0 <= criterion < 5:
        raise HTTPException(404, "Критерий не найден.")
    result = storage.revision(model_id, criterion, decision.model_dump(mode="json"))
    if result == "missing":
        raise HTTPException(404, "Модель не найдена.")
    if result != "ok":
        raise HTTPException(409, "Для решения нужны проверенные источники и устранение пробелов или противоречий.")
    return Response(status_code=204)
