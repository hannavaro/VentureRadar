"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Confidence, Empty, ModelMark, OutcomeBadge, PageHeader, Score } from "@/components/ui";
import { budgetLabel, budgetUpperBound, calculateFinance, classify, durationLabel, finalScore, money } from "@/domain/calculations";
import { confidenceLabels, outcomesText, type Model } from "@/domain/schema";
import { defaultFinance } from "./model-planning";
import { useWorkspace } from "@/state/workspace";

export function ComparePage() {
  const { models, state, addComparison } = useWorkspace();
  const [picked, setPicked] = useState("");
  const [different, setDifferent] = useState(false);
  const selected = state.comparison.map(id => models.find(model => model.id === id)).filter(model => model !== undefined);
  const axes: { label: string; key: (model: Model) => string | number; value?: (model: Model) => React.ReactNode; numeric?: boolean }[] = [
    { label: "Venture Score", key: model => finalScore(model, state.profile.weights) ?? "Нет данных", value: model => {
      const value = finalScore(model, state.profile.weights);
      return value === null ? "Нет данных" : <Score value={value} />;
    }, numeric: true },
    { label: "Рыночный аналог", key: model => model.analog }, { label: "Рынок", key: model => model.market },
    { label: "Монетизация", key: model => model.monetization }, { label: "Бюджет запуска", key: model => budgetLabel(model), numeric: true },
    { label: "Срок до MVP", key: model => durationLabel(model), numeric: true },
    { label: "Месячный операционный результат¹", key: model => calculateFinance(state.finance[model.id] ?? defaultFinance(model)).result, value: model => money(calculateFinance(state.finance[model.id] ?? defaultFinance(model)).result), numeric: true },
    { label: "Простота MVP", key: model => model.origin === "demo" ? `${model.scores[2]} / 100` : model.live?.scoreFactors?.[2] ?? "Нет данных", numeric: true },
    { label: "Доступ к клиентам", key: model => model.origin === "demo" ? `${model.scores[3]} / 100` : model.live?.scoreFactors?.[3] ?? "Нет данных", numeric: true },
    { label: "Покупатель", key: model => model.buyer },
    { label: "Изученные альтернативы", key: model => model.live?.competitors.map(item => item.name).join(", ") || "Открыть рынок",
      value: model => <Link className="text-link" href={`/models/${model.id}?tab=market`}>{model.live?.competitors.map(item => item.name).join(", ") || "Рынок и конкуренты"}</Link> },
    { label: "Источники", key: model => model.id, value: model => <Link className="text-link" href={`/models/${model.id}?tab=sources`}>Доказательства</Link> },
    { label: "Бюджет собственника", key: model => {
      const limit = budgetUpperBound(model);
      return limit == null ? "Оценка бюджета неизвестна" : limit <= state.profile.budget ? "В пределах профиля" : "Выше бюджета профиля";
    } },
    { label: "Риск старта", key: model => model.checks[0].result !== "passed" ? "Требуется правовая проверка" : model.days > 55 ? "Срок интеграции" : "Подтверждение готовности платить" },
    { label: "Уверенность", key: model => confidenceLabels[model.confidence], value: model => <Confidence level={model.confidence} /> },
    { label: "Обязательный отбор", key: model => outcomesText[classify(model.checks)], value: model => <OutcomeBadge outcome={classify(model.checks)} /> },
  ];
  const varies = (axis: typeof axes[number]) => new Set(selected.map(axis.key)).size > 1;

  return <div className="page-stack"><PageHeader title="Сравнение" description="Сопоставьте до четырёх гипотез по бюджету, срокам, рискам и доказательствам." actions={<Link className="button" href="/models">Открыть каталог</Link>} />
    <section className="panel"><div className="catalog-toolbar comparison-tools"><label className="field"><span>Добавить бизнес-модель</span><select value={picked} disabled={selected.length === 4} onChange={event => setPicked(event.target.value)}><option value="">Выберите модель</option>{models.filter(model => !state.comparison.includes(model.id)).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label><button className="button" disabled={!picked || selected.length === 4} onClick={() => { addComparison([picked]); setPicked(""); }}><Plus size={16} />Добавить</button><label className="check-line compare-toggle"><input type="checkbox" checked={different} disabled={selected.length < 2} onChange={event => setDifferent(event.target.checked)} />Только различия</label></div>
      {selected.length < 2 ? <><div className="compare-current">{selected.map(model => <span className="button small" key={model.id}>{model.name}<button className="icon-button" aria-label={`Убрать ${model.name}`} onClick={() => addComparison([model.id], true)}><X size={15} /></button></span>)}</div><Empty title="Выберите минимум две модели" message="Модели можно добавить здесь, из каталога или из карточки бизнес-модели." /></> : <div className="scroller" tabIndex={0} role="region" aria-label="Таблица сравнения"><table className="compare-table"><thead><tr><th scope="col">Характеристика</th>{selected.map(model => <th key={model.id} scope="col"><div className="compare-column"><Link className="model-link" href={`/models/${model.id}`}><ModelMark model={model} /><span><b>{model.name}</b><small>{model.industry}</small></span></Link><button className="icon-button" onClick={() => addComparison([model.id], true)} aria-label={`Убрать ${model.name}`}><X size={15} /></button></div></th>)}</tr></thead><tbody>{axes.filter(axis => !different || varies(axis)).map(axis => <tr key={axis.label} data-difference={varies(axis)}><th scope="row">{axis.label}</th>{selected.map(model => <td key={model.id} className={axis.numeric ? "numeric" : undefined}>{axis.value?.(model) ?? axis.key(model)}</td>)}</tr>)}</tbody></table></div>}
      <div className="panel-foot">{selected.length} из 4 моделей{selected.length >= 2 && <><span>· ¹ По текущему сценарию экономики каждой модели</span><span className="compare-scroll-tip">Прокрутите таблицу, чтобы увидеть остальные модели.</span></>}</div>
    </section></div>;
}
