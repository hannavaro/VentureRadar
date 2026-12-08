import { expect, test } from "@playwright/test";

test("LIVE provider settings and local secret handling", async ({ page, request }) => {
  const overview = await request.get("/api/live/settings/providers");
  expect(overview.ok()).toBeTruthy();
  const original = await overview.json();
  test.skip(original.openai.configured, "Use a clean local database for credential mutation tests");

  await page.goto("/settings?tab=models");
  await expect(page.getByRole("heading", { name: "OpenAI", exact: true })).toBeVisible();
  await expect(page.getByText("Ключ не добавлен")).toBeVisible();
  await expect(page.getByRole("button", { name: "Проверить подключение" })).toBeDisabled();

  const keyInput = page.getByLabel("API-ключ OpenAI");
  const invalid = "invalid-key-for-local-test";
  await keyInput.fill(invalid);
  await page.getByRole("button", { name: "Сохранить ключ" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Проверьте формат ключа OpenAI." })).toBeVisible();
  const fixture = ["sk", "devTestFixtureOnly", "temporary", "not-a-live-secret"].join("-");
  try {
    await keyInput.fill(fixture);
    await page.getByRole("button", { name: "Сохранить ключ" }).click();
    await expect(page.getByText("Требуется проверка", { exact: false })).toBeVisible();
    await expect(keyInput).toHaveValue("");
    const response = await request.get("/api/live/settings/providers");
    expect(await response.text()).not.toContain(fixture);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(fixture);
    await page.reload();
    await expect(page.getByRole("button", { name: "Заменить ключ" })).toBeVisible();
    const replacement = [fixture, "replacement"].join("-");
    await keyInput.fill(replacement);
    await page.getByRole("button", { name: "Заменить ключ" }).click();
    await expect(keyInput).toHaveValue("");
    expect(await (await request.get("/api/live/settings/providers")).text()).not.toContain(replacement);
    await page.getByRole("button", { name: "Удалить ключ" }).click();
    await expect(page.getByText("Ключ не добавлен")).toBeVisible();
  } finally {
    await request.post("/api/live/settings/providers/key", { data: { key: null } });
  }
  const rejected = await request.post("/api/live/settings/providers/key", { headers: { Origin: "https://example.com" }, data: { key: null } });
  expect(rejected.status()).toBe(403);
  const spend = await request.get("/api/live/settings/providers/usage");
  expect((await spend.json()).recent).toHaveLength(0);
});

test("operator chooses Codex MCP and can pause, resume and cancel the queue job", async ({ page }) => {
  await page.goto("/radar");
  const form = page.getByRole("heading", { name: "Параметры исследования" });
  await expect(form).toBeVisible();
  await page.getByLabel("AI-провайдер").selectOption("codex-mcp");
  await page.getByLabel("Тема исследования").fill("Проверка очереди VentureRadar");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  await expect(page.getByText("Ожидает подключения Codex", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Копировать команду для Codex" })).toBeVisible();
  await page.getByRole("button", { name: "Приостановить" }).click();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(page.getByText("Ожидает подключения Codex", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page.getByRole("button", { name: "Повторить исследование" })).toBeVisible();
});

test("LIVE settings fit both laptop and mobile layouts", async ({ page }) => {
  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.goto("/settings?tab=models");
    await expect(page.getByRole("heading", { name: "Codex MCP", exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.locator("main").screenshot({ path: `test-results/v3/providers-${width}.png`, animations: "disabled" });
  }
});

test("saved result opens a LIVE dossier and its original evidence", async ({ page }) => {
  const id = process.env.VENTURERADAR_MCP_JOB;
  test.skip(!id, "Run against a completed real MCP job");
  await page.goto(`/radar?job=${id}`);
  const result = page.locator(".job-results").getByRole("link", { name: /Wise/ });
  await expect(result).toHaveAttribute("href", /\/models\/live-/);
  await result.click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "Критерии отбора", exact: true }).click();
  const criterion = page.locator(".evidence-row").filter({ hasText: "Без кредитных, страховых рисков и хранения средств" });
  await expect(criterion.getByText("Не соответствует", { exact: true })).toBeVisible();
  const evidence = criterion.locator('a[href^="/sources?original="]').first();
  await expect(evidence).toBeVisible();
  await criterion.getByText("Цитаты из источников", { exact: true }).click();
  await expect(criterion.locator("blockquote").first()).toBeVisible();
  await page.screenshot({ path: "test-results/v3/mcp-live-dossier.png", animations: "disabled" });
  await evidence.click();
  await expect(page.getByRole("link", { name: "Открыть оригинал", exact: true })).toHaveAttribute("href", /https:\/\/wise\.com\//);
  await page.screenshot({ path: "test-results/v3/mcp-live-source.png", animations: "disabled" });
});

test("replayed OpenAI Typeform job opens the dossier and a confirmed citation", async ({ page }, context) => {
  const id = process.env.VENTURERADAR_OPENAI_JOB;
  test.skip(!id, "Run against a completed real OpenAI Typeform job");
  await page.setViewportSize({ width: 1366, height: 768 });
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(`/radar?job=${id}`);
  const result = page.locator(".job-results").getByRole("link", { name: /Typeform/ });
  await expect(result).toHaveAttribute("href", /\/models\/live-/);
  const dossier = await result.getAttribute("href");
  await result.click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".vr-dossier-status")).toContainText("Typeform");
  await page.screenshot({ path: context.outputPath("typeform-desktop.png"), animations: "disabled" });
  await page.getByRole("link", { name: "Критерии отбора", exact: true }).click();
  await expect(page.locator(".evidence-row")).toHaveCount(5);
  const criterion = page.locator(".evidence-row").filter({ hasText: "Регулярная выручка" });
  await expect(criterion.getByText("Подтверждено", { exact: true })).toBeVisible();
  await criterion.getByText("Цитаты из источников", { exact: true }).click();
  await expect(criterion.locator("blockquote").first()).toBeVisible();
  const valuation = page.locator(".evidence-row").filter({ hasText: /300 млн|оценка/i });
  await expect(valuation.getByText("Подтверждено", { exact: true })).toBeVisible();
  await valuation.getByText("Цитаты из источников", { exact: true }).click();
  await expect(valuation.locator("blockquote").first()).toContainText("$935 million");
  await page.screenshot({ path: context.outputPath("typeform-criteria.png"), animations: "disabled" });
  await criterion.locator('a[href^="/sources?original="]').first().click();
  await expect(page.getByRole("link", { name: "Открыть оригинал", exact: true })).toHaveAttribute("href", /^https:\/\/www\.typeform\.com\//);
  await page.screenshot({ path: context.outputPath("typeform-source.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${dossier}?tab=criteria`);
  await expect(page.locator(".evidence-row")).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: context.outputPath("typeform-mobile.png"), animations: "disabled" });
  expect(pageErrors).toEqual([]);
});

test("3.2 LIVE ranking shows the independently accepted Typeform dossier", async ({ page, request }, info) => {
  test.skip(!process.env.VENTURERADAR_V32_E2E, "Run against a 3.2 LIVE snapshot");
  const identifier = "live-2b4d1b9fb818137c300f6b55";
  const response = await request.get(`/api/live/models/${identifier}`);
  expect(response.ok()).toBeTruthy();
  const model = await response.json();
  expect(model.checks.map((check: {result: string}) => check.result)).toEqual(Array(5).fill("passed"));
  expect(model.live.scoreFactors).toEqual([68, 78, 71, 62, 59, 54]);
  await page.goto("/");
  const ranking = page.getByRole("region", { name: "Рейтинг бизнес-моделей" });
  const row = ranking.getByRole("row").filter({ hasText: model.name });
  await expect(row).toContainText("67");
  await page.screenshot({path: info.outputPath("v32-live-ranking.png"), animations: "disabled"});
  await page.goto(`/models/${identifier}?tab=criteria`);
  await expect(page.locator(".evidence-row")).toHaveCount(5);
  const legal = page.locator(".evidence-row").filter({hasText: "Законность и полностью онлайн-запуск"});
  await legal.getByText("Цитаты из источников").click();
  await expect(legal.locator("blockquote").first()).toBeVisible();
  await page.screenshot({path: info.outputPath("v32-live-criteria.png"), animations: "disabled"});
  await page.goto(`/models/${identifier}?tab=history`);
  await expect(page.getByRole("heading", {name: "История решений"})).toBeVisible();
  await expect(page.getByText(/Venture Score — → 67/).first()).toBeVisible();
});

test("3.2 Sol replay opens the Calendly dossier and its evidence", async ({ page }, info) => {
  const identifier = process.env.VENTURERADAR_V32_SOL_JOB;
  test.skip(!identifier, "Run against the saved real Sol result");
  await page.goto(`/radar?job=${identifier}`);
  const result = page.locator(".job-results").getByRole("link", {name: /Calendly/});
  await expect(result).toHaveAttribute("href", /\/models\/live-/);
  await result.click();
  await expect(page.locator(".vr-dossier-status")).toContainText("Calendly");
  await page.getByRole("link", {name: "Критерии отбора", exact: true}).click();
  await expect(page.locator(".evidence-row")).toHaveCount(5);
  const source = page.locator(".evidence-row a[href^='/sources?original=']").first();
  await expect(source).toBeVisible();
  await source.click();
  await expect(page.getByRole("link", {name: "Открыть оригинал", exact: true})).toHaveAttribute("href", /^https:\/\//);
  await page.screenshot({path: info.outputPath("v32-calendly-source.png"), animations: "disabled"});
});

test("3.2 model selection is free and the dossier exports PDF, XLSX and JSON", async ({ page, request }) => {
  test.skip(!process.env.VENTURERADAR_V32_E2E, "Run on the isolated 3.2 installation");
  const usage = await (await request.get("/api/live/settings/providers/usage")).json();
  await page.goto("/settings?tab=models");
  const primary = page.getByRole("combobox", {name: "Основная модель", exact: true});
  await expect(primary).toBeVisible();
  for (const id of ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra"]) {
    await primary.selectOption(id);
    await expect(primary).toHaveValue(id);
  }
  await page.getByRole("button", {name: "Сохранить настройки провайдеров"}).click();
  await expect(page.getByText("Настройки сохранены", {exact: true})).toBeVisible();
  await page.reload();
  await expect(primary).toHaveValue("gpt-6.2-astra");
  await page.getByText("Стоимость и доступность моделей").click();
  await expect(page.getByText(/\$8 вход \/ \$40 выход/)).toBeVisible();
  const astra = await request.post("/api/live/jobs", { data: {query: {topic: "Проверка подтверждения"}, provider: "openai", model: "gpt-6.2-astra"} });
  expect(astra.status()).toBe(422);
  expect(await (await request.get("/api/live/settings/providers/usage")).json()).toEqual(usage);
  await primary.selectOption("gpt-6.2-sol");
  await page.getByRole("button", {name: "Сохранить настройки провайдеров"}).click();
  await expect(page.getByText("Настройки сохранены", {exact: true})).toBeVisible();
  await page.goto("/models/live-2b4d1b9fb818137c300f6b55");
  const pdfDownload = page.waitForEvent("download");
  await page.getByRole("link", {name: "Досье PDF"}).click();
  expect((await pdfDownload).suggestedFilename()).toMatch(/\.pdf$/);
  await page.goto("/models");
  const xlsxDownload = page.waitForEvent("download");
  await page.getByRole("link", {name: "Каталог XLSX"}).click();
  expect((await xlsxDownload).suggestedFilename()).toMatch(/\.xlsx$/);
  const dossier = await request.get("/api/live/export/models/live-2b4d1b9fb818137c300f6b55/json");
  expect((await dossier.json()).score).toBe(67);
});

test("3.2 LIVE workspace persists and the scheduler creates a real Codex queue event", async ({ page, browser, request }) => {
  test.skip(!process.env.VENTURERADAR_V32_E2E, "Run on the isolated 3.2 installation");
  test.setTimeout(60_000);
  const id = "live-2b4d1b9fb818137c300f6b55";
  await page.goto(`/models/${id}`);
  const waitSave = page.waitForResponse(item => item.url().endsWith("/api/live/workspace") && item.request().method() === "POST");
  await page.getByRole("button", {name: "Добавить в проекты"}).click();
  expect((await waitSave).ok()).toBeTruthy();
  const other = await browser.newContext();
  try {
    const newPage = await other.newPage();
    await newPage.goto(new URL(`/models/${id}`, page.url()).href);
    await expect(newPage.getByRole("link", {name: "Открыть проект"})).toBeVisible();
  } finally { await other.close(); }
  await page.goto("/monitoring");
  await page.getByLabel("Тема", {exact: true}).fill("Контрольное расписание 3.2");
  await page.getByLabel("Первый запуск").fill(new Date(Date.now() - 15000).toISOString().slice(0, 16));
  await page.getByRole("button", {name: "Сохранить расписание"}).click();
  await expect(page.getByRole("link", {name: "Последнее задание"})).toBeVisible({timeout: 30000});
  await page.goto("/notifications");
  await expect(page.getByText(/По расписанию создано исследование.*Контрольное расписание 3.2/)).toBeVisible();
  await page.getByRole("button", {name: "Прочитать все"}).click();
  await expect(page.getByRole("heading", {name: "Непрочитанные · 0"})).toBeVisible();
  const usage = await request.get("/api/live/settings/providers/usage");
  expect((await usage.json()).recent).toHaveLength(0);
});
