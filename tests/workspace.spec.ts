import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("overview, every main route, health, invalid route and browser diagnostics", async ({ page }) => {
  const exceptions: string[] = [];
  const network: string[] = [];
  page.on("pageerror", error => exceptions.push(error.message));
  page.on("console", message => { if (message.type() === "error") exceptions.push(message.text()); });
  page.on("requestfailed", request => { if (!request.failure()?.errorText.includes("ABORTED")) network.push(request.url()); });
  page.on("response", response => { if (response.status() >= 400 && response.request().resourceType() !== "document") network.push(`${response.status()} ${response.url()}`); });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Радар возможностей");
  await expect(page.getByRole("table")).toBeVisible();
  const links = [["Исследования", "Радар"], ["Бизнес-модели", "Бизнес-модели"], ["Сравнение", "Сравнение"], ["Мои проекты", "Мои проекты"], ["На проверке", "На проверке", "Бизнес-модели"], ["Отклонённые", "Отклонённые модели", "Бизнес-модели"], ["История исследований", "История исследований", "Исследования"], ["Источники", "Источники", "Исследования"], ["Настройки", "Настройки"], ["Помощь", "Помощь"]];
  const nav = page.getByRole("navigation", { name: "Разделы VentureRadar" });
  for (const [label, heading, group] of links) {
    const link = nav.getByRole("link", { name: label, exact: true });
    if (group && !(await link.isVisible())) await nav.getByRole("button", { name: `Подразделы «${group}»` }).click();
    await link.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
  }
  expect(exceptions).toEqual([]);
  expect(network).toEqual([]);
  const health = await page.request.get("/api/health");
  expect(health.ok()).toBe(true);
  expect(await health.json()).toMatchObject({ status: "ok", origin: "demo" });
  for (const route of ["/invalid-page", "/models/missing-model"]) {
    const response = await page.goto(route);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Страница не найдена" })).toBeVisible();
  }
});

