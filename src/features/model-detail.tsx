"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowDownRight, ArrowLeft, ArrowUpRight, FileText, FolderPlus, GitCompareArrows, Star } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Confidence, Empty, ModelMark, OutcomeBadge, PanelHeader, TextLink } from "@/components/ui";
import { CriteriaPanel, ModelSources } from "./evidence";
import { defaultFinance, Economy, LaunchPlan, ModelRisks, planStages } from "./model-planning";
import { budgetLabel, classify, dateLabel, day, durationLabel, money, finalScore, scoreBreakdown } from "@/domain/calculations";
import { criteria, outcomesText, type Model, type Outcome } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";
import { VentureScore } from "@/components/venture-score";
import { liveRequest } from "@/data/live-client";

const tabs = { overview: "Обзор", criteria: "Критерии отбора", market: "Рынок и конкуренты", plan: "План запуска", economy: "Экономика", risks: "Риски", sources: "Источники", history: "Версии" };

type Version = { date: string; jobId: string; provider: "openai" | "codex-mcp" | "legacy-local"; model?: string; oldStatus: Outcome;
  newStatus: Outcome; oldScore: number | null; newScore: number | null; newSources: string[]; decisions: { index: number; reason: string }[] };

function DossierHistory({ model }: { model: Model }) {
  const [versions, setVersions] = useState<Version[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (model.origin === "live") void liveRequest<Version[]>(`models/${model.id}/history`).then(setVersions).catch(err => setError(err.message));
  }, [model.id, model.origin]);
  const provider = { openai: "OpenAI", "codex-mcp": "Codex MCP", "legacy-local": "Архив LIVE" };
  if (model.origin === "demo") return <Empty title="История версий доступна в LIVE" message="Карточка учебного каталога не обновляется через исследовательский движок." />;
  return <section className="panel"><PanelHeader title="История решений" description="Venture Score сравнивается при текущих весах." />
    {error ? <p role="alert" className="panel-pad error-text">{error}</p> : !versions ?
      <p className="panel-pad" role="status">Загружаем версии…</p> : versions.length ? <ol className="panel-pad form-stack">{versions.map((item, index) =>
        <li key={`${item.jobId}-${index}`} className="form-stack">
          <strong>{dateLabel(item.date)} · {provider[item.provider]}{item.model && ` · ${item.model}`}</strong>
          <p>{outcomesText[item.oldStatus]} → {outcomesText[item.newStatus]} · Venture Score {item.oldScore ?? "—"} → {item.newScore ?? "—"}</p>
          {item.decisions.map(change => <p key={change.index}>{criteria[change.index]} · {change.reason}</p>)}
          <div className="actions">{item.newSources.map((id, i) => <Link className="text-link" key={id} href={`/sources?original=${id}`}>Новый источник {i + 1}</Link>)}</div>
        </li>)}</ol> : <Empty title="Пока одна версия" message="Изменения появятся при повторном исследовании." />}
  </section>;
}

