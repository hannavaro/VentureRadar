"use client";

import { ScatterChart, TrendingUp } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { budgetLabel, budgetUpperBound, classify, dateLabel, finalScore, money, score } from "@/domain/calculations";
import type { Model, Weights } from "@/domain/schema";

const formatter = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
export const periodChoices = [{ id: "all", label: "Весь период" }, { id: "week", label: "7 дней" }, { id: "three", label: "3 дня" }] as const;
type Period = typeof periodChoices[number]["id"];
type PlotEntry = { model: Model; rating: number; state: ReturnType<typeof classify>; band: "focus" | "passed" | "other" };
type MatrixEntry = PlotEntry & { launchBudget: number };

export function periodFrom(value: string | null): Period {
  return value === "week" || value === "three" ? value : "all";
}

export function selectPeriod(models: Model[], period: Period) {
  if (period === "all" || !models.length) return models;
  const latest = models.map(model => model.date).sort().at(-1)!;
  const days = period === "week" ? 7 : 3;
  const start = new Date(Date.parse(latest) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return models.filter(model => model.date >= start);
}

const tickMoney = (value: number) => value === 0 ? "$0" : `$${(value / 1000).toLocaleString("ru-RU")} тыс.`;
const markerStyle = (x: number, y: number) => ({ "--plot-x": `${x}%`, "--plot-y": `${y}%` }) as CSSProperties;

function ChartGrid({ x, y, vertical = true }: { x: number[]; y: number[]; vertical?: boolean }) {
  return <svg className="vr-chart-grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    {y.map(tick => <line key={`y-${tick}`} x1="0" x2="100" y1={tick} y2={tick} vectorEffect="non-scaling-stroke" />)}
    {vertical && x.map(tick => <line key={`x-${tick}`} x1={tick} x2={tick} y1="0" y2="100" vectorEffect="non-scaling-stroke" />)}
  </svg>;
}

function EmptyPlot({ children = "За выбранный период модели не найдены." }: { children?: string }) {
  return <div className="vr-empty-plot" role="status">{children}</div>;
}

function Matrix({ entries, budget, selected, onSelect }: { entries: MatrixEntry[]; budget: number; selected: string; onSelect: (id: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const detailId = useId();
  const maxBudget = Math.max(20000, Math.ceil(Math.max(0, ...entries.map(entry => entry.launchBudget)) / 20000) * 20000);
  const minScore = Math.min(40, Math.floor(Math.min(100, ...entries.map(entry => entry.rating)) / 20) * 20);
  const x = (amount: number) => amount / maxBudget * 100;
  const y = (rating: number) => (100 - rating) / (100 - minScore) * 100;
  const validCutoff = Math.min(100, x(budget));
  const xLabels = [0, maxBudget / 4, maxBudget / 2, maxBudget * .75, maxBudget];
  const yLabels = [100, 85, 75, 60, minScore].filter((value, index, list) => value >= minScore && list.indexOf(value) === index);
  const collisions = new Map<string, number>();
  const points = entries.map(entry => {
    const key = `${entry.launchBudget}:${entry.rating}`;
    const duplicates = collisions.get(key) ?? 0;
    collisions.set(key, duplicates + 1);
    const shift = duplicates === 0 ? 0 : (duplicates % 2 ? 1 : -1) * Math.ceil(duplicates / 2) * 1.35;
    return { ...entry, left: Math.max(1, Math.min(99, x(entry.launchBudget) + shift)), top: Math.max(2, Math.min(98, y(entry.rating))) };
  });
  const revealed = points.find(point => point.model.id === hover);

  return <>
    <div className="vr-chart-area" role="group" aria-label="Распределение бизнес-моделей по бюджету запуска и Venture Score">
      <span className="vr-chart-y-caption" aria-hidden="true">Venture Score</span>
      <div className="vr-axis-y" aria-hidden="true">{yLabels.map(tick => <span key={tick} style={{ top: `${y(tick)}%` }}>{tick}</span>)}</div>
      <div className="vr-plot" onMouseLeave={() => setHover(null)}>
        {budget > 0 && <div className="vr-focus-zone" style={{ width: `${validCutoff}%`, height: `${y(75)}%` }} aria-hidden="true"/>}
        <ChartGrid x={xLabels.map(x)} y={yLabels.map(y)} />
        {budget > 0 && budget < maxBudget && <span className="vr-budget-line" style={{ left: `${validCutoff}%` }} aria-hidden="true"/>}
        <span className="vr-score-line" style={{ top: `${y(75)}%` }} aria-hidden="true"/>
        {points.map(({ model, rating, band, left, top }) => <button key={model.id} type="button" className="vr-point" style={markerStyle(left, top)}
          data-band={band} aria-pressed={selected === model.id} aria-label={`${model.name}, ${budgetLabel(model)}, Venture Score ${rating}`}
          aria-describedby={revealed?.model.id === model.id ? detailId : undefined}
          onMouseEnter={() => setHover(model.id)} onFocus={() => setHover(model.id)} onBlur={() => setHover(null)}
          onKeyDown={event => { if (event.key === "Escape") setHover(null); }} onClick={() => onSelect(model.id)}><i aria-hidden="true"/></button>)}
        {revealed && <div role="tooltip" id={detailId} className="vr-chart-tip" style={markerStyle(revealed.left, revealed.top)} data-align={revealed.left > 52 ? "left" : "right"} data-edge={revealed.top < 33}>
          <strong>{revealed.model.name}</strong><span>{budgetLabel(revealed.model)} <i /> Venture Score <b>{revealed.rating}</b></span>
        </div>}
        {!entries.length && <EmptyPlot>Нет моделей с итоговым баллом и оценкой бюджета за этот период.</EmptyPlot>}
      </div>
      <div className="vr-axis-x" aria-hidden="true">{xLabels.map(tick => <span key={tick} style={{ left: `${x(tick)}%` }}>{tickMoney(tick)}</span>)}</div>
    </div>
    <div className="vr-chart-legend"><span><i data-band="focus"/> От 75 и в бюджете</span><span><i data-band="passed"/> Прошли отбор</span><span><i data-band="other"/> На проверке или отклонены</span><span className="vr-axis-caption">Бюджет запуска, USD</span></div>
  </>;
}

function Timeline({ entries, dates }: { entries: PlotEntry[]; dates: string[] }) {
  const [day, setDay] = useState<number | null>(null);
  const detailId = useId();
  if (!dates.length) return <div className="vr-chart-area"><div className="vr-plot"><EmptyPlot /></div></div>;
  const counts = dates.map(date => ({ date, total: entries.filter(entry => entry.model.date <= date).length, passed: entries.filter(entry => entry.model.date <= date && entry.state === "passed").length }));
  const max = Math.max(4, Math.ceil(entries.length / 4) * 4);
  const y = (value: number) => 100 - value / max * 100;
  const start = Date.parse(dates[0]);
  const span = Date.parse(dates[dates.length - 1]) - start;
  const x = (index: number) => span ? 2 + (Date.parse(dates[index]) - start) / span * 96 : 50;
  const yLabels = [max, max * .75, max * .5, max * .25, 0];
  const labels = counts.map((item, index) => ({ item, index })).filter(({ index }) => index === 0 || index === counts.length - 1 || index % Math.ceil(counts.length / 5) === 0);
  const line = (kind: "total" | "passed") => counts.map((item, index) => `${x(index)},${y(item[kind])}`).join(" ");
  const active = day === null ? null : counts[day];

  return <>
    <div className="vr-chart-area" role="group" aria-label="Число найденных и прошедших отбор моделей по датам">
      <span className="vr-chart-y-caption" aria-hidden="true">Число моделей</span>
      <div className="vr-axis-y" aria-hidden="true">{yLabels.map(tick => <span key={tick} style={{ top: `${y(tick)}%` }}>{tick}</span>)}</div>
      <div className="vr-plot" onMouseLeave={() => setDay(null)}>
        <ChartGrid x={labels.map(({ index }) => x(index))} y={yLabels.map(y)} vertical={false} />
        <svg className="vr-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points={`${x(0)},100 ${line("total")} ${x(counts.length - 1)},100`} /><polyline points={line("total")} vectorEffect="non-scaling-stroke"/><polyline className="vr-line-secondary" points={line("passed")} vectorEffect="non-scaling-stroke"/>{day !== null && <line className="vr-line-cross" x1={x(day)} y1="0" x2={x(day)} y2="100" vectorEffect="non-scaling-stroke"/>}</svg>
        {counts.map((item, index) => <button key={item.date} type="button" className="vr-time-point" aria-label={`${dateLabel(item.date)}, найдено ${item.total}, прошло отбор ${item.passed}`} aria-describedby={day === index ? detailId : undefined} style={markerStyle(x(index), y(item.total))} onMouseEnter={() => setDay(index)} onFocus={() => setDay(index)} onBlur={() => setDay(null)} onClick={() => setDay(index)} onKeyDown={event => { if (event.key === "Escape") setDay(null); }}><i /></button>)}
        {active && day !== null && <div role="tooltip" id={detailId} className="vr-chart-tip" style={markerStyle(x(day), y(active.total))} data-align={x(day) > 52 ? "left" : "right"} data-edge={y(active.total) < 33}><strong>{dateLabel(active.date)}</strong><span>Найдено <b>{active.total}</b><i/> Прошли отбор <b>{active.passed}</b></span></div>}
      </div>
      <div className="vr-axis-x" aria-hidden="true">{labels.map(({ item, index }) => <span key={item.date} style={{ left: `${x(index)}%` }}>{formatter.format(new Date(item.date))}</span>)}</div>
    </div>
    <div className="vr-chart-legend"><span><i data-band="passed"/> Найдено</span><span><i data-band="focus"/> Прошли отбор</span><span className="vr-axis-caption">Накопительно за период</span></div>
  </>;
}

export function OpportunityChart({ models, weights, budget, selected, onSelect }: { models: Model[]; weights: Weights; budget: number; selected: string; onSelect: (id: string) => void }) {
  const [view, setView] = useState<"matrix" | "time">("matrix");
  const dates = [...new Set(models.map(model => model.date))].sort();
  const entries = models.map((model): PlotEntry => {
    const rating = score(model, weights);
    const state = classify(model.checks);
    return { model, rating, state, band: state === "passed" && rating >= 75 && (budgetUpperBound(model) ?? Infinity) <= budget ? "focus" : state === "passed" ? "passed" : "other" };
  });
  const focus = entries.filter(entry => entry.band === "focus").length;
  const scored = entries.flatMap(entry => {
    const launchBudget = budgetUpperBound(entry.model);
    return launchBudget !== undefined && finalScore(entry.model, weights) !== null ? [{ ...entry, launchBudget }] : [];
  });

  return <section className="vr-analysis" aria-label="Аналитика выборки">
    <header className="vr-analysis-head"><div><h2>{view === "matrix" ? "Матрица возможностей" : "Динамика исследований"}</h2><p>{view === "matrix" ? `${focus} с оценкой от 75 в бюджете до ${money(budget)}` : `${entries.length} моделей в выбранном периоде`}</p></div>
      <div className="vr-segmented" role="group" aria-label="Вид аналитики"><button aria-pressed={view === "matrix"} onClick={() => setView("matrix")}><ScatterChart size={15}/>Матрица</button><button aria-pressed={view === "time"} onClick={() => setView("time")}><TrendingUp size={15}/>Динамика</button></div></header>
    <div className="vr-chart-inner">{view === "matrix" ? <>{scored.length < entries.length && <p className="muted">{entries.length - scored.length} моделей без итогового балла или оценки бюджета доступны в каталоге.</p>}<Matrix entries={scored} budget={budget} selected={selected} onSelect={onSelect} /></> : <Timeline key={dates.join("|")} entries={entries} dates={dates} />}</div>
  </section>;
}
