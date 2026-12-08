import { classify, score } from "./calculations";
import { researchSteps, type Job, type Model, type ResearchInput, type Weights } from "./schema";

const ignored = new Set(["для", "про", "как", "модели", "модель", "поиск", "рынок", "бизнес", "новый", "найти", "сервисы"]);

export function selectResearchModels(models: Model[], input: ResearchInput, weights: Weights) {
  const tokens = input.topic.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 2 && !ignored.has(word));
  return models.filter(model => {
    const text = `${model.name} ${model.analog} ${model.industry} ${model.market} ${model.problem} ${model.buyer} ${model.mechanism} ${model.reason} ${model.audience}`.toLowerCase();
    return tokens.some(word => text.includes(word)) &&
      (!input.industry || input.industry === model.industry) && (!input.market || input.market === model.market) &&
      (!input.audience || input.audience === model.audience) && (!input.monetization || input.monetization === model.monetization) &&
      (!input.excludeCis || model.market !== "Казахстан") && (!input.strict || classify(model.checks) === "passed") &&
      (!input.maxBudget || model.budget <= input.maxBudget) && score(model, weights) >= input.minScore;
  }).sort((a, b) => score(b, weights) - score(a, weights)).slice(0, input.limit);
}

export const isActive = (job: Job) => job.status === "queued" || job.status === "running";
export function jobDuration(job: Job) { return job.query.mode === "deep" ? 11900 : 7700; }
export function currentElapsed(job: Job, now: number) {
  return job.elapsed + (isActive(job) && job.started !== null ? Math.max(0, now - job.started) : 0);
}
export function jobProgress(job: Job, now: number) {
  if (job.status === "complete" || job.status === "review") return researchSteps.length;
  return Math.min(researchSteps.length, Math.max(0, Math.floor((currentElapsed(job, now) - 450) / (jobDuration(job) / researchSteps.length))));
}

export function advanceJob(job: Job, now: number, models: Model[]): Job {
  if (!isActive(job)) return job;
  const elapsed = currentElapsed(job, now);
  if (job.query.scenario === "error" && elapsed >= 450 + jobDuration(job) * 1.55 / researchSteps.length) {
    return { ...job, elapsed, status: "error", started: null, error: "Демонстрационный сбой на этапе сбора источников. Повторите запуск." };
  }
  if (elapsed >= jobDuration(job) + 450) {
    const needsReview = models.some(model => job.resultIds.includes(model.id) && classify(model.checks) === "review");
    return { ...job, elapsed, status: needsReview ? "review" : "complete", started: null };
  }
  return job.status === "queued" && elapsed >= 450 ? { ...job, status: "running" } : job;
}