function ScoreDetails({ model }: { model: Model }) {
  const { state } = useWorkspace();
  const value = finalScore(model, state.profile.weights);
  if (model.live?.scoreEvidence) return <section className="panel score-details">
    <PanelHeader title={value === null ? "Оценка готовности к запуску" : "Расчёт Venture Score"}
      description="Экспертная шкала от 0 до 100 для сравнения гипотез." actions={<TextLink href="/settings?tab=score">Веса</TextLink>} />
    {value !== null ? <div className="score-intro"><strong>{value}<small> / 100</small></strong><span>Взвешенная сумма оценок.</span></div>
      : <p className="panel-pad">Для итогового балла необходимы пять пройденных критериев и шесть обоснованных компонентов.</p>}
    {scoreBreakdown(model, state.profile.weights).map((item, index) => {
      const factor = model.live?.scoreEvidence?.[index];
      if (!factor) return null;
      return <details className="score-detail" key={item.label}>
        <summary><span>{item.label}</span><small>{item.value == null ? "Ожидает данных" : `${item.value}/100`} · вес {item.weight}%</small></summary>
        <div className="panel-pad form-stack">
          <p>{factor.rationale}</p>
          {factor.assertionType && <p>{({ fact: "Подтверждённый факт", inference: "Аналитический вывод",
            estimate: "Расчётная гипотеза", insufficient: "Недостаточно данных" })[factor.assertionType]}</p>}
          <p>Уверенность · {factor.confidence === "medium" ? "средняя" : "низкая"}</p>
          {factor.evidence.map(proof => <blockquote key={proof.fragmentId}>
            <Link href={`/sources?original=${proof.sourceId}`}>{proof.quote}</Link>
          </blockquote>)}
          {factor.assumptions.length > 0 && <p>Допущения · {factor.assumptions.join(" · ")}</p>}
          {factor.missing.length > 0 && <p>Требуется · {factor.missing.join(" · ")}</p>}
        </div>
      </details>;
    })}
  </section>;
  if (value === null) return <section className="panel"><PanelHeader title="Полнота доказательной базы" /><div className="panel-pad form-stack"><p>{model.live?.decisionScope === "legacy" ? "Решения в досье относятся к прежнему предложению аналога. Гипотеза запуска требует отдельной проверки." : `Подтверждено ${model.checks.filter(check => check.result === "passed").length} из 5 обязательных критериев.`}</p><p>Для итогового Venture Score нужны подтверждённые критерии и данные по всем шести показателям.</p>{scoreBreakdown(model, state.profile.weights).map(item => <div key={item.label}>{item.label} · {item.weight}% · {item.value == null ? "Нет данных для оценки" : `${item.value}/100`}</div>)}</div></section>;
  const explanations = model.live?.scoreReasons ?? [`До MVP ${day(model.days)}. ${model.reason}.`, `Сигнал спроса в сценарии: ${model.problem.toLowerCase()}.`, `Предварительный бюджет MVP ${money(model.budget)}, первый пилот ограничен одним процессом.`, `Первые контакты: ${model.buyer}.`, `Рабочее допущение по выручке: ${model.mechanism.toLowerCase()}`, "Проверяемое отличие — внедрение на одном процессе с измеримым результатом."];
  return <section className="panel score-details"><PanelHeader title="Расчёт Venture Score" description="Экспертная шкала от 0 до 100 для сравнения гипотез." actions={<TextLink href="/settings?tab=score">Веса</TextLink>} /><div className="score-intro"><strong>{value}<small> / 100</small></strong><span>Взвешенная сумма оценок. Балл не выражает вероятность успеха.</span></div>{scoreBreakdown(model, state.profile.weights).map((item, index) => <details className="score-detail" key={item.label}><summary><span>{item.label}</span><small>{item.value} × {item.weight}%</small><b>{item.contribution?.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}</b></summary><p>{explanations[index]}</p></details>)}</section>;
}

