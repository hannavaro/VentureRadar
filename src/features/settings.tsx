"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Database, FlaskConical, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { criteria, defaultWeights, scoreLabels, weightsSchema } from "@/domain/schema";
import { calculateFinance, finalScore, score } from "@/domain/calculations";
import { Empty, PageHeader, PanelHeader, Score, TextLink } from "@/components/ui";
import { useWorkspace, type Profile } from "@/state/workspace";
import { defaultFinance } from "./model-planning";
import { liveRequest } from "@/data/live-client";
import { ProviderSettings } from "./providers";

const tabs = { profile: "Профиль собственника", criteria: "Критерии отбора", score: "Venture Score", sources: "Источники", models: "AI-провайдеры", performance: "Производительность" };

function OwnerProfile() {
  const { state, update, mode } = useWorkspace();
  const [values, setValues] = useState(state.profile);
  const set = <Key extends keyof Profile>(key: Key, value: Profile[Key]) => setValues(current => ({ ...current, [key]: value }));
  useEffect(() => {
    if (mode !== "live") return;
    let active = true;
    void liveRequest<Partial<Profile>>("settings/owner").then(profile => {
      if (active) setValues(current => ({ ...current, ...profile }));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [mode]);
  async function save() {
    const profile = { budget: values.budget, team: values.team, skills: values.skills.trim(), launch: values.launch.trim(), search: values.search.trim(), industries: values.industries.trim(), monetization: values.monetization, risk: values.risk };
    try {
      if (mode === "live") await liveRequest("settings/owner", profile);
      update(current => ({ ...current, profile: { ...current.profile, ...profile } }));
      toast.success("Профиль сохранён");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Профиль не сохранён");
    }
  }
  return <section className="panel settings-panel"><PanelHeader title="Ресурсы и интересы" description={mode === "live" ? "Профиль хранится в VentureRadar и доступен подключённому Codex." : "Учебный профиль хранится в этом браузере."} />
    <form className="form-stack panel-pad" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="field-grid"><label className="field"><span>Доступный бюджет, USD</span><input type="number" min="0" max="1000000000" required value={values.budget} onChange={event => set("budget", Number(event.target.value))} /></label><label className="field"><span>Размер команды</span><input type="number" min="1" max="10000" required value={values.team} onChange={event => set("team", Number(event.target.value))} /></label>
        <label className="field"><span>Технические компетенции</span><input value={values.skills} maxLength={200} onChange={event => set("skills", event.target.value)} /></label><label className="field"><span>Предпочтительные отрасли</span><input value={values.industries} maxLength={200} onChange={event => set("industries", event.target.value)} /></label>
        <label className="field"><span>География поиска</span><input value={values.search} maxLength={200} onChange={event => set("search", event.target.value)} /></label><label className="field"><span>Целевые рынки запуска</span><input value={values.launch} maxLength={200} onChange={event => set("launch", event.target.value)} /></label>
        <label className="field"><span>Желаемая монетизация</span><select value={values.monetization} onChange={event => set("monetization", event.target.value)}>{["Подписка", "Подписка + использование", "Лицензия", "Комиссия", "Разовая оплата", "Любая"].map(item => <option key={item}>{item}</option>)}</select></label><label className="field"><span>Допустимый риск</span><select value={values.risk} onChange={event => set("risk", event.target.value)}>{["Низкий", "Умеренный", "Высокий"].map(item => <option key={item}>{item}</option>)}</select></label>
      </div><div><button className="button primary" type="submit"><Save size={16} />Сохранить профиль</button></div>
    </form></section>;
}

function CriteriaSettings() {
  const { state, update } = useWorkspace();
  const [name, setName] = useState("");
  const duplicate = state.profilePresets.some(item => item.name.toLowerCase() === name.trim().toLowerCase());
  return <div className="split-layout"><section className="panel"><PanelHeader title="Обязательный отбор" description="Эти условия применяются к каждой модели, включаемой в приоритетный рейтинг." /><ol className="settings-criteria">{criteria.map(item => <li key={item}>{item}</li>)}</ol></section>
    <section className="panel"><PanelHeader title="Профили исследования" description="Настройте начальные фильтры Радара и сохраните набор параметров." /><div className="panel-pad form-stack"><label className="check-line"><input type="checkbox" checked={state.profile.strict} onChange={event => update(current => ({ ...current, profile: { ...current.profile, strict: event.target.checked } }))} />Показывать только прошедшие обязательный отбор</label><label className="check-line"><input type="checkbox" checked={state.profile.excludeCis} onChange={event => update(current => ({ ...current, profile: { ...current.profile, excludeCis: event.target.checked } }))} />Исключать страны СНГ при поиске</label><label className="field"><span>Режим поиска по умолчанию</span><select value={state.profile.researchMode} onChange={event => update(current => ({ ...current, profile: { ...current.profile, researchMode: event.target.value === "deep" ? "deep" : "quick" } }))}><option value="quick">Быстрый поиск</option><option value="deep">Расширенное исследование</option></select></label>
    <form className="inline-form" onSubmit={event => { event.preventDefault(); if (!name.trim() || duplicate) return; update(current => ({ ...current, profilePresets: [...current.profilePresets, { name: name.trim(), profile: current.profile }] })); setName(""); toast.success("Профиль исследования сохранён"); }}><input aria-label="Название профиля исследования" placeholder="Название профиля" maxLength={60} value={name} onChange={event => setName(event.target.value)} /><button className="button" type="submit" disabled={!name.trim() || duplicate}>Сохранить набор</button></form>{duplicate && <small className="error-text">Это название уже используется.</small>}
    {state.profilePresets.map(item => <div className="preset-row" key={item.name}><b>{item.name}</b><button className="button small" onClick={() => { update(current => ({ ...current, profile: item.profile })); toast.success("Профиль исследования применён"); }}>Применить</button><button className="icon-button" aria-label={`Удалить профиль ${item.name}`} onClick={() => { update(current => ({ ...current, profilePresets: current.profilePresets.filter(value => value.name !== item.name) })); toast.success("Профиль удалён"); }}><Trash2 size={16} /></button></div>)}</div></section></div>;
}

function ScoreSettings() {
  const { state, models, update } = useWorkspace();
  const [draft, setDraft] = useState<number[]>(state.profile.weights);
  const aggregate = draft.reduce((total, value) => total + value, 0);
  const parsed = weightsSchema.safeParse(draft);
  const valid = aggregate === 100 && parsed.success;
  const preview = models.filter(model => finalScore(model, state.profile.weights) !== null).slice(0, 3);
  return <div className="split-layout"><section className="panel"><PanelHeader title="Веса Venture Score" description="Распределите 100% между шестью показателями." actions={<strong className={valid ? "positive numeric" : "error-text numeric"} aria-live="polite">{aggregate}%</strong>} /><form className="panel-pad form-stack" onSubmit={event => { event.preventDefault(); if (!valid) return; update(current => ({ ...current, profile: { ...current.profile, weights: parsed.data } })); toast.success("Веса сохранены, рейтинг пересчитан"); }}>
    {scoreLabels.map((label, index) => <label className="weight-row" key={label}><span>{label}</span><input type="number" min="0" max="100" value={draft[index]} onChange={event => setDraft(current => current.map((value, i) => index === i ? Math.min(100, Math.max(0, Math.trunc(Number(event.target.value)))) : value))} /><b>%</b></label>)}
    {!valid && <p className="error-text" role="status">Сумма весов должна составлять 100%.</p>}<div className="actions"><button className="button primary" type="submit" disabled={!valid}><Save size={16} />Сохранить веса</button><button className="button" type="button" onClick={() => setDraft(defaultWeights)}><RotateCcw size={15} />Стандартные веса</button></div>
  </form></section><section className="panel"><PanelHeader title="Предпросмотр рейтинга" description="Venture Score — экспертная шкала." />{preview.length ? <div className="panel-pad score-preview"><div className="preview-line preview-labels"><small>Бизнес-модель</small><small>Сейчас</small><small>Пересчёт</small></div>{preview.map(model => <Link className="preview-line" key={model.id} href={`/models/${model.id}`}><span>{model.name}</span><Score value={score(model, state.profile.weights)} />{valid ? <Score value={score(model, parsed.data)} /> : <small>—</small>}</Link>)}</div> : <Empty title="Моделей пока нет" message="Рейтинг появится, когда каталог будет загружен." />}</section></div>;
}

type PerformanceStatus = { drain: boolean; stage: number | null; jobs: Record<string, number> };

function PerformanceSettings() {
  const { mode } = useWorkspace();
  const [status, setStatus] = useState<PerformanceStatus>();
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (mode !== "live") return;
    const refresh = () => liveRequest<PerformanceStatus>("settings/performance").then(setStatus).catch(error => setFailure(error.message));
    void refresh();
    const timer = window.setInterval(refresh, 8000);
    return () => window.clearInterval(timer);
  }, [mode]);
  async function toggle() {
    try { setStatus(await liveRequest<PerformanceStatus>("settings/performance", { profile: "balanced", drain: !status?.drain })); }
    catch (error) { setFailure(error instanceof Error ? error.message : "Очередь недоступна."); }
  }
  return <section className="panel settings-panel"><PanelHeader title="Очередь исследований" />
    <div className="panel-pad form-stack">
      {failure && <p className="error-text" role="alert">{failure}</p>}
      {mode === "demo" ? <p>Очередь подключается в режиме LIVE.</p> : status ? <>
        <p>Активных {status.jobs.running ?? 0} · В очереди {status.jobs.queued ?? 0} · Пауза {status.jobs.paused ?? 0}</p>
        <div><button className="button" onClick={() => void toggle()}>{status.drain ? "Разрешить вычисления" : "Остановить новые вычисления"}</button></div>
      </> : <p role="status">Загружаем очередь…</p>}
    </div>
  </section>;
}

export function SettingsPage() {
  const search = useSearchParams();
  const { ready, state, mode } = useWorkspace();
  const rawTab = search.get("tab") ?? "profile";
  const tab = Object.hasOwn(tabs, rawTab) ? rawTab as keyof typeof tabs : "profile";
  const views = { profile: <OwnerProfile key={`${state.profile.search}-${state.profile.launch}`} />, criteria: <CriteriaSettings />, score: <ScoreSettings key={state.profile.weights.join("-")} />,
    sources: <section className="panel settings-panel"><PanelHeader title="Провайдеры данных" /><div className="panel-pad form-stack"><div className="callout"><Database size={16} />{mode === "live" ? "Провайдер находит ссылки, а VentureRadar проверяет и сохраняет доступные оригиналы." : "Подключён локальный учебный каталог VentureRadar."}</div><TextLink href="/sources">Открыть источники</TextLink></div></section>,
    models: <ProviderSettings />,
    performance: <PerformanceSettings />,
  };
  return <div className="page-stack"><PageHeader title="Настройки" description="Ресурсы, исследовательские профили и правила расчёта Venture Score." /><nav className="tabs" aria-label="Разделы настроек">{Object.entries(tabs).map(([id, label]) => <Link key={id} href={`/settings${id === "profile" ? "" : `?tab=${id}`}`} scroll={false} aria-current={tab === id ? "page" : undefined}>{label}</Link>)}</nav>{ready ? views[tab] : <div role="status" className="app-loading">Загружаем настройки…</div>}</div>;
}

export function HelpPage() {
  const example = useWorkspace().models[0];
  const steps = [ ["Запустите исследование", "Введите тему в Радаре и при необходимости уточните рынок и отрасль.", "/radar"], ["Проверьте основания оценки", "В карточке модели откройте критерии, изучите объяснения и исходные материалы.", "/models"], ["Сопоставьте варианты", "Выберите две–четыре модели и сравните бюджет, риски и срок до MVP.", "/compare"], ["Зафиксируйте следующий шаг", "Добавьте модель в проекты, запишите задачи и критерий успеха.", "/projects"] ];
  return <div className="page-stack"><PageHeader title="Помощь" description="Как пройти от темы исследования до первого клиентского пилота." /><section className="panel"><PanelHeader title="Первое исследование" /><div className="overview-points">{steps.map(([title, description, href]) => <div key={title}><h3>{title}</h3><p>{description}</p><TextLink href={href}>Открыть раздел</TextLink></div>)}</div></section><div className="split-layout"><section className="panel panel-pad form-stack"><h2>Горячие клавиши</h2><p><kbd>Ctrl K</kbd> или <kbd>⌘ K</kbd> — поиск и команды.</p><p><kbd>↑</kbd> <kbd>↓</kbd> — выбор результата, <kbd>Enter</kbd> — открыть, <kbd>Esc</kbd> — закрыть диалог.</p></section><section className="panel panel-pad form-stack"><h2>Что означает демо-режим</h2><p className="callout"><FlaskConical size={17} />Модели, аналоги, оценки и источники созданы для учебной проверки интерфейса.</p><p className="muted">Персональные настройки, статусы и заметки сохраняются в текущем браузере.</p>{example && <small>Пример расчёта выручки в базовом сценарии: ${calculateFinance(defaultFinance(example)).revenue.toLocaleString("ru-RU")} в месяц.</small>}</section></div></div>;
}
