import assert from "node:assert/strict";
import { test } from "node:test";
import { demoJobs, demoModels, demoSources, defaultResearch } from "../src/data/demo";
import { calculateFinance, classify, csvCell, financeForecast, score, scoreBreakdown } from "../src/domain/calculations";
import { advanceJob, currentElapsed, jobProgress, selectResearchModels } from "../src/domain/research";
import { defaultWeights, researchSchema, type Job } from "../src/domain/schema";

test("demo catalog preserves origin and traceability for every criterion", () => {
  assert.equal(demoModels.length, 36);
  assert.equal(new Set(demoModels.map(model => model.id)).size, 36);
  assert.deepEqual(["passed", "review", "rejected"].map(status => demoModels.filter(model => classify(model.checks) === status).length), [22, 8, 6]);
  for (const model of demoModels) {
    assert.equal(model.origin, "demo");
    assert.equal(model.checks.length, 5);
    for (const check of model.checks) assert.ok(check.sourceIds.every(id => demoSources.some(source => source.id === id && source.modelId === model.id && source.origin === "demo")));
  }
});

test("one rejection takes precedence over missing evidence and incomplete checks never pass", () => {
  const model = demoModels[0];
  assert.equal(classify(model.checks.slice(0, 4)), "review");
  assert.equal(classify(model.checks.map((check, index) => ({ ...check, result: index === 1 ? "review" : index === 2 ? "rejected" : "passed" }))), "rejected");
});

test("weights apply to all six factors and preserve rounding", () => {
  const model = demoModels[0];
  assert.equal(score(model, defaultWeights), 91);
  assert.equal(score(model, [100, 0, 0, 0, 0, 0]), model.scores[0]);
  assert.equal(Math.round(scoreBreakdown(model, defaultWeights).reduce((sum, item) => sum + (item.contribution ?? 0), 0)), score(model, defaultWeights));
});

test("finance separates operating performance, CAC and launch cash", () => {
  const input = { price: 120, customers: 25, fixed: 2400, variable: 20, cac: 150, capital: 12000 };
  assert.deepEqual(calculateFinance(input), { revenue: 3000, result: 100, variableCost: 500, acquisition: 3750, cashFirstMonth: -15650, breakEven: 24, payback: 1.5 });
  assert.equal(calculateFinance({ ...input, price: 20 }).breakEven, null);
  assert.equal(calculateFinance({ ...input, price: 20, fixed: 0 }).breakEven, 0);
  assert.equal(calculateFinance({ ...input, price: 19, fixed: 0 }).payback, null);
  assert.equal(calculateFinance({ ...input, fixed: 2401 }).breakEven, 25);
});

test("forecast uses monthly churn and keeps unprofitable payback undefined", () => {
  const assumptions = { price: 49, customers: 8, fixed: 210, variable: 7, cac: 35, capital: 450, monthlyChurn: 10 };
  const forecast = financeForecast(assumptions);
  assert.equal(forecast.annualRevenue, 4704);
  assert.equal(forecast.ltv, 420);
  assert.equal(forecast.funding, 604);
  assert.equal(forecast.breakEven, 5);
  assert.equal(financeForecast({ ...assumptions, monthlyChurn: 0 }).ltv, null);
  assert.equal(financeForecast({ ...assumptions, price: 6 }).projectPayback, null);
});

test("research combines topic, country, audience, status, budget and limit", () => {
  const input = { ...defaultResearch, topic: "закупок", market: "США" as const, audience: "B2B" as const, limit: 1, maxBudget: 12000, minScore: 90, strict: true };
  assert.deepEqual(selectResearchModels(demoModels, input, defaultWeights).map(model => model.id), ["vr-001"]);
  assert.equal(selectResearchModels(demoModels, { ...input, maxBudget: 100 }, defaultWeights).length, 0);
  assert.equal(selectResearchModels(demoModels, { ...defaultResearch, topic: "CareTimber", excludeCis: true }, defaultWeights).length, 0);
  assert.equal(selectResearchModels(demoModels, { ...defaultResearch, topic: "CareTimber", excludeCis: false }, defaultWeights).length, 1);
  assert.equal(researchSchema.safeParse({ ...input, minScore: 101 }).success, false);
});

test("research clock handles queue, pause, failure and review on completion", () => {
  const job: Job = { ...demoJobs[0], status: "queued", elapsed: 0, started: 1000, resultIds: ["vr-023"] };
  assert.equal(advanceJob(job, 1200, demoModels).status, "queued");
  assert.equal(advanceJob(job, 1500, demoModels).status, "running");
  assert.equal(jobProgress(job, 3500), 1);
  assert.equal(currentElapsed({ ...job, status: "paused", elapsed: 1200, started: null }, 12000), 1200);
  assert.equal(advanceJob(job, 10000, demoModels).status, "review");
  assert.equal(advanceJob({ ...job, query: { ...job.query, scenario: "error" } }, 5000, demoModels).status, "error");
});

test("CSV escapes formulas, quotes and separators", () => {
  assert.equal(csvCell(' "модель"; аналог'), '" ""модель""; аналог"');
  assert.equal(csvCell("=1+1"), `"'=1+1"`);
  assert.equal(csvCell(-12), '"-12"');
});