test("catalog filters, sort, pagination, columns, resizing, search, CSV and back", async ({ page }) => {
  await page.goto("/models");
  const table = page.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(11);
  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect(page).toHaveURL(/page=2/);
  await page.getByRole("button", { name: "Бюджет", exact: true }).click();
  await expect(page).toHaveURL(/sort=budget.desc/);
  await expect(table.getByRole("row").nth(1)).toContainText("Кредитный агрегатор");
  await page.getByText("Столбцы", { exact: true }).click();
  await page.getByLabel("Оценка аналога", { exact: true }).check();
  await page.getByLabel("Закрепить модель").check();
  await page.getByText("Столбцы", { exact: true }).click();
  const column = table.getByRole("columnheader", { name: /Бизнес-модель/ });
  const firstWidth = Number.parseFloat(await column.evaluate(el => (el as HTMLElement).style.width));
  await page.getByRole("button", { name: "Ширина столбца Бизнес-модель" }).press("ArrowRight");
  expect(Number.parseFloat(await column.evaluate(el => (el as HTMLElement).style.width))).toBeGreaterThan(firstWidth);
  await page.getByText("Фильтры", { exact: true }).click();
  await page.getByLabel("Статус отбора").selectOption("passed");
  await page.getByText("Фильтры", { exact: true }).click();
  await page.getByRole("searchbox", { name: "Поиск по бизнес-моделям" }).fill("закупок");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(page).toHaveURL(/status=passed/);
  const csv = page.waitForEvent("download");
  await page.getByRole("button", { name: "Экспорт CSV" }).click();
  expect((await csv).suggestedFilename()).toBe("ventureradar-demo-models.csv");
  await table.getByRole("link", { name: /Автоматизация закупок/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Автоматизация закупок");
  await page.goBack();
  await expect(page.getByRole("searchbox")).toHaveValue("закупок");
  await page.getByRole("searchbox").fill("xyz123none");
  await expect(page.getByRole("heading", { name: "Модели не найдены" })).toBeVisible();
});

test("bulk comparison, difference mode and favorites survive reload", async ({ page }) => {
  await page.goto("/models?status=passed");
  await page.getByRole("checkbox", { name: "Выбрать Автоматизация закупок" }).check();
  await page.getByRole("checkbox", { name: "Выбрать Контроль качества поддержки" }).check();
  await page.getByRole("button", { name: "В избранное", exact: true }).click();
  await expect(page.getByRole("button", { name: "Избранное: Контроль качества поддержки" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Сравнить", exact: true }).click();
  await page.getByRole("link", { name: "К сравнению" }).click();
  await expect(page.getByRole("columnheader", { name: /Автоматизация закупок/ })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Уверенность" })).toBeVisible();
  await page.getByLabel("Только различия").check();
  await expect(page.getByRole("rowheader", { name: "Уверенность" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("columnheader", { name: /Контроль качества поддержки/ })).toBeVisible();
});

test("research launch, pause, resume, results, errors and retry", async ({ page }) => {
  await page.goto("/radar");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Введите тему" })).toBeVisible();
  await page.getByLabel("Тема исследования").fill("автоматизация закупок");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  await expect(page).toHaveURL(/job=/);
  const job = page.getByRole("region", { name: "Ход исследования" });
  await job.getByRole("button", { name: "Приостановить" }).click();
  await expect(job.getByText("Приостановлено", { exact: true })).toBeVisible();
  await job.getByRole("button", { name: "Продолжить" }).click();
  await expect(job.getByRole("link", { name: /Автоматизация закупок/ })).toBeVisible({ timeout: 14000 });
  await page.getByLabel("Демо-сценарий").selectOption("error");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  await expect(job.getByRole("alert")).toContainText("Демонстрационный сбой", { timeout: 8000 });
  await job.getByRole("button", { name: "Повторить исследование" }).click();
  await job.getByRole("button", { name: "Отменить" }).click();
  await expect(job.getByText("Отменено", { exact: true })).toBeVisible();
});

test("deep research filtering yields an honest empty result", async ({ page }) => {
  await page.goto("/radar");
  await page.getByLabel("Тема исследования").fill("закупок");
  await page.getByRole("radio", { name: /Расширенное исследование/ }).check();
  await page.getByLabel("Тип клиента").selectOption("B2C");
  await page.getByRole("button", { name: "Запустить исследование" }).click();
  await expect(page.getByRole("heading", { name: "Совпадений нет" })).toBeVisible({ timeout: 16000 });
});

test("model tabs, finance calculation, launch checklist and manual review", async ({ page }) => {
  await page.goto("/models/vr-001?tab=economy");
  await page.getByLabel("Подписка на клиента, USD/мес.").fill("200");
  await page.getByLabel("Платящие клиенты").fill("20");
  await expect(page.getByTestId("revenue")).toHaveText(/\$4\s000/);
  await page.reload();
  await expect(page.getByTestId("revenue")).toHaveText(/\$4\s000/);
  await page.getByRole("link", { name: "План запуска", exact: true }).click();
  await page.getByLabel("Определить профиль покупателя").check();
  await expect(page.getByText("1 из 14 задач")).toBeVisible();
  await page.getByRole("link", { name: "Рынок и конкуренты" }).click();
  await expect(page.getByRole("heading", { name: "Альтернативы для покупателя" })).toBeVisible();
  await page.getByRole("link", { name: "Риски", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Реестр рисков" })).toBeVisible();
  await page.getByRole("navigation", { name: "Разделы карточки" }).getByRole("link", { name: "Источники" }).click();
  await page.getByRole("link", { name: "Открыть оригинал" }).first().click();
  await expect(page.getByRole("heading", { name: "Связанное утверждение" })).toBeVisible();
  await page.goto("/models/vr-023?tab=criteria");
  await page.getByRole("button", { name: "Пересмотреть" }).last().click();
  await page.getByLabel("Результат проверки").selectOption("rejected");
  await page.getByLabel("Причина решения").fill("В сценарии аналог ниже условного порога");
  await page.getByRole("button", { name: "Сохранить решение" }).click();
  await expect(page.getByText("Пересмотрено вручную", { exact: false })).toBeVisible();
  await page.goto("/rejected");
  await expect(page.getByRole("link", { name: "Управление доступами подрядчиков" })).toBeVisible();
});

test("score weights, profile settings and presets are stored", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("Целевые рынки запуска").fill("Германия и Франция");
  await page.getByRole("button", { name: "Сохранить профиль" }).click();
  await page.getByRole("navigation", { name: "Разделы настроек" }).getByRole("link", { name: "Venture Score" }).click();
  await page.getByLabel("Первая продажа за 90 дней").fill("100");
  await expect(page.getByRole("button", { name: "Сохранить веса" })).toBeDisabled();
  for (const label of ["Подтверждённый спрос", "Простота MVP", "Доступ к клиентам", "Экономика бизнеса", "Конкурентное преимущество"]) await page.getByLabel(label).fill("0");
  await page.getByRole("button", { name: "Сохранить веса" }).click();
  await expect(page.getByText("Веса сохранены, рейтинг пересчитан")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Первая продажа за 90 дней")).toHaveValue("100");
  await page.getByRole("link", { name: /Автоматизация закупок/ }).click();
  await expect(page.locator(".vr-dossier-verdict").getByRole("button", { name: /Venture Score.*93/ })).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "Критерии отбора" }).click();
  await page.getByLabel("Режим поиска по умолчанию").selectOption("deep");
  await page.getByLabel("Название профиля исследования").fill("Проверка SaaS");
  await page.getByRole("button", { name: "Сохранить набор" }).click();
  await expect(page.getByRole("button", { name: "Применить" })).toBeVisible();
  await page.getByRole("link", { name: "Профиль собственника" }).click();
  await expect(page.getByLabel("Целевые рынки запуска")).toHaveValue("Германия и Франция");
  await page.goto("/radar");
  await expect(page.getByRole("radio", { name: /Расширенное исследование/ })).toBeChecked();
});

test("project status, rejection reason, tasks, comments, history and Kanban", async ({ page }) => {
  await page.goto("/models/vr-002");
  await page.getByRole("button", { name: "Добавить в проекты" }).click();
  await page.getByRole("link", { name: "Открыть проект" }).click();
  await page.getByLabel("Статус проекта").selectOption("Проверяется спрос");
  await page.getByLabel("Новая задача").fill("Созвон с руководителем поддержки");
  await page.getByRole("button", { name: "Добавить задачу" }).click();
  await page.getByLabel("Созвон с руководителем поддержки").check();
  await page.getByLabel("Новый комментарий").fill("Проверили объём обращений");
  await page.getByRole("button", { name: "Сохранить комментарий" }).click();
  await page.getByLabel("Статус проекта").selectOption("Остановлено");
  await page.getByLabel("Причина остановки").fill("Пилот вышел за пределы бюджета");
  await page.getByRole("button", { name: "Остановить проект" }).click();
  await page.getByRole("link", { name: "Kanban" }).click();
  await expect(page.getByRole("heading", { name: /^Остановлено/ })).toBeVisible();
  await expect(page.getByText("Проверили объём обращений")).toBeVisible();
  await expect(page.getByText(/Причина остановки: Пилот/)).toBeVisible();
});

test("global keyboard search, mobile navigation and mobile catalog", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Поиск и команды" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Поисковый запрос" })).toBeFocused();
  await dialog.getByRole("combobox", { name: "Поисковый запрос" }).fill("PriceHarbor");
  await dialog.getByRole("option", { name: /Мониторинг цен конкурентов/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Мониторинг цен конкурентов");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Бизнес-модели" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Бизнес-модели");
  await expect(page.getByRole("table")).toBeHidden();
  await expect(page.getByRole("link", { name: /Автоматизация закупок/ })).toBeVisible();
  const filters = page.locator("details").filter({ has: page.getByText("Фильтры", { exact: true }) });
  await filters.locator("summary").click();
  const industryFilter = filters.getByLabel("Отрасль");
  await expect(industryFilter).toBeVisible();
  await industryFilter.selectOption("B2B SaaS");
  await expect(page).toHaveURL(/industry=B2B\+SaaS/);
  await expect(page.getByRole("link", { name: /Контроль качества поддержки/ })).toHaveCount(0);
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]);
});

test("axe WCAG checks on representative surfaces", async ({ page }) => {
  for (const path of ["/", "/radar", "/models", "/models/vr-001?tab=economy", "/settings?tab=score", "/sources"]) {
    await page.goto(path);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), path).toEqual([]);
  }
});
