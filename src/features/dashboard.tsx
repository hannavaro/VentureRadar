"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronRight, PanelRightOpen, Plus, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { ModelPreview } from "@/components/model-preview";
import { VentureScore } from "@/components/venture-score";
import { Confidence, Empty, JobBadge } from "@/components/ui";
import { budgetLabel, budgetUpperBound, classify, dateLabel, durationLabel, finalScore, money, score, uniqueOpportunities } from "@/domain/calculations";
import type { Model, Weights } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";
import { OpportunityChart, periodChoices, periodFrom, selectPeriod } from "./opportunity-chart";

function PortfolioSummary({ models, weights }: { models: Model[]; weights: Weights }) {
  const passed = models.filter(model => classify(model.checks) === "passed");
  const promising = passed.filter(model => score(model, weights) >= 75).length;
  const pending = models.filter(model => classify(model.checks) === "review").length;
  const rejected = models.length - passed.length - pending;
  const segments = [
    { name: "Перспективные", value: promising, href: "/models?status=passed&min=75" },
    { name: "Остальные прошедшие", value: passed.length - promising, href: "/models?status=passed" },
    { name: "На проверке", value: pending, href: "/review" },
    { name: "Отклонены", value: rejected, href: "/rejected" },
  ];
  return <section className="portfolio-summary" aria-label="Сводка по моделям">
    <div className="portfolio-total"><span>Исследовано моделей</span><Link href="/models" aria-label={`Открыть каталог, ${models.length} моделей`}>{models.length}<ArrowUpRight size={21}/></Link><small>{new Set(models.map(model => model.market)).size} рынков в выборке</small></div>
    <section className="portfolio-distribution"><header><h2>Результаты отбора</h2><Link className="text-link" href="/models?status=passed">{passed.length} прошли отбор <ArrowRight size={15}/></Link></header>
      <div className="portfolio-segments" aria-hidden="true">{segments.map(({ name, value }, i) => <i key={name} data-segment={i} style={{ flex: value }}/>)}</div>
      <ul>{segments.map(({ name, value, href }, i) => <li key={name}><Link href={href}><span><i data-segment={i}/>{name}</span><b>{value}</b></Link></li>)}</ul>
    </section>
  </section>;
}

function Ranking({ entries, weights, selected, onSelect, budget, ascending, onSort }: { entries: Model[]; weights: Weights; selected?: string; onSelect: (id: string) => void; budget: number; ascending: boolean; onSort: () => void }) {
  const [within, setWithin] = useState(false);
  const shown = entries.filter(model => !within || (budgetUpperBound(model) ?? Infinity) <= budget).slice(0, 5);
  return <section className="vr-ranking" aria-label="Рейтинг бизнес-моделей">
    <header className="vr-ranking-head"><div><h2>Приоритетные модели</h2><p>По Venture Score среди прошедших обязательный отбор.</p></div><div className="vr-ranking-actions"><button className="icon-button vr-rank-filter" type="button" title={`В бюджете до ${money(budget)}`} aria-label="Только в моём бюджете" aria-pressed={within} onClick={() => setWithin(value => !value)}><SlidersHorizontal size={17}/></button><Link className="text-link" href="/models?status=passed">В каталог <ArrowRight size={15}/></Link></div></header>
    {shown.length ? <table className="vr-rank-table priority-table"><thead><tr><th>Бизнес-модель</th><th aria-sort={ascending ? "ascending" : "descending"}><button type="button" className="text-link" onClick={onSort} title="Изменить порядок рейтинга">Venture Score</button></th><th>Бюджет</th><th className="vr-rank-time">До MVP</th><th className="vr-rank-confidence">Уверенность</th></tr></thead><tbody>
      {shown.map((model, index) => <tr key={model.id} data-selected={model.id === selected}>
        <td><button className="vr-rank-model" type="button" aria-pressed={model.id === selected} onClick={() => onSelect(model.id)}><span className="vr-rank-order" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span><span><b>{model.name}</b><small>{model.industry} · {model.market}</small></span><ChevronRight size={16} className="vr-row-chevron" aria-hidden="true"/></button></td>
        <td><VentureScore model={model} weights={weights}/></td><td className="numeric">{budgetLabel(model)}</td><td className="vr-rank-time numeric">{durationLabel(model)}</td><td className="vr-rank-confidence"><Confidence level={model.confidence}/></td>
      </tr>)}
    </tbody></table> : <Empty title="Модели не найдены" message={within ? "В выбранном бюджете пока нет моделей, прошедших отбор." : "Рейтинг появится, когда модели пройдут обязательные проверки."} action={within ? <button className="button" onClick={() => setWithin(false)}>Сбросить фильтр</button> : <Link className="button" href="/review">Открыть проверки</Link>}/>}
  </section>;
}