function Market({ model, sourcesHref }: { model: Model; sourcesHref: string }) {
  if (model.live) return <div className="split-layout dossier-market"><section className="panel"><PanelHeader title="Аналог и похожие продукты" description="Компании из текущей поисковой выборки." /><div className="panel-pad form-stack"><p><a className="text-link" href={model.live.companySite} target="_blank" rel="noreferrer">{model.analog}<ArrowUpRight size={14} /></a> · {model.live.location}</p>{model.live.originalProduct && <p>{model.live.originalProduct}</p>}{model.live.competitors.map(item => <article key={item.url}><h3><a href={item.url} target="_blank" rel="noreferrer">{item.name}</a> · {item.market}</h3><p className="muted">{item.reason}</p></article>)}{!model.live.competitors.length && <p className="muted">Поиск пока не выявил похожих продуктов.</p>}</div></section><section className="dossier-market-note form-stack"><h2>Проверка сегмента</h2><p>{model.reason}</p><TextLink href={sourcesHref}>Посмотреть источники</TextLink>{Boolean(model.live.financialFacts?.length) && <><h3>Денежные показатели в источниках</h3>{model.live.financialFacts?.map((item, index) => <p key={`${item.sourceId}-${index}`}><Link className="text-link" href={`/sources?original=${item.sourceId}`}>{({ valuation: "Оценка", funding: "Инвестиции", acquisition: "Приобретение", market_cap: "Капитализация", revenue: "Выручка" } as Record<string, string>)[item.kind] ?? item.kind} · {item.amountMillions.toLocaleString("ru-RU")} млн {item.currency}</Link> · {dateLabel(item.published)}</p>)}</>}</section></div>;
  return <div className="split-layout dossier-market"><section className="panel"><PanelHeader title="Альтернативы для покупателя" description="Условные варианты для проверки в интервью." /><div className="scroller" tabIndex={0} role="region" aria-label="Таблица альтернатив"><table><thead><tr><th>Альтернатива</th><th>Тариф</th><th>Преимущества</th><th>Недостатки</th></tr></thead><tbody><tr><td><strong>{model.analog}</strong></td><td>{money(defaultFinance(model).price)} / мес.</td><td>Готовый профильный процесс</td><td>Нужна проверка локальных интеграций</td></tr><tr><td><strong>Универсальная автоматизация</strong></td><td>По объёму операций</td><td>Настраиваемые сценарии</td><td>Требуется настройка и поддержка</td></tr><tr><td><strong>Текущий ручной процесс</strong></td><td>Рабочее время команды</td><td>Знаком клиенту</td><td>{model.problem}</td></tr></tbody></table></div></section><section className="dossier-market-note form-stack"><h2>Возможность дифференциации</h2><p>{model.reason}.</p><h3>Отзывы клиентов</h3><p className="muted">В учебном наборе нет проверенных клиентских отзывов. На интервью уточните, где текущий процесс чаще всего требует ручного вмешательства.</p><h3>Незакрытая потребность</h3><p>{model.problem}. Спрос подтвердится после проверки готовности платить за решение.</p><TextLink href={sourcesHref}>Посмотреть учебные источники</TextLink></section></div>;
}

function DossierHeader({ model, actions, criteriaHref }: { model: Model; actions: ReactNode; criteriaHref: string }) {
  const { state } = useWorkspace();
  const status = classify(model.checks);
  const checksPassed = model.checks.filter(check => check.result === "passed").length;
  const legacyChecks = model.live?.decisionScope === "legacy";
  return <section className="vr-dossier-head"><div className="vr-dossier-intro"><div className="vr-dossier-meta"><ModelMark model={model} /><span>{model.industry} · {model.market} · {model.audience}</span></div>
    <h1>{model.live?.opportunity?.title ?? model.name}</h1><p className="vr-dossier-lead">{model.live ? model.live.opportunity?.problem ?? (/[А-Яа-яЁё]/u.test(model.problem) ? model.problem : model.reason) : `${model.problem}. Первые покупатели — ${model.buyer}.`}</p>
    <div className="vr-dossier-status">{legacyChecks && <span>Статус исходного предложения</span>}<OutcomeBadge outcome={status}/><span>{model.live ? "Зарубежный аналог" : "Аналог в сценарии"} <b>{model.analog}</b></span><span>Проверено {dateLabel(model.date)}</span>{model.live && <span>LIVE{model.live.inferenceModel && ` · ${model.live.inferenceModel}`}</span>}</div>
    <dl className="vr-dossier-numbers"><div><dt>{model.live ? "Оценка бюджета запуска" : "Бюджет запуска"}</dt><dd>{budgetLabel(model)}</dd></div><div><dt>{model.live ? "Оценка срока MVP" : "Срок до MVP"}</dt><dd>{durationLabel(model)}</dd></div><div><dt>Первая оплата</dt><dd>Цель до 90 дней</dd></div><div><dt>{legacyChecks ? "Критерии гипотезы" : "Критерии отбора"}</dt><dd><Link href={criteriaHref}>{legacyChecks ? "Ожидают проверки" : `${checksPassed} из ${model.checks.length}`} <ArrowUpRight size={14}/></Link></dd></div></dl>
    <div className="actions vr-dossier-actions">{actions}</div>
  </div><aside className="vr-dossier-verdict"><h2>Оценка гипотезы</h2><VentureScore model={model} weights={state.profile.weights} large/><div className="vr-dossier-confidence"><span>Уверенность в данных</span><Confidence level={model.confidence}/></div><p>Балл объединяет шесть показателей с весами из вашего профиля.</p></aside></section>;
}

