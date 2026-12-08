import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const target = Number(process.env.VENTURERADAR_PILOT_LIMIT || "1");
const topic = process.env.VENTURERADAR_PILOT_TOPIC ?? "International SaaS, AI, ecommerce, cybersecurity, hiring, marketing, logistics, education and B2B software";

test("runs a real job from Radar and opens its evidence", async ({ page, request }) => {
  test.setTimeout(1_200_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/radar?new=1");
  await expect(page.getByLabel("Режим данных")).toHaveValue("live");
  const inventory = await (await request.get("/api/live/settings/models")).json();
  expect(inventory.models, inventory.error).toContain(inventory.default);
  await page.getByLabel("Тема исследования").fill(topic);
  await page.getByLabel("Максимум результатов").fill(String(target));
  await page.getByLabel("Юрисдикция для запуска").fill("Россия");
  const pending = page.waitForResponse(response => response.url().endsWith("/api/live/jobs") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  const accepted = await pending;
  expect(accepted.status(), await accepted.text()).toBe(202);
  const { id } = await accepted.json();
  console.log(`LIVE job ${id}`);
  const getJob = async () => (await request.get(`/api/live/jobs/${id}`)).json();
  await expect.poll(async () => (await getJob()).status, { timeout: 1_100_000, intervals: [1000, 4000, 10000] }).toMatch(/^(complete|review|error)$/);
  const job = await getJob();
  expect(job.status, job.error).toMatch(/^(complete|review)$/);
  expect(job.found).toBeGreaterThanOrEqual(target >= 20 ? 20 : target);
  expect(job.progress.processed).toBeGreaterThanOrEqual(job.found);
  const detail = page.getByRole("region", { name: "Ход исследования" });
  await expect(detail.getByRole("link").first()).toBeVisible();
  await page.screenshot({ path: `test-results/live-radar-${id}.png`, fullPage: false });
  await detail.locator("a[href^='/models/']").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Источники", exact: true }).last().click();
  const proof = page.locator("main a[href^='/sources?original=']").first();
  await expect(proof).toBeVisible();
  await proof.click();
  await expect(page.getByRole("link", { name: "Открыть оригинал" })).toHaveAttribute("href", /^https?:\/\//);
  const snapshot = await (await request.get("/api/live/snapshot")).json();
  const models = snapshot.models.filter((model: { id: string }) => job.resultIds.includes(model.id));
  const sources = snapshot.sources.filter((source: { modelId: string }) => job.resultIds.includes(source.modelId));
  await mkdir("test-results", { recursive: true });
  await writeFile(`test-results/live-pilot-${id}.json`, JSON.stringify({ job, models, sources }, null, 2));
  await page.reload();
  await expect(page.getByRole("link", { name: "Открыть оригинал" })).toBeVisible();
  await page.getByLabel("Режим данных").selectOption("demo");
  await expect(page.getByLabel("Режим данных")).toHaveValue("demo");
  await page.goto("/history");
  await expect(page.locator(`a[href='/history?job=${id}']`)).toHaveCount(0);
  await page.getByLabel("Режим данных").selectOption("live");
  await expect(page.getByLabel("Режим данных")).toHaveValue("live");
  await expect(page.locator(`a[href='/history?job=${id}']`)).toBeVisible();
});

test("inspects saved LIVE data on laptop and mobile layouts", async ({ page, request }) => {
  const snapshot = await (await request.get("/api/live/snapshot")).json();
  const model = snapshot.models.find((item: { live?: { proofSourceId?: string } }) => item.live?.proofSourceId);
  expect(model).toBeTruthy();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.getByLabel("Режим данных")).toHaveValue("live");
  await expect(page.getByRole("region", { name: "Рейтинг бизнес-моделей" })).toBeVisible();
  await page.screenshot({ path: "test-results/live-dashboard-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/models/${model.id}?tab=criteria`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(model.name);
  await expect(page.getByRole("heading", { name: "Обязательный отбор" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "test-results/live-dossier-mobile.png" });
});

test("enforces the LIVE job lifecycle and rejects unsupported evidence", async ({ request }) => {
  const { models } = await (await request.get("/api/live/snapshot")).json();
  const data = { query: { topic: "Проверка очереди LIVE", limit: 1 } };
  expect((await request.post("/api/live/jobs", { data: { ...data, model: "missing:local-test" } })).status()).toBe(409);
  const headers = { "Idempotency-Key": randomUUID() };
  const first = await request.post("/api/live/jobs", { headers, data });
  expect(first.status()).toBe(202);
  const { id } = await first.json();
  const repeat = await request.post("/api/live/jobs", { headers, data });
  expect((await repeat.json()).id).toBe(id);
  for (const [action, expected] of [["pause", "paused"], ["resume", null], ["cancel", "cancelled"]] as const) {
    expect((await request.post(`/api/live/jobs/${id}/actions/${action}`, { data: {} })).status()).toBe(204);
    if (expected) expect((await (await request.get(`/api/live/jobs/${id}`)).json()).status).toBe(expected);
  }
  expect((await request.post(`/api/live/jobs/${id}/actions/resume`, { data: {} })).status()).toBe(409);
  if (models.length) {
    const revision = await request.post(`/api/live/models/${models[0].id}/checks/0`, {
      data: { result: "passed", explanation: "Непроверенный источник из теста", sourceIds: ["src-000000000000000000000000"] },
    });
    expect(revision.status()).toBe(409);
  }
});
