"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowUpRight, FileText, FlaskConical, RotateCcw } from "lucide-react";
import { Confidence, Empty, Modal, OutcomeBadge, PageHeader, PanelHeader, TextLink } from "@/components/ui";
import { classify, dateLabel } from "@/domain/calculations";
import { criteria, searchLabels, type Model, type Outcome, type Source } from "@/domain/schema";
import { defaultResearch } from "@/data/demo";
import { liveRequest } from "@/data/live-client";
import { useWorkspace } from "@/state/workspace";

function EditDecision({ model, check, onClose }: { model: Model; check: Model["checks"][number]; onClose: () => void }) {
  const { revise, sources } = useWorkspace();
  const [result, setResult] = useState<Outcome>(check.result);
  const [reason, setReason] = useState(check.explanation);
  const [selectedSources, setSelectedSources] = useState(check.sourceIds);
  const [busy, setBusy] = useState(false);
  return <Modal open onOpenChange={open => { if (!open) onClose(); }} title="Пересмотреть решение" description={criteria[check.index]}><form className="form-stack" onSubmit={async event => { event.preventDefault(); if (!reason.trim() || busy) return; setBusy(true); if (await revise(model.id, check.index, result, reason.trim(), selectedSources)) onClose(); else setBusy(false); }}>
    <label className="field"><span>Результат проверки</span><select value={result} onChange={event => setResult(event.target.value as Outcome)}><option value="passed">Подтверждено</option><option value="review">Недостаточно данных</option><option value="rejected">Не соответствует</option></select></label>
    <label className="field"><span>Причина решения</span><textarea rows={4} maxLength={700} required value={reason} onChange={event => setReason(event.target.value)} /></label>
    {model.origin === "live" && <fieldset className="form-stack"><legend>Источники решения</legend>{sources.filter(source => source.modelId === model.id && source.fetchStatus === "ok").map(source => <label key={source.id} className="check-line"><input type="checkbox" checked={selectedSources.includes(source.id)} onChange={event => setSelectedSources(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />{source.title}</label>)}</fieldset>}
    <div className="actions"><button className="button primary" type="submit" disabled={!reason.trim() || busy}>Сохранить решение</button><button type="button" className="button" onClick={onClose}>Отмена</button></div>
  </form></Modal>;
}

export function CriteriaPanel({ model }: { model: Model }) {
  const [editing, setEditing] = useState<number | null>(null);
  const { sources, state, createJob } = useWorkspace();
  const router = useRouter();
  const [history, setHistory] = useState<{ date: string; jobId: string; name: string; checks: Model["checks"] }[]>();
  const [running, setRunning] = useState<number | null>(null);

  async function checkAgain(index: number) {
    setRunning(index);
    try {
      const id = await createJob({ ...defaultResearch, topic: model.name.slice(0, 120), mode: "deep", strict: false, limit: 1, jurisdiction: model.live?.jurisdiction }, model.id, index);
      if (id) router.push(`/radar?job=${id}`);
    } finally { setRunning(null); }
  }
  return <section className="panel"><PanelHeader title="Обязательный отбор" description={model.live?.decisionScope === "legacy" ? "Ниже приведены решения по исходному предложению аналога. Для гипотезы запуска эти пять условий проверяются отдельно." : "Пять условий, которые модель должна выполнить для включения в приоритетный рейтинг."} /><div className="evidence-list">{model.checks.map(check => <article key={check.index} className="evidence-row">
    <span className="criterion-number" aria-hidden="true">{check.index + 1}</span><div className="evidence-content"><h3>{criteria[check.index]}</h3><p>{check.explanation}</p><div className="actions source-links">{check.sourceIds.map(id => { const source = sources.find(item => item.id === id); return source && <span key={id}><Link href={source.url}>{source.title}</Link><small>{dateLabel(source.published)}</small></span>; })}<Confidence level={check.result === "review" ? "low" : model.confidence} /></div>{state.checks[model.id]?.[check.index] && <small className="subline">Пересмотрено вручную {dateLabel(state.checks[model.id][check.index].date)}</small>}</div><div className="evidence-actions"><OutcomeBadge outcome={check.result} criterion /><button className="button small" onClick={() => setEditing(check.index)}>Пересмотреть</button></div>
    {model.live && <div className="evidence-content live-criterion-notes">
      {check.missing?.map(item => <p key={item} className="muted">Требуется · {item}</p>)}
      {check.contradictions?.map(item => <p key={item} className="error-text">Противоречие · {item}</p>)}
      {Boolean(check.evidence?.length) && <details><summary>Цитаты из источников</summary>{check.evidence?.map(item => <blockquote key={`${item.sourceId}-${item.quote}`}>{item.quote}</blockquote>)}</details>}
      {!!model.live.searches?.some(item => item.criterion === check.index) && <details><summary>Поисковые запросы</summary><ul>{model.live.searches.filter(item => item.criterion === check.index).map((item, index) => <li key={`${item.provider}-${index}`}>{item.query} · {item.provider} · {searchLabels[item.status] ?? item.status} · Ссылок {item.count}{item.reason && ` · ${item.reason}`}</li>)}</ul></details>}
      {check.result === "review" && <button type="button" className="button small" onClick={() => checkAgain(check.index)} disabled={running !== null}><RotateCcw size={14} />Перепроверить критерий</button>}
      {check.date && <small className="subline">Пересмотрено вручную {dateLabel(check.date)}</small>}
    </div>}
  </article>)}</div>{model.live && <details className="panel-pad" onToggle={event => {
    if (event.currentTarget.open && !history) void liveRequest<NonNullable<typeof history>>(`models/${model.id}/history`).then(setHistory).catch(() => undefined);
  }}><summary>История проверок</summary>{history?.length ? history.map(item => <div key={`${item.jobId}-${item.date}`}><Link href={`/history?job=${item.jobId}`}>{dateLabel(item.date)} · {item.name}</Link><p>{item.checks.filter(check => check.result === "passed").length} из 5 критериев были подтверждены</p></div>) : <p>{history ? "Предыдущих версий пока нет." : "Читаем предыдущие проверки…"}</p>}</details>}{editing !== null && <EditDecision model={model} check={model.checks[editing]} onClose={() => setEditing(null)} />}</section>;
}

export function ReviewQueue({ type }: { type: "review" | "rejected" }) {
  const { models, sources, state, createJob } = useWorkspace();
  const router = useRouter();
  const [selection, setSelection] = useState<{ model: Model; check: Model["checks"][number] } | null>(null);
  const [query, setQuery] = useState("");
  const items = models.filter(model => classify(model.checks) === type && `${model.name} ${model.analog}`.toLowerCase().includes(query.toLowerCase().trim()));
  const pending = type === "review";
  async function repeat(model: Model) {
    const id = await createJob({ ...defaultResearch, topic: model.name, mode: "deep", ...(model.live ? { strict: false, jurisdiction: model.live.jurisdiction } : {}) }, model.id);
    if (id) router.push(`/radar?job=${id}`);
  }
  return <div className="page-stack"><PageHeader title={pending ? "На проверке" : "Отклонённые модели"} description={pending ? "По этим гипотезам пока недостаточно доказательств для обязательного отбора." : "Эти гипотезы нарушают хотя бы один обязательный критерий."} actions={<TextLink href={pending ? "/rejected" : "/review"}>{pending ? "Отклонённые модели" : "На проверке"}</TextLink>} />
    <section className="panel"><div className="catalog-toolbar"><input type="search" aria-label="Поиск по списку проверок" placeholder="Поиск модели или аналога" value={query} onChange={event => setQuery(event.target.value)} /><span className="muted">Всего: {items.length}</span></div>
      {items.length ? items.map(model => model.checks.filter(item => item.result === type).map(check => {
        const source = sources.find(item => item.id === check.sourceIds[0]);
        const reviewDate = state.checks[model.id]?.[check.index]?.date ?? model.date;
        return <article className="evidence-row queue-row" key={`${model.id}-${check.index}`}><span className="criterion-number" aria-label={`Критерий ${check.index + 1}`}>{check.index + 1}</span><div className="evidence-content"><Link className="record-title" href={`/models/${model.id}?tab=criteria`}>{model.name}</Link><h3>{criteria[check.index]}</h3><p>{check.explanation}</p><div className="actions source-links">{source && <Link href={source.url}>{source.title}</Link>}<small>Проверено {dateLabel(reviewDate)}</small><Confidence level={check.confidence ?? (pending ? "low" : model.confidence)} /></div></div><div className="evidence-actions"><button className="button small" onClick={() => setSelection({ model, check })}>Пересмотреть</button><button className="button small" onClick={() => repeat(model)}><RotateCcw size={14} />Повторная проверка</button></div></article>;
      })) : <Empty title="Модели не найдены" message="В этом списке пока нет записей для выбранных условий." action={<Link className="button" href="/models">Открыть каталог</Link>} />}
    </section>{selection && <EditDecision model={selection.model} check={selection.check} onClose={() => setSelection(null)} />}</div>;
}

function SourceItem({ source, linkModel }: { source: Source; linkModel?: Model }) {
  return <article className="evidence-row"><span className="criterion-number"><FileText size={17} aria-hidden="true" /></span><div className="evidence-content"><h3>{source.title}</h3><p>{source.claim}</p><div className="actions"><small>Опубликовано {dateLabel(source.published)} · Получено {dateLabel(source.collected)}</small><Confidence level={source.confidence} /></div>{linkModel && <Link className="text-link subline" href={`/models/${linkModel.id}?tab=criteria`}>{linkModel.name}</Link>}</div><div className="evidence-actions"><TextLink href={source.url}>Открыть оригинал</TextLink></div></article>;
}

export function ModelSources({ model }: { model: Model }) {
  const { sources } = useWorkspace();
  return <section className="panel"><PanelHeader title="Источники по модели" description={model.live ? "Оригиналы, цитаты и результаты загрузки." : "Локальные учебные материалы с привязкой к утверждениям."} />{sources.filter(source => source.modelId === model.id).map(source => <SourceItem key={source.id} source={source} />)}</section>;
}

export function SourcesPage() {
  const search = useSearchParams();
  const { sources, models, mode } = useWorkspace();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [limit, setLimit] = useState(12);
  const originalId = search.get("original");
  const [detail, setDetail] = useState<Source>();
  useEffect(() => {
    if (!originalId || mode !== "live") return;
    let active = true;
    void liveRequest<Source>(`sources/${encodeURIComponent(originalId)}`).then(source => { if (active) setDetail(source); }).catch(() => undefined);
    return () => { active = false; };
  }, [originalId, mode]);
  const original = detail?.id === originalId ? detail : sources.find(source => source.id === originalId);
  const filtered = sources.filter(source => (!kind || source.kind === kind) && `${source.title} ${source.claim}`.toLowerCase().includes(query.toLowerCase().trim()));

  if (originalId) return <div className="page-stack"><PageHeader title={original?.title ?? "Источник не найден"} description={mode === "live" ? "Снимок источника и связанное доказательство." : "Оригинал учебного материала VentureRadar."} actions={<TextLink href="/sources">К списку источников</TextLink>} />{original ? <section className="panel panel-pad form-stack">{original.origin === "demo" ? <div className="callout"><FlaskConical size={17} />Учебный источник. Аналог и числовые показатели вымышлены.</div> : <div className="actions"><span>Статус загрузки · {original.fetchStatus}</span>{original.originalUrl && <a className="text-link" href={original.originalUrl} target="_blank" rel="noreferrer">Открыть оригинал<ArrowUpRight size={14} /></a>}</div>}<dl className="facts"><div><dt>Тип</dt><dd>{original.kind}</dd></div><div><dt>Дата публикации</dt><dd>{dateLabel(original.published)}</dd></div><div><dt>Дата получения</dt><dd>{dateLabel(original.collected)}</dd></div><div><dt>Уверенность</dt><dd><Confidence level={original.confidence} /></dd></div></dl><h2>Содержание материала</h2><p>{original.excerpt}</p>{original.text && <details><summary>Извлечённый текст</summary><p>{original.text}</p></details>}<h2>Связанное утверждение</h2><p>{original.claim}</p><Link className="text-link" href={`/models/${original.modelId}?tab=criteria`}>Открыть проверку модели<ArrowUpRight size={14} /></Link></section> : <Empty title="Материал отсутствует" message="Проверьте ссылку или выберите источник из списка." />}</div>;

  return <div className="page-stack"><PageHeader title="Источники" description="Учебные материалы, связанные с критериями и утверждениями в карточках." /><section className="panel"><div className="catalog-toolbar"><input type="search" aria-label="Поиск источников" placeholder="Название или утверждение" value={query} onChange={event => { setQuery(event.target.value); setLimit(12); }} /><select aria-label="Тип источника" value={kind} onChange={event => { setKind(event.target.value); setLimit(12); }}><option value="">Все типы</option>{[...new Set(sources.map(source => source.kind))].map(item => <option key={item}>{item}</option>)}</select><span className="muted">Всего: {filtered.length}</span></div>{filtered.length ? filtered.slice(0, limit).map(source => <SourceItem source={source} key={source.id} linkModel={models.find(model => model.id === source.modelId)} />) : <Empty title="Источники не найдены" message="Попробуйте другой запрос или выберите все типы материалов." action={<button className="button" onClick={() => { setQuery(""); setKind(""); }}>Сбросить фильтры</button>} />}{limit < filtered.length && <div className="panel-foot"><button className="button small" onClick={() => setLimit(count => count + 12)}>Показать ещё</button></div>}</section></div>;
}
