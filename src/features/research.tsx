"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Check, Circle, FlaskConical, Pause, Play, Radar as RadarIcon, RotateCcw, Square, TriangleAlert } from "lucide-react";
import { Empty, JobBadge, ModelMark, PageHeader, PanelHeader, TextLink } from "@/components/ui";
import { defaultResearch } from "@/data/demo";
import { classify, dateLabel } from "@/domain/calculations";
import { industries, markets, monetizations, researchLabels, researchSchema, researchSteps, searchLabels, type Job, type ResearchInput } from "@/domain/schema";
import { isActive, jobProgress } from "@/domain/research";
import { useWorkspace } from "@/state/workspace";
import { liveRequest } from "@/data/live-client";
import { codexTask, type ProviderStatus, type ResearchProvider } from "./providers";
import { toast } from "sonner";

function ResearchForm({ topic, initialMode }: { topic: string; initialMode: ResearchInput["mode"] }) {
  const { state, createJob, mode, guest } = useWorkspace();
  const live = mode === "live";
  const router = useRouter();
  const [values, setValues] = useState<ResearchInput>({ ...defaultResearch, topic, mode: initialMode, excludeCis: live || state.profile.excludeCis, strict: live ? false : state.profile.strict, ...(live ? { limit: 3, jurisdiction: "Россия" } : {}) });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState<ProviderStatus>();
  const [selectedProvider, setSelectedProvider] = useState<ResearchProvider>();
  const [model, setModel] = useState("");
  const [expensiveConsent, setExpensiveConsent] = useState(false);
  const provider = selectedProvider ?? providers?.settings.defaultProvider ?? (guest ? "openai" : "codex-mcp");
  const needsOpenAI = guest && provider === "openai" && !providers?.openai.connected;
  const effective = model || (values.mode === "deep" ? providers?.settings.deepModel : undefined) || providers?.settings.primaryModel || "gpt-6.2-sol";
  const expensive = live && provider === "openai" && effective === "gpt-6.2-astra";
  const reserve = providers?.researchReserve?.[effective];
  useEffect(() => {
    if (live) void liveRequest<ProviderStatus>("settings/providers").then(setProviders).catch(() => undefined);
  }, [live]);
  const set = <Key extends keyof ResearchInput>(key: Key, value: ResearchInput[Key]) => setValues(current => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (expensive && !expensiveConsent)) return;
    const parsed = researchSchema.safeParse(values.mode === "deep" ? values : { ...values, audience: "", monetization: "", maxBudget: 0, minScore: 0 });
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0]), issue.path[0] === "topic" ? "Введите тему длиной от 3 до 120 символов." : "Проверьте указанное значение."])));
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const id = await createJob(parsed.data, undefined, undefined, live ? provider : undefined, model || undefined,
        expensive && expensiveConsent);
      setExpensiveConsent(false);
      if (id) router.push(`/radar?job=${id}`, { scroll: false });
    } finally { setBusy(false); }
  }

  return <section className="panel research-form">
    <PanelHeader title="Параметры исследования" description={live ? "Радар ищет зарубежные аналоги в открытых источниках и сохраняет доказательства." : "Тема ищется по 36 карточкам учебного каталога. Уточните отбор при необходимости."} />
    <form className="form-stack panel-pad" onSubmit={submit} noValidate>
      <label className="field"><span>Тема исследования</span><input aria-invalid={Boolean(errors.topic)} aria-describedby={errors.topic ? "topic-error" : undefined} value={values.topic} onChange={event => set("topic", event.target.value)} placeholder="Например, автоматизация закупок" maxLength={120} />{errors.topic && <small id="topic-error" role="alert" className="error-text">{errors.topic}</small>}</label>
      {live && <div className="field-grid"><label className="field"><span>AI-провайдер</span><select value={provider} onChange={event => { setSelectedProvider(event.target.value as ResearchProvider); setExpensiveConsent(false); }}><option value="codex-mcp">Codex MCP</option><option value="openai">OpenAI</option></select></label>
        {provider === "openai" && <label className="field"><span>Модель OpenAI</span><select value={model} onChange={event => { setModel(event.target.value); setExpensiveConsent(false); }}><option value="">По настройкам · {effective}</option>{providers?.allowedModels.map(value => {
          const unavailable = providers.openai.availableModels && !providers.openai.availableModels.includes(value);
          return <option key={value} value={value} disabled={unavailable}>{value}{unavailable ? " · недоступна проекту" : value === providers.settings.economyModel ? " · экономичная" : ""}</option>;
        })}</select></label>}
        {provider === "openai" && !providers?.openai.connected && <TextLink href="/settings?tab=models">Подключить OpenAI</TextLink>}</div>}
      <fieldset className="form-stack"><legend>Режим поиска</legend><div className="mode-options">{([ ["quick", "Быстрый поиск", "Тема и базовые фильтры"], ["deep", "Расширенное исследование", "Дополнительные критерии и пороги"] ] as const).map(([id, name, description]) => <label key={id} className="mode-option" data-selected={values.mode === id}><input type="radio" name="mode" value={id} checked={values.mode === id} onChange={() => set("mode", id)} /><span><b>{name}</b><small>{description}</small></span></label>)}</div></fieldset>
      <div className="field-grid">
        <label className="field"><span>Отрасль</span><select value={values.industry} onChange={event => set("industry", event.target.value as ResearchInput["industry"])}><option value="">Все отрасли</option>{industries.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="field"><span>География поиска</span>{live ? <><input list="research-markets" value={values.market} onChange={event => set("market", event.target.value)} placeholder="Все страны" maxLength={80} /><datalist id="research-markets">{markets.filter(item => item !== "Казахстан").map(item => <option key={item} value={item} />)}</datalist></> : <select value={values.market} onChange={event => { const selected = event.target.value; set("market", selected); if (selected === "Казахстан") set("excludeCis", false); }}><option value="">Все страны</option>{markets.map(item => <option key={item}>{item}</option>)}</select>}</label>
        <label className="check-line"><input type="checkbox" checked={values.excludeCis} disabled={live} onChange={event => { set("excludeCis", event.target.checked); if (event.target.checked && values.market === "Казахстан") set("market", ""); }} />Исключить страны СНГ</label>
        <label className="check-line"><input type="checkbox" checked={values.strict} onChange={event => set("strict", event.target.checked)} />Только прошедшие обязательный отбор</label>
      </div>
      {values.mode === "deep" && <div className="field-grid">
        <label className="field"><span>Тип клиента</span><select value={values.audience} onChange={event => set("audience", event.target.value as ResearchInput["audience"])}><option value="">Любой</option><option>B2B</option><option>B2C</option></select></label>
        <label className="field"><span>Монетизация</span><select value={values.monetization} onChange={event => set("monetization", event.target.value as ResearchInput["monetization"])}><option value="">Любая</option>{monetizations.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="field"><span>Бюджет до, USD</span><input type="number" min="0" max="1000000" value={values.maxBudget || ""} placeholder="Без ограничения" onChange={event => set("maxBudget", Number(event.target.value))} aria-invalid={Boolean(errors.maxBudget)} />{errors.maxBudget && <small className="error-text">{errors.maxBudget}</small>}</label>
        <label className="field"><span>Venture Score от</span><input type="number" min="0" max="100" value={values.minScore} onChange={event => set("minScore", Number(event.target.value))} aria-invalid={Boolean(errors.minScore)} />{errors.minScore && <small className="error-text">{errors.minScore}</small>}</label>
      </div>}
      <div className="field-grid"><label className="field"><span>Максимум результатов</span><input type="number" min="1" max="36" value={values.limit || ""} onChange={event => set("limit", Number(event.target.value))} aria-invalid={Boolean(errors.limit)} />{errors.limit && <small className="error-text">Введите число от 1 до 36.</small>}</label>{live ? <label className="field"><span>Юрисдикция для запуска</span><input value={values.jurisdiction ?? ""} onChange={event => set("jurisdiction", event.target.value)} maxLength={100} /></label> : <label className="field"><span>Демо-сценарий</span><select value={values.scenario} onChange={event => set("scenario", event.target.value as ResearchInput["scenario"])}><option value="standard">Обычное выполнение</option><option value="error">Сбой сбора источников</option></select></label>}</div>
      {expensive && <label className="check-line"><input type="checkbox" checked={expensiveConsent} onChange={event => setExpensiveConsent(event.target.checked)} />
        Подтверждаю запуск GPT-6.2 Astra{reserve != null && ` с ориентиром резерва $${Number(reserve).toFixed(3)}`}.
      </label>}
      <div className="actions"><button className="button primary" type="submit" disabled={needsOpenAI || busy || (expensive && !expensiveConsent)}><Play size={16} />{busy ? "Отправляем запрос…" : "Запустить исследование"}</button><TextLink href="/settings?tab=criteria">Настроить критерии</TextLink></div>
    </form>
  </section>;
}

export function JobDetail({ job, section }: { job: Job; section: "radar" | "history" }) {
  const { models, now, changeJob, createJob, guest } = useWorkspace();
  const router = useRouter();
  const done = job.progress?.step ?? jobProgress(job, now);
  const finished = job.status === "complete" || job.status === "review";
  const selected = job.resultIds.map(id => models.find(model => model.id === id)).filter(model => model !== undefined);
  const retry = async () => {
    if (job.provider === "legacy-local") {
      router.push("/radar?new=1");
      return;
    }
    const id = await createJob({ ...job.query, scenario: "standard" }, job.targetModelId ?? undefined, undefined,
      job.provider === "openai" || job.provider === "codex-mcp" ? job.provider : undefined,
      job.provider === "openai" ? job.progress?.model : undefined);
    if (id) router.push(`/${section}?job=${id}`, { scroll: false });
  };
  const replay = async () => {
    const id = await createJob(job.query, job.targetModelId ?? undefined, undefined, undefined, undefined, false, job.id);
    if (id) router.push(`/${section}?job=${id}`, { scroll: false });
  };

  const providerName = { openai: "OpenAI", "codex-mcp": "Codex MCP", "legacy-local": "Архив LIVE", demo: "DEMO" };
  return <section className="panel job-detail" aria-label="Ход исследования"><PanelHeader title={job.query.topic} description={`${dateLabel(job.date)} · ${job.query.mode === "quick" ? "Быстрый поиск" : "Расширенное исследование"}${job.provider ? ` · ${providerName[job.provider]}` : ""}`} actions={<JobBadge status={job.status} />} />
    {job.provider === "codex-mcp" && job.status === "queued" && done === 0 && <div className="callout"><span>Ожидает подключения Codex</span><button type="button" className="button" onClick={() => void navigator.clipboard.writeText(codexTask(job.id)).then(() => toast.success("Команда скопирована")).catch(() => toast.error("Скопируйте идентификатор из адреса страницы"))}>Копировать команду для Codex</button></div>}
    <div className="panel-pad form-stack"><ol className="research-steps">{researchSteps.map((label, index) => {
      const active = job.status === "running" && index === done;
      return <li key={label} data-state={index < done ? "done" : active ? "active" : "pending"}><span className="step-icon">{index < done ? <Check size={14} /> : <Circle size={10} />}</span><span>{label}</span>{active && <small>В работе</small>}</li>;
    })}</ol>
    {job.progress && <div className="form-stack" aria-live="polite"><p>Найдено кандидатов · {job.progress.discovered}. Обработано · {job.progress.processed}.</p><p>Прошли · {job.progress.passed} · На проверке · {job.progress.review} · Отклонены · {job.progress.rejected} · Сбои · {job.progress.failed} · Повторы · {job.progress.duplicates}</p>{job.progress.companies.length > 0 && <details><summary>Обнаруженные компании</summary><ul>{job.progress.companies.map(company => <li key={company.profile_url}><a href={company.profile_url} target="_blank" rel="noreferrer">{company.company}</a> · {company.market} · {company.industry}</li>)}</ul></details>}{job.progress.errors.length > 0 && <details><summary>Журнал источников и обработки</summary><ul>{job.progress.errors.map((error, index) => <li key={`${error.company}-${index}`}>{error.company} · {error.code}{error.url && <> · <a href={error.url} target="_blank" rel="noreferrer">Источник</a></>}</li>)}</ul></details>}</div>}
    {job.progress?.evidence != null && <p>Проверяемых фрагментов · {job.progress.evidence}</p>}
    {job.progress?.providers && Object.keys(job.progress.providers).length > 0 && <details><summary>Провайдеры поиска</summary><ul>
      {Object.entries(job.progress.providers).map(([name, provider]) => <li key={name}>{name} · Запросов с выдачей {provider.successful}/{provider.attempts} · Ссылок {provider.links} · {searchLabels[provider.lastStatus] ?? provider.lastStatus}{provider.reason && ` · ${provider.reason}`}</li>)}
    </ul></details>}
    {isActive(job) || job.status === "paused" ? <div className="actions">{job.status === "paused" ? <button className="button primary" onClick={() => changeJob(job.id, "resume")}><Play size={15} />Продолжить</button> : <button className="button" onClick={() => changeJob(job.id, "pause")}><Pause size={15} />Приостановить</button>}<button className="button" onClick={() => changeJob(job.id, "cancel")}><Square size={14} />Отменить</button></div> : null}
    {job.error && <div className="callout error" role="alert"><TriangleAlert size={16} />{job.error}</div>}
    {!guest && job.canReplay && <div><button className="button" onClick={replay}><RotateCcw size={15} />Повторить проверку сохранённого ответа</button></div>}
    {!guest && (job.status === "error" || job.status === "cancelled") && <div><button className="button" onClick={retry}><RotateCcw size={15} />Повторить исследование</button></div>}
    {(finished || (job.origin === "live" && selected.length > 0)) && <div className="job-results"><h3>Результаты · {job.found}</h3>{selected.length ? selected.map(model => <Link className="model-link" href={`/models/${model.id}`} key={model.id}><ModelMark model={model} /><span><b>{model.name}</b><small>{model.analog} · {model.market}</small></span><ArrowRight size={15} className="at-end" /></Link>) : <Empty title="Совпадений нет" message="Измените тему или смягчите фильтры и запустите исследование ещё раз." action={<Link className="button" href="/radar?new=1">Новое исследование</Link>} />}</div>}
    </div>
  </section>;
}

export function RadarPage() {
  const search = useSearchParams();
  const { state, ready, mode } = useWorkspace();
  const jobId = search.get("job");
  const job = state.jobs.find(item => item.id === jobId);
  return <div className="page-stack"><PageHeader title="Радар" description="Настройте поиск и проследите, как бизнес-модели проходят проверку." actions={<TextLink href="/history">История исследований</TextLink>} />
    <div className="callout">{mode === "live" ? <><RadarIcon size={17} /><span>LIVE · Исследования через OpenAI или Codex MCP. Гипотезы без достаточных доказательств остаются на проверке.</span></> : <><FlaskConical size={17} /><span>Демонстрационный режим. Результаты берутся из учебного каталога, запросы в интернет не отправляются.</span></>}</div>
    <div className="split-layout">{ready ? <ResearchForm key={search.get("topic") ?? ""} topic={search.get("topic") ?? ""} initialMode={state.profile.researchMode} /> : <div className="app-loading" role="status">Загружаем настройки исследования…</div>}
      {job ? <JobDetail job={job} section="radar" /> : <section className="panel"><PanelHeader title="Этапы исследования" description="Прогресс появится сразу после запуска." /><div className="panel-pad"><ol className="research-steps">{researchSteps.map(label => <li key={label}><span className="step-icon"><Circle size={10} /></span>{label}</li>)}</ol>{jobId && ready && <p className="error-text">Исследование не найдено в этом браузере.</p>}</div></section>}
    </div></div>;
}

export function HistoryPage() {
  const search = useSearchParams();
  const { models, state, ready } = useWorkspace();
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const jobId = search.get("job");
  const job = state.jobs.find(item => item.id === jobId);
  const jobs = state.jobs.filter(item => (!status || item.status === status) && item.query.topic.toLowerCase().includes(query.toLowerCase().trim()));
  return <div className="page-stack"><PageHeader title="История исследований" description="Откройте результаты, изучите ошибки и возобновите работу с гипотезами." actions={<Link className="button primary" href="/radar?new=1"><RadarIcon size={16} />Новое исследование</Link>} />
    <div className={job ? "split-layout" : undefined}><section className="panel"><div className="catalog-toolbar"><input type="search" aria-label="Поиск исследований" placeholder="Поиск по теме" value={query} onChange={event => setQuery(event.target.value)} /><select aria-label="Статус исследования" value={status} onChange={event => setStatus(event.target.value)}><option value="">Все статусы</option>{Object.entries(researchLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></div>
      {jobs.length ? <div className="activity-list">{jobs.map(item => {
        const completed = item.status === "complete" || item.status === "review";
        const passed = models.filter(model => item.resultIds.includes(model.id) && classify(model.checks) === "passed").length;
        return <Link key={item.id} className="activity-row history-row" aria-current={job?.id === item.id ? "page" : undefined} href={`/history?job=${item.id}`}><span className="activity-icon"><RadarIcon size={17} /></span><span className="activity-name"><b>{item.query.topic}</b><small>{dateLabel(item.date)}{item.error ? ` · ${item.error}` : completed ? ` · Обработано: ${item.found} · Прошли: ${passed}` : ""}</small></span><JobBadge status={item.status} /><ArrowRight size={14} className="activity-arrow" /></Link>;
      })}</div> : <Empty title="Исследования не найдены" message="Попробуйте изменить поисковый запрос или статус." action={<button className="button" onClick={() => { setQuery(""); setStatus(""); }}>Сбросить фильтры</button>} />}
    </section>{job && <JobDetail job={job} section="history" />}</div>{jobId && !job && ready && <p className="callout warning">Исследование не найдено в этом браузере.</p>}</div>;
}
