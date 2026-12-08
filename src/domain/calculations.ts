import { criteria, scoreLabels, type Model, type Weights } from "./schema";

export function score(model: Model, weights: Weights) {
  if (model.origin === "live") return finalScore(model, weights) ?? 0;
  return Math.round(model.scores.reduce((total, value, i) => total + value * weights[i], 0) / 100);
}

export function finalScore(model: Model, weights: Weights): number | null {
  if (model.origin === "demo") return score(model, weights);
  const factors = model.live?.scoreFactors;
  if (model.live?.decisionScope === "legacy" || classify(model.checks) !== "passed" || !factors || factors.some(value => value === null)) return null;
  return Math.round(factors.reduce<number>((total, value, index) => total + (value ?? 0) * weights[index], 0) / 100);
}

export function budgetLabel(model: Model) {
  const range = model.live?.estimate?.budget;
  return model.origin === "demo" ? money(model.budget) : range ? `${money(range[0])}–${money(range[1])}` : "Нет данных";
}

export function budgetUpperBound(model: Model): number | undefined {
  return model.origin === "demo" ? model.budget : model.live?.estimate?.budget[1];
}

export function durationLabel(model: Model) {
  const range = model.live?.estimate?.days;
  return model.origin === "demo" ? day(model.days) : range ? `${range[0]}–${range[1]} дней` : "Нет данных";
}

export function classify(checks: Model["checks"]) {
  if (checks.some(check => check.result === "rejected")) return "rejected";
  if (checks.length !== criteria.length || checks.some(check => check.result === "review")) return "review";
  return "passed";
}

export function uniqueOpportunities(models: Model[]) {
  const opportunities = new Map<string, Model>();
  const priorities = { passed: 2, review: 1, rejected: 0 };
  for (const model of models) {
    const key = model.live?.niche || model.id;
    const existing = opportunities.get(key);
    if (!existing || priorities[classify(model.checks)] > priorities[classify(existing.checks)]) opportunities.set(key, model);
  }
  return [...opportunities.values()];
}

export function scoreBreakdown(model: Model, weights: Weights) {
  return scoreLabels.map((label, index) => {
    const value = model.origin === "live" ? model.live?.scoreFactors?.[index] ?? null : model.scores[index];
    return { label, value, weight: weights[index], contribution: value == null ? null : value * weights[index] / 100 };
  });
}

export type FinanceInput = { price: number; customers: number; fixed: number; variable: number; cac: number; capital: number; monthlyChurn?: number };

export function calculateFinance({ price, customers, fixed, variable, cac, capital }: FinanceInput) {
  const revenue = price * customers;
  const variableCost = variable * customers;
  const result = revenue - fixed - variableCost;
  const margin = price - variable;
  return { revenue, result, variableCost, acquisition: cac * customers,
    cashFirstMonth: result - cac * customers - capital,
    breakEven: margin > 0 ? Math.ceil(fixed / margin) : fixed === 0 && margin === 0 ? 0 : null,
    payback: margin > 0 ? cac / margin : null };
}

export function financeForecast(input: FinanceInput) {
  const actual = calculateFinance(input);
  const margin = input.price - input.variable;
  const churn = (input.monthlyChurn ?? 0) / 100;
  const funding = Math.max(0, -actual.cashFirstMonth);
  return { ...actual, annualRevenue: 12 * actual.revenue, annualResult: 12 * actual.result,
    ltv: margin > 0 && churn > 0 && churn <= 1 ? margin / churn : null,
    funding, projectPayback: actual.result > 0 ? (input.capital + actual.acquisition) / actual.result : null };
}

const usd = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
export const money = (value: number) => value < 0 ? `−$${usd.format(-value)}` : `$${usd.format(value)}`;
export const dateLabel = (value: string | null) => value ? new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value)) : "Дата неизвестна";
export const day = (value: number) => `${value} ${value % 100 >= 11 && value % 100 <= 14 ? "дней" : value % 10 === 1 ? "день" : [2, 3, 4].includes(value % 10) ? "дня" : "дней"}`;

export function csvCell(value: string | number) {
  const raw = String(value);
  const safe = typeof value === "string" && /^[\s]*[=+@-]|^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}