function MarketBreakdown({ models }: { models: Model[] }) {
  const [dimension, setDimension] = useState<"industry" | "market">("industry");
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model[dimension], (counts.get(model[dimension]) ?? 0) + 1);
  const buckets = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return <section className="overview-market">
    <header className="overview-subhead"><h2>Структура рынка</h2><div className="mini-tabs" role="group" aria-label="Разрез рынка"><button type="button" aria-pressed={dimension === "industry"} onClick={() => setDimension("industry")}>Отрасли</button><button type="button" aria-pressed={dimension === "market"} onClick={() => setDimension("market")}>География</button></div></header>
    <div className="market-profile">{buckets.map(([label, count]) => <Link key={label} href={`/models?${dimension}=${encodeURIComponent(label)}`}><span>{label}</span><span className="market-track" aria-hidden="true"><i style={{ width: `${count / buckets[0][1] * 100}%` }}/></span><b>{count}</b></Link>)}</div>
  </section>;
}

export function Dashboard() {
  const { models, state, ready, mode } = useWorkspace();
  const search = useSearchParams();
  const period = periodFrom(search.get("period"));
  const weights = state.profile.weights;
  const sample = uniqueOpportunities(selectPeriod(models, period));
  const [sortAscending, setSortAscending] = useState(mode === "live");
  const ranked = sample.filter(model => classify(model.checks) === "passed" && finalScore(model, weights) !== null).sort((a, b) => (sortAscending ? 1 : -1) * (score(a, weights) - score(b, weights)));
  const [selected, setSelected] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const active = sample.find(model => model.id === selected) ?? ranked[0] ?? sample[0];
  const recommended = sortAscending ? ranked.at(-1) : ranked[0];

  function choose(id: string) {
    setSelected(id);
    setInspectorOpen(true);
    if (window.matchMedia("(max-width: 760px)").matches) window.requestAnimationFrame(() => document.getElementById("model-preview")?.scrollIntoView({ block: "start" }));
  }
  function changePeriod(value: string) {
    const params = new URLSearchParams(location.search);
    if (value === "all") params.delete("period"); else params.set("period", value);
    history.pushState(null, "", `/${params.size ? `?${params}` : ""}`);
  }

  return <div className="owner-overview">
    <header className="overview-title"><div><h1>Радар возможностей</h1><p>Отбор бизнес-моделей с горизонтом первой оплаты до 90 дней.</p></div><div className="actions"><select aria-label="Период аналитики" value={period} onChange={event => changePeriod(event.target.value)}>{periodChoices.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select><Link href="/radar?new=1" className="button primary"><Plus size={18}/> Новое исследование</Link></div></header>
    {!ready ? <div className="app-loading" role="status">Загружаем данные исследования…</div> : <>
      <div className="overview-lead">
        <PortfolioSummary models={sample} weights={weights}/>
        <section className="overview-next"><div><ArrowDownRight size={17}/><h2>Рекомендованное действие</h2></div>
          <strong>{recommended?.name ?? "Проверить источники"}</strong>
          <p>{recommended ? `${recommended.reason}.` : "Уточните данные по моделям, которые ещё проходят проверку."}</p>
          <Link className="text-link" href={recommended ? `/models/${recommended.id}?tab=plan` : "/review"}>{recommended ? "К плану запуска" : "К списку проверок"} <ArrowUpRight size={15}/></Link>
        </section>
      </div>
      <div className="overview-workbench" data-inspector={Boolean(active && inspectorOpen)}>
        <Ranking entries={ranked} weights={weights} selected={active?.id} onSelect={choose} budget={state.profile.budget} ascending={sortAscending} onSort={() => setSortAscending(value => !value)}/>
        {active && inspectorOpen && <ModelPreview model={active} href={`/models/${active.id}`} onClose={() => setInspectorOpen(false)}/>}
        {!inspectorOpen && active && <button className="button small preview-restore" type="button" onClick={() => setInspectorOpen(true)}><PanelRightOpen size={16}/> Развернуть досье</button>}
        <OpportunityChart models={sample} weights={weights} budget={state.profile.budget} selected={active?.id ?? ""} onSelect={choose}/>
      </div>
      <div className="overview-lower">
        <section className="overview-history"><header className="overview-subhead"><h2>Последние исследования</h2><Link className="text-link" href="/history">Вся история <ArrowRight size={15}/></Link></header>
          {state.jobs.length ? <div>{state.jobs.slice(0, 3).map(job => <Link key={job.id} href={`/history?job=${job.id}`} className="overview-job"><div><b>{job.query.topic}</b><small>{job.error ?? dateLabel(job.date)}</small></div>{job.status === "error" && <TriangleAlert size={16} className="error-text" aria-hidden="true"/>}<JobBadge status={job.status}/><ArrowRight size={16}/></Link>)}</div> : <Empty title="История пока пуста" message="Запущенные исследования отобразятся здесь."/>}
        </section>
        <MarketBreakdown models={sample}/>
      </div>
    </>}
  </div>;
}