function DossierOverview({ model, sourcesHref, planHref }: { model: Model; sourcesHref: string; planHref: string }) {
  const { sources } = useWorkspace();
  const related = sources.filter(source => source.modelId === model.id);
  const issue = model.checks.find(check => check.result === "rejected") ?? model.checks.find(check => check.result === "review");
  const workflowSource = related.find(source => source.id === model.live?.workflowSourceId);
  const opportunity = model.live?.opportunity;
  const analysis = model.live?.researchAnalysis;
  return <div className="vr-dossier-reading"><div className="vr-dossier-thesis"><section><h2>Инвестиционный тезис</h2><p className="dossier-thesis-text">{analysis?.hypothesis ?? (model.live ? model.reason : `${model.problem}. Пилот можно ограничить одним процессом, а повторную оплату проверить до масштабирования.`)}</p>{workflowSource && <TextLink href={workflowSource.url}>Описание продукта в источнике</TextLink>}</section>
    {opportunity && <section className="form-stack">
      <h2>Гипотеза запуска</h2><p>{opportunity.buyer} · {opportunity.jurisdiction || "Юрисдикция уточняется"}</p>
      <p>{opportunity.operations.join(" → ")}</p>
      <Link className="text-link" href={`/sources?original=${opportunity.productEvidence.sourceId}`}>Подтверждённая функция аналога</Link>
      <details><summary>Предполагаемый денежный поток</summary><p>{opportunity.moneyFlow.payer} → {opportunity.moneyFlow.processor} → {opportunity.moneyFlow.recipient}. {opportunity.moneyFlow.purpose}.</p>
        <p>За рамками пилота: {opportunity.excludedOperations.join(", ")}.</p></details>
      <details><summary>Правовая проверка запуска</summary><ul>{opportunity.rules.map((rule, index) => <li key={`${rule.version}-${index}`}><a className="text-link" href={rule.url} target="_blank" rel="noreferrer">{rule.basis}</a> · {rule.applicability}{!rule.effectiveEdition && " Редакцию нормы предстоит подтвердить."}</li>)}</ul></details>
      {opportunity.comparable.status === "needs_review" && <p className="muted">{opportunity.comparable.missing}</p>}
    </section>}
    {analysis && <section className="form-stack"><h2>Предложение для пилота</h2>
      <p>{analysis.title}{analysis.title !== analysis.product && ` · ${analysis.product}`}</p><p>{analysis.buyer} · {analysis.workflow}</p>
      <p>{analysis.revenue}</p>
      <p>Первая оплата · {analysis.firstPayment}</p><p>Условие остановки · {analysis.stopCondition}</p>
    </section>}
    {model.live && !/[А-Яа-яЁё]/u.test(model.problem) && <details><summary>Исходное описание компании</summary><p lang="en">{model.problem}</p></details>}
    <section className="vr-dossier-logic"><h2>Как работает модель</h2><dl><div><dt>Покупатели</dt><dd>{model.buyer}.</dd></div><div><dt>Механика выручки</dt><dd>{model.mechanism}</dd></div><div><dt>Первый рынок</dt><dd>{model.market} · {model.audience} · {model.industry}</dd></div></dl></section>
    <section className="vr-dossier-recommendation"><ArrowDownRight size={20}/><div><h2>Что проверить первым</h2><p>{issue ? issue.explanation : `${model.reason}.`}</p><Link className="text-link" href={planHref}>К плану запуска <ArrowUpRight size={14}/></Link></div></section>
    <section className="dossier-stop"><h2>Когда отказаться</h2><p>{model.checks.some(check => check.result === "rejected") ? "Есть несоответствие обязательному критерию отбора." : analysis?.stopCondition ?? planStages[2].stop}</p></section>
  </div><aside className="vr-dossier-proof"><header><h2>Доказательная база</h2><span className="vr-proof-count"><FileText size={15}/> {related.length}</span></header>{related.length ? <div className="vr-proof-links">{related.slice(0, 3).map(source => <Link key={source.id} href={source.url}><div><b>{source.claim}</b><small>{source.title} · {dateLabel(source.published)}</small></div><ArrowUpRight size={15}/></Link>)}</div> : <p>В этом исследовании пока нет источников.</p>}<Link className="text-link" href={sourcesHref}>Все источники <ArrowUpRight size={14}/></Link></aside>
  <div className="vr-dossier-breakdown"><ScoreDetails model={model}/></div></div>;
}

