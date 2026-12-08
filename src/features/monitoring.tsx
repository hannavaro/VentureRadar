"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Empty, PageHeader, PanelHeader } from "@/components/ui";
import { defaultResearch } from "@/data/demo";
import { liveRequest } from "@/data/live-client";
import { industries, type ResearchInput } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";
import type { ProviderStatus } from "./providers";

type Schedule = {
  id: string; enabled: boolean; nextRun: string; lastJob: string | null;
  query: ResearchInput; provider: "codex-mcp" | "openai"; frequency: "daily" | "weekly";
};
type Notice = { id: string; kind: string; text: string; created: string; jobId: string | null; modelId: string | null; read: boolean };
const localDate = (time: string) => new Date(time).toLocaleString("ru-RU");

export function MonitoringPage() {
  const { mode, models, guest } = useWorkspace();
  const [schedules, setSchedules] = useState<Schedule[]>();
  const [status, setStatus] = useState<ProviderStatus>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [provider, setProvider] = useState<"codex-mcp" | "openai">("codex-mcp");
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    if (mode !== "live") return;
    const refresh = () => liveRequest<Schedule[]>("monitor/schedules").then(setSchedules).catch(err => setError(err.message));
    void refresh();
    void liveRequest<ProviderStatus>("settings/providers").then(setStatus).catch(() => undefined);
    const interval = window.setInterval(refresh, 8000);
    return () => window.clearInterval(interval);
  }, [mode]);

  return <div className="page-stack"><PageHeader title="Мониторинг рынка" description="Регулярные исследования отрасли или перепроверка выбранного досье." />
    {mode === "demo" ? <Empty title="Доступно в LIVE" message="Расписание создаёт задания для реального исследования." /> : <div className="split-layout">
      <section className="panel"><PanelHeader title="Новое расписание" />
        <form className="panel-pad form-stack" onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const start = new Date(String(data.get("start")));
          if (!Number.isFinite(start.getTime())) { setError("Укажите дату и время первого запуска."); return; }
          setSaving(true);
          setError("");
          try {
            setSchedules(await liveRequest<Schedule[]>("monitor/schedules", {
              query: { ...defaultResearch, topic: data.get("topic"), industry: data.get("industry"), market: data.get("market"),
                excludeCis: true, limit: 3, jurisdiction: "Россия" },
              start: start.toISOString(), targetId: data.get("target") || null, frequency: data.get("frequency"),
              provider, model: data.get("model") || null, paidApproved: approved,
            }));
            form.reset();
            setProvider("codex-mcp");
            setApproved(false);
          } catch (failure) { setError(failure instanceof Error ? failure.message : "Расписание не сохранено."); }
          finally { setSaving(false); }
        }}>
          <label className="field"><span>Тема</span><input name="topic" placeholder="Например, закупки для малого бизнеса" required minLength={3} maxLength={120} /></label>
          <label className="field"><span>Досье для повторной проверки</span><select name="target"><option value="">Поиск новых компаний</option>{models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
          <div className="field-grid">
            <label className="field"><span>Отрасль</span><select name="industry"><option value="">Все отрасли</option>{industries.map(item => <option key={item}>{item}</option>)}</select></label>
            <label className="field"><span>Рынок</span><input name="market" maxLength={80} placeholder="Все зарубежные рынки" /></label>
            <label className="field"><span>Повтор</span><select name="frequency"><option value="daily">Ежедневно</option><option value="weekly">Еженедельно</option></select></label>
            <label className="field"><span>Первый запуск</span><input name="start" type="datetime-local" required /></label>
          </div>
          <label className="field"><span>AI-провайдер</span><select value={provider} onChange={event => {
            setProvider(event.target.value as typeof provider);
            setApproved(false);
          }}><option value="codex-mcp">Codex MCP</option><option value="openai">OpenAI</option></select></label>
          {provider === "openai" ? <><label className="field"><span>Модель для расписания</span><select name="model" defaultValue="" required>
            <option value="" disabled>Выберите модель</option>{status?.openai.availableModels?.map(model => <option key={model}>{model}</option>)}
          </select></label><label className="check-line"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />
            Подтверждаю платные вызовы по расписанию в пределах лимита</label></> : <p className="muted">Codex выполняет задание после подключения авторизованного клиента.</p>}
          {error && <p role="alert" className="callout error">{error}</p>}
          {guest && <p className="callout">В гостевой копии расписание доступно для просмотра. Включить автоматический поиск можно локально.</p>}
          <div><button className="button primary" disabled={guest || saving || (provider === "openai" && !approved)}>Сохранить расписание</button></div>
        </form></section>
      <section className="panel"><PanelHeader title="Расписания" actions={<Link className="text-link" href="/notifications">Уведомления</Link>} />
        {!schedules ? <p className="panel-pad" role="status">Загружаем расписания…</p> : schedules.length === 0 ?
          <Empty title="Расписаний пока нет" message="Выберите тему и время первого запуска." /> :
          <ul className="panel-pad form-stack">{schedules.map(item => <li className="form-stack" key={item.id}>
            <strong>{item.query.topic}</strong><small>{item.provider === "openai" ? "OpenAI" : "Codex MCP"} · {item.frequency === "daily" ? "Ежедневно" : "Еженедельно"}</small>
            <p>{item.enabled ? `Следующий запуск · ${localDate(item.nextRun)}` : "Отключено"}</p>
            <div className="actions">{item.lastJob && <Link className="text-link" href={`/history?job=${item.lastJob}`}>Последнее задание</Link>}
              <button type="button" className="button small" disabled={guest} onClick={() => void liveRequest<Schedule[]>(`monitor/schedules/${item.id}`, { enabled: !item.enabled }).then(setSchedules).catch(err => setError(err.message))}>
                {item.enabled ? "Приостановить" : "Включить"}
              </button></div>
          </li>)}</ul>}
      </section>
    </div>}
  </div>;
}

