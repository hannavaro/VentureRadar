"use client";

import { AlertTriangle, Banknote, CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { PanelHeader } from "@/components/ui";
import { financeForecast, money, type FinanceInput } from "@/domain/calculations";
import type { Model } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";

export const planStages = [
  { title: "Проверить спрос", range: "Дни 1–14", tasks: ["Определить профиль покупателя", "Провести 10 интервью о текущем процессе"], success: "Три покупателя описывают одинаковую регулярную проблему.", stop: "Проблема редко возникает или её уже решает доступный инструмент." },
  { title: "Найти первых клиентов", range: "Дни 15–24", tasks: ["Собрать список 40 целевых компаний", "Получить пять ответов от владельцев процесса"], success: "Три клиента готовы показать рабочий процесс.", stop: "После двух вариантов предложения нет отклика от целевых клиентов." },
  { title: "Проверить готовность платить", range: "Дни 25–35", tasks: ["Согласовать ожидаемый результат и цену пилота", "Зафиксировать критерий успеха с клиентом"], success: "Два клиента согласовали цену и условия пилота письменно.", stop: "После теста двух цен клиенты соглашаются только на бесплатное использование." },
  { title: "Собрать MVP", range: "Дни 36–60", tasks: ["Автоматизировать один повторяемый процесс", "Проверить сценарий на учебных или согласованных данных"], success: "Клиент самостоятельно завершает основной сценарий.", stop: "Критическая интеграция требует затрат за пределами бюджета." },
  { title: "Запустить пилот", range: "Дни 61–72", tasks: ["Подключить первую команду", "Собрать показатели за полный цикл использования"], success: "Команда повторно использует MVP в следующем рабочем цикле.", stop: "Продукт создаёт для команды больше работы, чем текущий процесс." },
  { title: "Получить первую оплату", range: "Дни 73–82", tasks: ["Отправить счёт по согласованному тарифу", "Зафиксировать поступившую оплату и срок продления"], success: "Первый счёт оплачен клиентом.", stop: "Тестовые клиенты отказываются оплачивать пилот после демонстрации результата." },
  { title: "Решить, продолжать ли работу", range: "Дни 83–90", tasks: ["Сверить расходы с бюджетом и проверить юнит-экономику", "Зафиксировать решение и основания в проекте"], success: "Есть платящий клиент и следующий проверяемый этап.", stop: "Нет первой оплаты и жизнеспособной гипотезы о повторной продаже." },
];

export function LaunchPlan({ model }: { model: Model }) {
  const { state, togglePlan } = useWorkspace();
  const stages = model.live?.plan ?? planStages;
  const selected = state.plan[model.id] ?? [];
  const total = stages.reduce((sum, stage) => sum + stage.tasks.length, 0);
  return <section className="panel"><PanelHeader title="План запуска на 90 дней" description={model.reason + "."} actions={<span className="status status-passed"><CheckCircle2 size={14} />{selected.length} из {total} задач</span>} />
    {model.live?.analysisStatus === "queued" && <p className="panel-pad muted">Углублённый разбор прежнего задания можно запустить заново через Радар. Ниже предварительный план проверки.</p>}
    {model.live?.analysis && <div className="panel-pad form-stack"><h3>Гипотезы для платного пилота</h3><dl className="facts">
      <div><dt>Спрос</dt><dd>{model.live.analysis.demandHypothesis}</dd></div><div><dt>Первый покупатель</dt><dd>{model.live.analysis.buyerHypothesis}</dd></div>
      <div><dt>Платный пилот</dt><dd>{model.live.analysis.firstPaidPilot}</dd></div><div><dt>Проверка</dt><dd>{model.live.analysis.experiment}</dd></div>
      <div><dt>Условие остановки</dt><dd>{model.live.analysis.stopCondition}</dd></div></dl><p>Требует проверки: {model.live.analysis.missingEvidence.join(" · ")}</p></div>}
    <ol className="plan-list">{stages.map((stage, index) => <li className="plan-stage" key={stage.title}><span className="criterion-number">{String(index + 1).padStart(2, "0")}</span><div className="form-stack"><div><small>{stage.range}</small><h3>{stage.title}</h3></div><div className="task-list">{stage.tasks.map((task, position) => {
      const id = `${index}-${position}`;
      return <label className="check-line" key={id}><input type="checkbox" checked={selected.includes(id)} onChange={() => togglePlan(model.id, id)} /><span>{task}</span></label>;
    })}</div><div className="plan-signals"><p><strong>Успех</strong> {stage.success}</p><p><strong>Остановка</strong> {stage.stop}</p></div></div></li>)}</ol>
  </section>;
}

export function defaultFinance(model: Model): FinanceInput {
  if (model.origin === "live") return { price: model.live?.tariff.value ?? 0, customers: 0, fixed: 0, variable: 0, cac: 0, capital: model.live?.estimate?.budget[0] ?? 0 };
  return { price: model.live?.tariff.value ?? Math.max(49, Math.round(model.budget / 100) - 1), customers: 25, fixed: Math.round(model.budget / 5), variable: Math.max(8, Math.round(model.budget / 750)), cac: Math.round(model.budget / 85), capital: model.budget };
}

const financeFields = [
  ["price", "Подписка на клиента, USD/мес."], ["customers", "Платящие клиенты"], ["fixed", "Постоянные расходы, USD/мес."], ["variable", "Переменные расходы на клиента, USD/мес."], ["cac", "Привлечение клиента (CAC), USD"], ["capital", "Первоначальный бюджет, USD"],
  ["monthlyChurn", "Отток клиентов, % в месяц"],
] as const;

export function Economy({ model }: { model: Model }) {
  const { state, setFinance, sources } = useWorkspace();
  const [scenario, setScenario] = useState<"base" | "downside" | "upside">("base");
  const base = state.finance[model.id] ?? defaultFinance(model);
  const caseKey = scenario === "base" ? model.id : `${model.id}:${scenario}`;
  const scenarios = [
    { key: "downside", label: "Пессимистичный", value: { ...base, price: Math.round(base.price * .8), customers: Math.floor(base.customers * .65), cac: Math.round(base.cac * 1.3) } },
    { key: "base", label: "Базовый", value: base },
    { key: "upside", label: "Оптимистичный", value: { ...base, price: Math.round(base.price * 1.15), customers: Math.round(base.customers * 1.3), fixed: Math.round(base.fixed * 1.4) } },
  ] as const;
  const current = state.finance[caseKey] ?? scenarios.find(item => item.key === scenario)?.value ?? base;
  const estimate = model.live?.estimate;
  const { revenue, result, breakEven, acquisition, cashFirstMonth, payback, annualRevenue, projectPayback, funding, ltv } = financeForecast(current);
  const months = (value: number | null) => value === null ? "Недостижима" : `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} мес.`;
  return <div className="split-layout"><section className="panel"><PanelHeader title="Финансовый калькулятор" description={model.live?.financeReason ?? "Расчёт в USD. Значения — демонстрационные предположения."} /><div className="panel-pad form-stack">{model.live && <p>Клиенты, расходы и CAC — изменяемые допущения. {sources.filter(source => model.live?.tariff.sourceIds?.includes(source.id)).map(source => <a className="text-link" key={source.id} href={source.url}>Источник тарифа</a>)}</p>}<div className="actions" role="group" aria-label="Сценарии экономики">{scenarios.map(({ key, label, value }) => <button key={key} className="button small" aria-pressed={key === scenario} onClick={() => {
    const savedKey = key === "base" ? model.id : `${model.id}:${key}`;
    if (!state.finance[savedKey]) setFinance(savedKey, value);
    setScenario(key);
  }}>{label}</button>)}</div><div className="field-grid">{financeFields.map(([key, label]) => <label className="field" key={key}><span>{label}</span><input type="number" min="0" max={key === "monthlyChurn" ? 100 : 1_000_000_000} value={current[key] ?? ""} onChange={event => setFinance(caseKey, { ...current, [key]: Math.min(key === "monthlyChurn" ? 100 : 1_000_000_000, Math.max(0, Number(event.target.value))) })} /></label>)}</div>{model.monetization !== "Подписка" && <p className="callout warning"><AlertTriangle size={17} />Для этой модели используйте в поле подписки предполагаемый месячный доход на клиента.</p>}</div></section>
    <section className="panel finance-result"><PanelHeader title="Прогноз экономики" description="До налогов. Годовой прогноз предполагает постоянный объём продаж." /><dl className="result-list" aria-live="polite"><div><dt>Выручка в месяц</dt><dd data-testid="revenue">{money(revenue)}</dd></div><div><dt>Выручка в год</dt><dd>{money(annualRevenue)}</dd></div><div><dt>Операционный результат в месяц</dt><dd className={result < 0 ? "error-text" : "positive"}>{money(result)}</dd></div><div><dt>Точка безубыточности</dt><dd>{breakEven === null ? "Недостижима" : `${breakEven} клиентов`}</dd></div><div><dt>Затраты на привлечение</dt><dd>{money(acquisition)}</dd></div><div><dt>Денежный результат запуска</dt><dd>{money(cashFirstMonth)}</dd></div><div><dt>Потребность в финансировании запуска</dt><dd>{money(funding)}</dd></div><div><dt>Окупаемость CAC</dt><dd>{months(payback)}</dd></div><div><dt>Окупаемость запуска</dt><dd>{months(projectPayback)}</dd></div><div><dt>Прогноз LTV по валовой марже</dt><dd>{ltv === null ? "Нужны положительная маржа и отток" : money(ltv)}</dd></div></dl><div className="panel-foot"><Banknote size={15} />Стартовый результат учитывает бюджет и CAC для всех клиентов.</div></section>{model.live && <section className="panel panel-pad form-stack"><h2>Допущения запуска</h2>{estimate ? <><p>{estimate.assumption} Команда · {estimate.team}. {estimate.ownerBudget !== null && `Ограничение владельца · ${money(estimate.ownerBudget)}.`}</p><ul>{estimate.scope.map(item => <li key={item.task}>{item.task} · {item.hours.join("–")} ч</li>)}</ul></> : <p>Пока недостаточно данных о минимальном продукте для расчёта бюджета и срока.</p>}</section>}</div>;
}

export function ModelRisks({ model }: { model: Model }) {
  const risks = [
    ["Юридические", model.checks[0].result === "passed" ? "Средний" : "Высокий", "Условия обработки данных и обязательные разрешения зависят от страны запуска.", "Уточнить юрисдикцию и проверить договор до подключения данных клиента."],
    ["Технические", model.days > 55 ? "Высокий" : "Средний", "Срок MVP зависит от объёма интеграций и доступности исходных данных.", "Зафиксировать одну интеграцию и выполнить тест на ограниченной выборке."],
    ["Финансовые", model.budget > 20_000 ? "Высокий" : "Средний", "Затраты могут вырасти раньше, чем появится регулярная выручка.", "Согласовать предельный бюджет и цену пилота до основной разработки."],
    ["Конкурентные", "Средний", "Покупатель сравнивает продукт с альтернативами, включая существующий процесс.", "Проверить, превышают ли издержки текущего процесса стоимость пилота."],
    ["Операционные", model.days > 65 ? "Высокий" : "Низкий", "Команда может тратить больше времени на подключение и поддержку, чем запланировано.", "Измерить затраты времени на двух внедрениях и прописать границы поддержки."],
  ];
  return <section className="panel"><PanelHeader title="Реестр рисков" description={model.live ? "Гипотезы о рисках для проверки перед пилотом." : "Оценки отражают условия демонстрационного сценария."} />{risks.map(([title, severity, desc, mitigation]) => <article className="evidence-row" key={title}><span className="criterion-number"><AlertTriangle size={17} /></span><div className="evidence-content"><h3>{title}</h3><p>{desc}</p><p><strong>Снижение риска.</strong> {mitigation}</p></div><span className={`status status-${severity === "Высокий" ? "review" : "neutral"}`}>{severity}</span></article>)}</section>;
}
