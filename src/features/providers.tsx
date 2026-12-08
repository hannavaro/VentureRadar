"use client";

import { useEffect, useState } from "react";
import { Copy, Download, KeyRound, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PanelHeader } from "@/components/ui";
import { liveRequest } from "@/data/live-client";
import { useWorkspace } from "@/state/workspace";

export type ResearchProvider = "openai" | "codex-mcp";
type Settings = {
  defaultProvider: ResearchProvider; primaryModel: string; economyModel: string; deepModel: string | null; effort: string;
  webSearch: boolean; jobBudget: string; dayBudget: string; projectBudget: string;
  maxRequests: number; maxSearches: number; outputTokens: number;
};
export type ProviderStatus = {
  settings: Settings; allowedModels: string[];
  researchReserve?: Record<string, number>;
  modelCatalog: Record<string, { purpose: string; input: string; output: string; efforts: string[]; webSearch: boolean }>;
  openai: { configured: boolean; masked: string | null; connected: boolean; fromEnvironment: boolean;
    checkedAt?: string; verifiedModel?: string; availableModels?: string[]; error?: string | null };
  codex: { lastSeen: string | null; tools?: number; jobs: Record<string, number>; completed: { id: string; query: { topic: string } } | null };
};
type Usage = { estimated: number; reserved: number; recent: { id: string; phase: string; model: string;
  status: string; searches: number | null; estimated: number | null; reserved: number }[] };

const setup = "codex mcp add ventureradar -- cmd.exe /d /c \"<путь к проекту>/MCP.cmd\"";
export const codexTask = (id: string) => `Проведи исследование VentureRadar ${id}. Получи задание через MCP, найди первоисточники и отправь результат через submit_research_result.`;
const dollars = (value: number) => `$${Number(value).toFixed(4)}`;

