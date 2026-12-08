import { z } from "zod";

export const outcomes = ["passed", "review", "rejected"] as const;
export const outcomesText = { passed: "Прошла отбор", review: "На проверке", rejected: "Отклонена" };
export const criteria = [
  "Законность и полностью онлайн-запуск без своей лицензии до первого клиента",
  "Регулярная выручка",
  "Без кредитных, страховых рисков и хранения средств",
  "Без трейдинга и государственных сервисов",
  "Аналог с оценкой около $300 млн или выше",
] as const;

export const scoreLabels = ["Первая продажа за 90 дней", "Подтверждённый спрос", "Простота MVP", "Доступ к клиентам", "Экономика бизнеса", "Конкурентное преимущество"] as const;
const percentage = z.number().int().min(0).max(100);
export const weightsSchema = z.tuple([percentage, percentage, percentage, percentage, percentage, percentage]);
export const defaultWeights: Weights = [30, 20, 15, 15, 10, 10];
export type Weights = z.infer<typeof weightsSchema>;

export const projectStatuses = ["Избранное", "Запланирована проверка", "Проверяется спрос", "Разрабатывается MVP", "Первые клиенты", "Остановлено", "Масштабирование"] as const;
export const industries = ["B2B SaaS", "AI и данные", "E-commerce", "Кибербезопасность", "Образование", "Логистика", "HR Tech", "Финтех"] as const;
export const markets = ["США", "Великобритания", "Германия", "Канада", "Франция", "Нидерланды", "Австралия", "Швеция", "Сингапур", "ОАЭ", "Польша", "Бразилия", "Южная Корея", "Казахстан"] as const;
export const monetizations = ["Подписка", "Подписка + использование", "Лицензия", "Комиссия", "Разовая оплата"] as const;
export const confidenceLabels = { high: "Высокая", medium: "Средняя", low: "Низкая" };
export const originSchema = z.enum(["demo", "live"]);
const planStepSchema = z.object({ range: z.string(), title: z.string(), tasks: z.array(z.string()), success: z.string(), stop: z.string() });
const opportunitySchema = z.object({
  title: z.string(), buyer: z.string(), problem: z.string(), jurisdiction: z.string(),
  operations: z.array(z.string()), excludedOperations: z.array(z.string()),
  productEvidence: z.object({ sourceId: z.string(), quote: z.string() }),
  rules: z.array(z.object({ version: z.string(), basis: z.string(), url: z.url(), applicability: z.string(),
    exceptions: z.string(), effectiveEdition: z.string().nullable() })),
  moneyFlow: z.object({ payer: z.string(), processor: z.string(), recipient: z.string(), purpose: z.string(),
    thirdPartyFunds: z.boolean(), credit: z.boolean(), insurance: z.boolean() }),
  comparable: z.object({ company: z.string(), status: z.string(), missing: z.string() }),
});
const liveDetailsSchema = z.object({
  niche: z.string(), companySite: z.string(), location: z.string(), jurisdiction: z.string(), proofSourceId: z.string(),
  provider: z.enum(["legacy-local", "openai", "codex-mcp"]).optional(),
  providerResponseId: z.string().nullish(),
  workflowSourceId: z.string().optional(),
  scenario: z.enum(["startup", "mature"]).optional(),
  opportunity: opportunitySchema.nullish(),
  decisionScope: z.literal("legacy").optional(),
  analysisStatus: z.enum(["queued", "complete"]).optional(),
  analysis: z.object({ model: z.string(), demandHypothesis: z.string(), buyerHypothesis: z.string(),
    firstPaidPilot: z.string(), experiment: z.string(), stopCondition: z.string(), missingEvidence: z.array(z.string()) }).optional(),
  originalProduct: z.string().optional(),
  scoreFactors: z.array(percentage.nullable()).length(6).optional(),
  scoreEvidence: z.array(z.object({
    kind: z.string(), score: percentage.nullable(), rationale: z.string(), assumptions: z.array(z.string()),
    assertionType: z.enum(["fact", "inference", "estimate", "insufficient"]).optional(),
    missing: z.array(z.string()), confidence: z.enum(["medium", "low"]),
    evidence: z.array(z.object({ sourceId: z.string(), quote: z.string(), fragmentId: z.string() })),
  })).length(6).optional(),
  researchAnalysis: z.object({ title: z.string(), product: z.string(), buyer: z.string(), workflow: z.string(),
    revenue: z.string(), hypothesis: z.string(), firstPayment: z.string(), stopCondition: z.string(),
    criterionNotes: z.array(z.string()).length(5),
  }).nullish(),
  estimate: z.object({ budget: z.tuple([z.number(), z.number()]), days: z.tuple([z.number(), z.number()]), team: z.number(),
    ownerBudget: z.number().nullable(), assumption: z.string(), complexity: z.enum(["low", "medium", "high"]).optional(),
    scope: z.array(z.object({ task: z.string(), hours: z.tuple([z.number(), z.number()]) })) }).nullish(),
  searches: z.array(z.object({ provider: z.string(), query: z.string(), count: z.number(), status: z.string(), criterion: z.number(),
    reason: z.string().optional(), http: z.number().nullish(), url: z.string().optional(),
    sourceIds: z.array(z.string()).optional(), quoteStatus: z.string().optional() })).optional(),
  financialFacts: z.array(z.object({ kind: z.string(), amountMillions: z.number(), currency: z.string(), quote: z.string(), sourceId: z.string(), published: z.string().nullable() })).optional(),
  inferenceModel: z.string(), scoreReasons: z.array(z.string()).length(6), plan: z.array(planStepSchema),
  tariff: z.object({ value: z.number(), currency: z.literal("USD"), sourceIds: z.array(z.string()) }).partial(),
  financeReason: z.string(), competitors: z.array(z.object({ name: z.string(), market: z.string(), url: z.url(), reason: z.string() })),
});
export const modelSchema = z.object({
  origin: originSchema, id: z.string(), name: z.string(), analog: z.string(),
  industry: z.enum(industries), market: z.string(), audience: z.enum(["B2B", "B2C", "Не установлена"]),
  monetization: z.union([z.enum(monetizations), z.literal("Не установлена")]), valuation: z.number().nonnegative().nullable(),
  confidence: z.enum(["high", "medium", "low"]), scores: weightsSchema,
  budget: z.number().nonnegative(), days: z.number().int().positive(), date: z.iso.date(),
  buyer: z.string(), problem: z.string(), mechanism: z.string(), reason: z.string(),
  logoPath: z.string().regex(/^\/brand-assets\/[a-z\d_-]+\.(?:png|webp|svg)$/i).optional(),
  checks: z.array(z.object({ index: z.number().int().min(0).max(4), result: z.enum(outcomes), explanation: z.string(), sourceIds: z.array(z.string()),
    confidence: z.enum(["high", "medium", "low"]).optional(), missing: z.array(z.string()).optional(), contradictions: z.array(z.string()).optional(),
    evidence: z.array(z.object({ sourceId: z.string(), quote: z.string(), fragmentId: z.string().optional() })).optional(),
    date: z.string().optional(),
  })).length(5),
  live: liveDetailsSchema.optional(),
});
export type Model = z.infer<typeof modelSchema>;
export type Outcome = typeof outcomes[number];
export const sourceSchema = z.object({
  origin: originSchema, id: z.string(), modelId: z.string(), title: z.string(), url: z.string(),
  published: z.iso.date().nullable(), collected: z.iso.date(), kind: z.string(), claim: z.string(),
  confidence: z.enum(["high", "medium", "low"]), excerpt: z.string(),
  originalUrl: z.string().regex(/^https?:\/\//i).optional(), fetchStatus: z.string().optional(), sourceType: z.string().optional(),
  text: z.string().optional(),
});
export type Source = z.infer<typeof sourceSchema>;

export const researchSchema = z.object({
  topic: z.string().trim().min(3, "Введите не менее трёх символов").max(120),
  industry: z.union([z.literal(""), z.enum(industries)]),
  market: z.string().max(80),
  audience: z.enum(["", "B2B", "B2C"]), monetization: z.union([z.literal(""), z.enum(monetizations)]),
  excludeCis: z.boolean(), strict: z.boolean(), limit: z.number().int().min(1).max(36),
  maxBudget: z.number().int().min(0).max(1_000_000), minScore: percentage,
  mode: z.enum(["quick", "deep"]), scenario: z.enum(["standard", "error"]), jurisdiction: z.string().trim().max(100).optional(),
});
export type ResearchInput = z.infer<typeof researchSchema>;
export const researchStatuses = ["queued", "running", "paused", "complete", "cancelled", "error", "review"] as const;
export type ResearchStatus = typeof researchStatuses[number];
export const researchLabels: Record<ResearchStatus, string> = {
  queued: "В ожидании", running: "Выполняется", paused: "Приостановлено", complete: "Завершено", cancelled: "Отменено", error: "Ошибка", review: "Недостаточно данных",
};
export const searchLabels: Record<string, string> = {
  ok: "Есть результаты", empty: "Пустая выдача", unavailable: "Временно недоступен", blocked: "Доступ ограничен",
  limited: "Лимит запросов", configuration: "Проверьте конфигурацию", error: "Ошибка",
};
export const researchSteps = ["Поиск компаний", "Сбор источников", "Извлечение фактов", "Проверка критериев", "Анализ конкурентов", "Оценка перспективности", "Формирование карточек"];
export const jobSchema = z.object({
  provider: z.enum(["legacy-local", "openai", "codex-mcp", "demo"]).optional(),
  canReplay: z.boolean().optional(),
  origin: originSchema, id: z.string(), query: researchSchema, status: z.enum(researchStatuses), date: z.string(),
  elapsed: z.number().nonnegative(), started: z.number().nonnegative().nullable(), resultIds: z.array(z.string()),
  found: z.number().nonnegative(), error: z.string().nullish(),
  targetModelId: z.string().nullish(),
  progress: z.object({ step: z.number().int().min(0).max(7), discovered: z.number(), processed: z.number(), passed: z.number(),
    rejected: z.number(), review: z.number(), duplicates: z.number(), failed: z.number(), model: z.string(), analysisSeconds: z.number(),
    evidence: z.number().optional(),
    providers: z.record(z.string(), z.object({ attempts: z.number(), successful: z.number(), links: z.number(),
      lastStatus: z.string(), reason: z.string() })).optional(),
    jurisdiction: z.string(), companies: z.array(z.object({ company: z.string(), industry: z.string(), market: z.string(), profile_url: z.string() })),
    errors: z.array(z.object({ company: z.string(), code: z.string(), url: z.string().optional() })),
  }).optional(),
});
export type Job = z.infer<typeof jobSchema>;