export function ModelDetail({ id }: { id: string }) {
  const search = useSearchParams();
  const { models, state, ready, toggleFavorite, addComparison, setProjectStatus } = useWorkspace();
  const model = models.find(item => item.id === id);
  if (!model) return <Empty title="Модель не найдена" message="Откройте каталог и выберите доступную модель." action={<Link className="button" href="/models">К каталогу</Link>} />;
  const tabValue = search.get("tab") ?? "overview";
  const tab = Object.hasOwn(tabs, tabValue) ? tabValue as keyof typeof tabs : "overview";
  const from = search.get("from") ?? "";
  const favorite = state.favorites.includes(id);
  const compared = state.comparison.includes(id);
  const project = state.projects[id];
  const tabPath = (key: string) => {
    const params = new URLSearchParams();
    if (key !== "overview") params.set("tab", key);
    if (from) params.set("from", from);
    return `/models/${id}${params.size ? `?${params}` : ""}`;
  };
  const actions = <><button className={`button small ${favorite ? "selected" : ""}`} disabled={!ready} aria-pressed={favorite} onClick={() => toggleFavorite(id)}><Star size={16} fill={favorite ? "currentColor" : "none"} />{favorite ? "В избранном" : "В избранное"}</button><button className={`button small ${compared ? "selected" : ""}`} disabled={!ready} aria-pressed={compared} onClick={() => addComparison([id], true)}><GitCompareArrows size={16} />{compared ? "В сравнении" : "Сравнить"}</button>{project ? <Link className="button small" href={`/projects?model=${id}`}><FolderPlus size={16} />Открыть проект</Link> : <button className="button small" disabled={!ready} onClick={() => setProjectStatus(id, "Запланирована проверка")}><FolderPlus size={16} />Добавить в проекты</button>}{compared && <Link className="text-link" href="/compare">К сравнению<ArrowUpRight size={14} /></Link>}</>;
  const panels = { overview: <DossierOverview model={model} sourcesHref={tabPath("sources")} planHref={tabPath("plan")}/>, criteria: <CriteriaPanel model={model}/>, market: <Market model={model} sourcesHref={tabPath("sources")}/>, plan: <LaunchPlan model={model}/>, economy: <Economy model={model}/>, risks: <ModelRisks model={model}/>, sources: <ModelSources model={model}/>, history: <DossierHistory model={model}/> };

  return <div className="page-stack model-detail vr-dossier" data-dossier-tab={tab}><Link className="text-link back-link" href={`/models${from ? `?${new URLSearchParams(from)}` : ""}`}><ArrowLeft size={16}/>К бизнес-моделям</Link>
    <DossierHeader model={model} actions={actions} criteriaHref={tabPath("criteria")}/>
    <nav className="tabs" aria-label="Разделы карточки">{Object.entries(tabs).map(([key, label]) => <Link key={key} href={tabPath(key)} prefetch={false} scroll={false} aria-current={tab === key ? "page" : undefined}>{label}</Link>)}</nav>{panels[tab]}
    {model.origin === "live" && <div className="actions" aria-label="Экспорт досье">
      <Link className="button" prefetch={false} download href={`/api/live/export/models/${id}/pdf`}>Досье PDF</Link>
      <Link className="button" prefetch={false} download href={`/api/live/export/models/${id}/json`}>Досье JSON</Link>
    </div>}</div>;
}