export function ProviderSettings() {
  const { mode, guest } = useWorkspace();
  const [status, setStatus] = useState<ProviderStatus>();
  const [draft, setDraft] = useState<Settings>();
  const [usage, setUsage] = useState<Usage>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [codexError, setCodexError] = useState("");

  useEffect(() => {
    if (mode !== "live") return;
    void liveRequest<ProviderStatus>("settings/providers").then(data => {
      setStatus(data);
      setDraft(data.settings);
    }).catch(error => setError(error.message));
    void liveRequest<Usage>("settings/providers/usage").then(setUsage).catch(error => setError(error.message));
  }, [mode]);

  const set = <K extends keyof Settings>(name: K, value: Settings[K]) => setDraft(current => current && ({ ...current, [name]: value }));
  async function submit(endpoint: string, value: unknown, success: string) {
    setBusy(true);
    setError("");
    try {
      const updated = await liveRequest<ProviderStatus>(endpoint, value);
      setStatus(updated);
      if (endpoint === "settings/providers") setDraft(updated.settings);
      if (endpoint === "settings/providers/key") setKey("");
      if (!updated.openai.error || endpoint !== "settings/providers/check") toast.success(success);
      setUsage(await liveRequest<Usage>("settings/providers/usage"));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Проверьте доступность VentureRadar.");
    } finally { setBusy(false); }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success("Скопировано"); }
    catch { toast.error("Скопируйте команду из поля"); }
  }

  async function connectCodex() {
    setDownloading(true);
    setCodexError("");
    try {
      const response = await fetch("/api/live/codex/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error("Не удалось подготовить проект Codex. Попробуйте ещё раз.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "VentureRadar-Codex.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setCodexError(error instanceof Error ? error.message : "Не удалось скачать проект Codex.");
    } finally {
      setDownloading(false);
    }
  }

  if (mode === "demo") return <section className="panel settings-panel"><PanelHeader title="AI-провайдеры" description="Для подключения провайдера перейдите в режим LIVE." /></section>;
  if (!status || !draft) return <p role="status">{error || "Загружаем настройки…"}</p>;

  const connection = status.openai;
  return <div className="page-stack">
    <section className="panel settings-panel">
      <PanelHeader title="OpenAI" description="Responses API и поиск по открытым источникам. Расходы учитываются в долларах США." />
      <div className="panel-pad form-stack">
        <p className={connection.connected ? "positive" : "muted"} role="status">{connection.connected ? "Подключено" : connection.configured ? "Требуется проверка" : "Ключ не добавлен"}{connection.masked && ` · ${connection.masked}`}{connection.fromEnvironment && " · серверная переменная"}</p>
        {connection.checkedAt && <small>Последняя проверка · {new Date(connection.checkedAt).toLocaleString("ru-RU")}</small>}
        {connection.availableModels?.length ? <small>Доступны · {connection.availableModels.join(", ")}</small> : null}
        {(error || connection.error) && <p className="callout error" role="alert">{error || connection.error}</p>}
        {guest && <p className="callout">Ключ хранится в зашифрованном виде и привязан к этому браузеру. Исследования OpenAI используют ваш ключ и лимиты.</p>}
        <form className="form-stack" onSubmit={event => { event.preventDefault(); void submit("settings/providers/key", { key }, "Ключ сохранён"); }}>
          <label className="field"><span>API-ключ OpenAI</span><input type="password" autoComplete="off" spellCheck={false} value={key} maxLength={515} onChange={event => setKey(event.target.value)} /></label>
          <div className="actions">
            <button type="submit" className="button primary" disabled={!key.trim() || busy}><KeyRound size={16} />{connection.configured ? "Заменить ключ" : "Сохранить ключ"}</button>
            <button type="button" className="button" disabled={!connection.configured || busy} onClick={() => void submit("settings/providers/check", {}, "Подключение подтверждено")}>Проверить подключение</button>
            <button type="button" className="button" disabled={!connection.configured || connection.fromEnvironment || busy} onClick={() => void submit("settings/providers/key", { key: null }, "Ключ удалён")}><Trash2 size={16} />Удалить ключ</button>
          </div>
          <small className="muted">Проверка запрашивает список доступных моделей без генерации.</small>
        </form>
        <form className="form-stack" onSubmit={event => { event.preventDefault(); void submit("settings/providers", draft, "Настройки сохранены"); }}>
          <div className="field-grid">
            <label className="field"><span>Провайдер по умолчанию</span><select value={draft.defaultProvider} onChange={event => set("defaultProvider", event.target.value as ResearchProvider)}><option value="codex-mcp">Codex MCP</option><option value="openai">OpenAI</option></select></label>
            <label className="field"><span>Основная модель</span><select value={draft.primaryModel} onChange={event => set("primaryModel", event.target.value)}>{status.allowedModels.map(model => <option key={model}>{model}</option>)}</select></label>
            <label className="field"><span>Экономичная модель</span><select value={draft.economyModel} onChange={event => set("economyModel", event.target.value)}>{status.allowedModels.map(model => <option key={model}>{model}</option>)}</select></label>
            <label className="field"><span>Модель углублённого анализа</span><select value={draft.deepModel ?? ""} onChange={event => set("deepModel", event.target.value || null)}><option value="">Основная модель</option>{status.allowedModels.map(model => <option key={model}>{model}</option>)}</select></label>
            <label className="field"><span>Уровень рассуждений</span><select value={draft.effort} onChange={event => set("effort", event.target.value)}><option value="low">Низкий</option><option value="medium">Средний</option><option value="high">Высокий</option></select></label>
            {([["jobBudget", "Бюджет исследования", 500], ["dayBudget", "Дневной бюджет", 5000], ["projectBudget", "Общий бюджет проекта", 10000]] as const).map(([field, label, max]) =>
              <label className="field" key={field}><span>{label}, USD</span><input type="number" step="0.0001" min="0" max={max} required value={draft[field]} onChange={event => set(field, event.target.value)} /></label>)}
            {([["maxRequests", "Запросов на исследование", 1, 40], ["maxSearches", "Поисковых вызовов", 1, 32], ["outputTokens", "Выходных токенов на запрос", 500, 8000]] as const).map(([field, label, min, max]) =>
              <label className="field" key={field}><span>{label}</span><input type="number" min={min} max={max} required value={draft[field]} onChange={event => set(field, Number(event.target.value))} /></label>)}
          </div>
          <label className="check-line"><input type="checkbox" checked={draft.webSearch} onChange={event => set("webSearch", event.target.checked)} />Разрешить Web Search</label>
          {status.researchReserve?.[status.settings.primaryModel] != null && <small className="muted">Ориентир резерва одного вызова по сохранённым настройкам · {dollars(status.researchReserve[status.settings.primaryModel])}</small>}
          <div><button className="button primary" disabled={busy}><Save size={16} />Сохранить настройки провайдеров</button></div>
        </form>
        <details><summary>Стоимость и доступность моделей</summary>
          <dl className="facts">{status.allowedModels.map(model => {
            const info = status.modelCatalog?.[model];
            const available = !connection.availableModels ? "Проверьте подключение" :
              connection.availableModels.includes(model) ? "Доступна проекту" : "Проекту недоступна";
            return <div key={model}><dt>{model} · {available}</dt><dd>{info?.purpose}
              {info && <> · ${info.input} вход / ${info.output} выход за 1 млн токенов · {info.efforts.join(", ")}{info.webSearch && " · Web Search"}</>}
              {status.researchReserve?.[model] != null && <> · резерв {dollars(status.researchReserve[model])}</>}
            </dd></div>;
          })}</dl>
        </details>
      </div>
    </section>
    <section className="panel settings-panel">
      <PanelHeader title="Codex MCP" description={guest ? "Готовый проект для приложения Codex с доступом к вашим исследованиям." : "Подключите авторизованный Codex к локальному серверу и передайте ему команду из карточки исследования."} />
      <div className="panel-pad form-stack">
        <p role="status">{status.codex.lastSeen ? `Последнее взаимодействие · ${new Date(status.codex.lastSeen).toLocaleString("ru-RU")}` : "Ожидает подключения Codex"}</p>
        <p>Ожидают {status.codex.jobs.queued ?? 0} · В работе {status.codex.jobs.running ?? 0}{status.codex.tools && ` · Инструментов ${status.codex.tools}`}</p>
        {status.codex.completed && <a className="text-link" href={`/history?job=${status.codex.completed.id}`}>Последнее исследование · {status.codex.completed.query.topic}</a>}
        {!guest && <label className="field"><span>Подключение в Codex CLI</span><textarea rows={3} readOnly value={setup} /></label>}
        {guest && <small className="muted">Распакуйте архив, откройте папку в Codex и подтвердите доверие к проекту. Повторное скачивание заменяет предыдущий доступ.</small>}
        {codexError && <p className="callout error" role="alert">{codexError}</p>}
        <div className="actions">
          {guest ? <button type="button" className="button primary" disabled={downloading} onClick={() => void connectCodex()}><Download size={16} />{downloading ? "Готовим проект…" : "Подключить Codex"}</button>
            : <button type="button" className="button" onClick={() => void copy(setup)}><Copy size={16} />Копировать команду</button>}
          <button type="button" className="button" onClick={() => {
            setCodexError("");
            void liveRequest<ProviderStatus>("settings/providers").then(setStatus).catch(error => setCodexError(error.message));
          }}>Обновить статус</button></div>
      </div>
    </section>
    {usage && <section className="panel settings-panel">
      <PanelHeader title="История расходов" description="Стоимость рассчитана по usage OpenAI. Суммы счёта провайдера доступны в его кабинете." />
      <div className="panel-pad form-stack">
        <p>Расчётная сумма {dollars(usage.estimated)} · В резерве {dollars(usage.reserved)}</p>
        {Number(usage.estimated) + Number(usage.reserved) >= Number(draft.projectBudget) * .8 && <p className="callout" role="status">Израсходовано или зарезервировано не менее 80% бюджета проекта.</p>}
        {usage.recent.length ? <dl className="facts">{usage.recent.map(item => <div key={item.id}><dt>{item.model} · {item.phase === "research" ? "Исследование" : "Проверка подключения"}</dt><dd>{item.estimated == null ? `Резерв ${dollars(item.reserved)}` : dollars(item.estimated)} · Поиск {item.searches ?? "—"}</dd></div>)}</dl> : <p className="muted">История пока пуста.</p>}
      </div>
    </section>}
  </div>;
}