export function NotificationsPage() {
  const { mode } = useWorkspace();
  const [items, setItems] = useState<Notice[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (mode !== "live") return;
    const refresh = () => liveRequest<Notice[]>("monitor/notifications").then(setItems).catch(err => setError(err.message));
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => window.clearInterval(timer);
  }, [mode]);
  function mark(ids: string[]) {
    void liveRequest<Notice[]>("monitor/notifications", { ids }).then(setItems).catch(err => setError(err.message));
  }
  const unread = items?.filter(item => !item.read).map(item => item.id) ?? [];
  return <div className="page-stack"><PageHeader title="Уведомления" description="События исследований, расписаний и расходов." />
    {mode === "demo" ? <Empty title="Доступно в LIVE" message="Здесь появятся события реальных исследований." /> : <section className="panel">
      <PanelHeader title={`Непрочитанные · ${unread.length}`} actions={unread.length > 0 && <button className="button small" onClick={() => mark(unread)}>Прочитать все</button>} />
      {error && <p role="alert" className="panel-pad error-text">{error}</p>}
      {!items ? <p className="panel-pad" role="status">Загружаем уведомления…</p> : items.length === 0 ?
        <Empty title="Уведомлений пока нет" message="События появятся после запуска исследований или расписания." /> :
        <ul className="panel-pad form-stack">{items.map(item => <li className="form-stack" key={item.id}><strong>{item.text}</strong>
          <small>{localDate(item.created)} · {item.read ? "Прочитано" : "Новое"}</small>
          <div className="actions">{item.modelId ? <Link className="text-link" href={`/models/${item.modelId}`}>Карточка</Link> :
            item.jobId && <Link className="text-link" href={`/history?job=${item.jobId}`}>Исследование</Link>}
            {!item.read && <button className="button small" onClick={() => mark([item.id])}>Прочитано</button>}</div>
        </li>)}</ul>}
    </section>}
  </div>;
}
