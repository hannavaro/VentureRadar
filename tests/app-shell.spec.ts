import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const sections = [
  ["Исследования", "Радар", "/radar"],
  ["История исследований", "История исследований", "/history", "Исследования"],
  ["Источники", "Источники", "/sources", "Исследования"],
  ["Бизнес-модели", "Бизнес-модели", "/models"],
  ["На проверке", "На проверке", "/review", "Бизнес-модели"],
  ["Отклонённые", "Отклонённые модели", "/rejected", "Бизнес-модели"],
  ["Сравнение", "Сравнение", "/compare"],
  ["Мои проекты", "Мои проекты", "/projects"],
  ["Настройки", "Настройки", "/settings"],
  ["Помощь", "Помощь", "/help"],
  ["Обзор", "Радар возможностей", "/"],
] as const;

const navName = "Разделы VentureRadar";
const themeLabel = "Тёмная тема";
const record = process.env.VENTURERADAR_RECORD === "1";
const demoDir = "docs/visual-review";
async function showForRecording(page: Page) {
  if (record) await page.waitForTimeout(820);
}

test("one AppShell through navigation, nested routes, filters, back, reload and mobile", async ({ browser, baseURL, storageState }, testInfo) => {
  test.setTimeout(110_000);
  const context = await browser.newContext({
    baseURL, storageState, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce",
    ...(record ? { recordVideo: { dir: testInfo.outputPath("recording"), size: { width: 1440, height: 900 } } } : {}),
  });
  const page = await context.newPage();
  let completed = false;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  const shell = page.locator("[data-app-shell]");
  const nav = page.getByRole("navigation", { name: navName, exact: true });
  const themeSwitch = page.getByRole("switch", { name: themeLabel });
  async function verify(title: string, theme = "dark") {
    await expect(shell).toHaveCount(1);
    await expect(shell).toHaveAttribute("data-theme", theme);
    await expect(nav).toHaveCount(1);
    await expect(nav.locator("[aria-current=page]")).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page.locator("a[href^='/design'], .vr-next, .workspace")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await showForRecording(page);
  }
  try {
    await page.goto("/");
    await verify("Радар возможностей", "light");
    await themeSwitch.click();
    await verify("Радар возможностей");
    await page.getByRole("button", { name: "Свернуть меню" }).click();
    await expect(shell).toHaveAttribute("data-collapsed", "true");
    await nav.getByRole("link", { name: "Исследования", exact: true }).click();
    await expect(shell).toHaveAttribute("data-collapsed", "true");
    await page.reload();
    await expect(shell).toHaveAttribute("data-collapsed", "true");
    await page.getByRole("button", { name: "Развернуть меню" }).click();
    await shell.evaluate(node => node.setAttribute("data-shell-probe", "mounted"));
    for (const [label, title, route, group] of sections) {
      const link = nav.getByRole("link", { name: label, exact: true });
      if (group && !(await link.isVisible())) await nav.getByRole("button", { name: `Подразделы «${group}»` }).click();
      await link.click();
      await expect(page).toHaveURL(new URL(route, baseURL).href);
      await verify(title);
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(shell).toHaveAttribute("data-shell-probe", "mounted");
    }

    await themeSwitch.click();
    await nav.getByRole("link", { name: "Бизнес-модели", exact: true }).click();
    const filters = page.getByRole("group", { name: "Срезы каталога" });
    await filters.getByRole("button", { name: "Прошли отбор" }).click();
    const query = page.getByRole("searchbox", { name: "Поиск по бизнес-моделям" });
    await query.fill("закупок");
    await page.getByRole("button", { name: "Предпросмотр: Автоматизация закупок" }).click();
    const preview = page.getByRole("complementary", { name: "Досье выбранной бизнес-модели" });
    await expect(preview.getByRole("heading", { level: 2 })).toHaveText("Автоматизация закупок");
    await showForRecording(page);
    await preview.getByRole("link", { name: "Открыть полное досье" }).click();
    await verify("Автоматизация закупок", "light");
    const dossier = page.getByRole("navigation", { name: "Разделы карточки" });
    for (const tab of ["Критерии отбора", "Рынок и конкуренты", "План запуска", "Экономика", "Риски", "Источники", "Обзор"]) {
      const link = dossier.getByRole("link", { name: tab, exact: true });
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await verify("Автоматизация закупок", "light");
    }
    await page.getByRole("link", { name: "К бизнес-моделям" }).click();
    await expect(query).toHaveValue("закупок");
    await expect(filters.getByRole("button", { name: "Прошли отбор" })).toHaveAttribute("aria-pressed", "true");
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "Свернуть досье" }).click();
    await page.locator("summary").filter({ hasText: /^Виды$/ }).click();
    await page.getByRole("button", { name: "Сохранить текущий вид" }).click();
    await page.getByRole("textbox", { name: "Название представления" }).fill("Проверенные закупки");
    await page.getByRole("button", { name: "Сохранить", exact: true }).click();
    await query.fill("");
    await page.reload();
    await page.locator("summary").filter({ hasText: /^Виды$/ }).click();
    await page.getByRole("button", { name: "Проверенные закупки", exact: true }).click();
    await expect(query).toHaveValue("закупок");
    await expect(page).toHaveURL(/status=passed/);
    await page.getByRole("table").getByRole("link", { name: /Автоматизация закупок/ }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Автоматизация закупок");
    await page.goBack();
    await expect(query).toHaveValue("закупок");

    await page.goto("/models/vr-001?tab=economy");
    await verify("Автоматизация закупок", "light");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Финансовый калькулятор" })).toBeVisible();
    await page.goto("/design/models/vr-001?tab=sources");
    await expect(page).toHaveURL(/\/models\/vr-001\?tab=sources$/);
    await expect(page.getByRole("heading", { name: "Источники по модели" })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Открыть меню" }).click();
    await expect(page.getByRole("dialog", { name: "Навигация VentureRadar" })).toBeVisible();
    await expect(nav).toHaveCount(1);
    await nav.getByRole("link", { name: "Бизнес-модели", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Бизнес-модели");
    await page.locator("summary").filter({ hasText: /^Виды$/ }).click();
    const saved = page.getByRole("button", { name: "Проверенные закупки", exact: true });
    await expect(saved).toBeVisible();
    expect(await saved.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth;
    })).toBe(true);
    expect(errors).toEqual([]);
    completed = true;
  } finally {
    const video = page.video();
    await context.close();
    if (video && completed) {
      await mkdir(demoDir, { recursive: true });
      await video.saveAs(`${demoDir}/navigation.webm`);
    }
  }
});

test("overview ranking and matrix share the active dossier and analytics period", async ({ page }) => {
  await page.goto("/");
  const inspector = page.getByRole("complementary", { name: "Досье выбранной бизнес-модели" });
  const matrix = page.getByRole("group", { name: /Распределение бизнес-моделей/ });
  const point = matrix.getByRole("button", { name: /Контроль качества поддержки/ });
  await point.focus();
  await expect(page.getByRole("tooltip")).toContainText("Контроль качества поддержки");
  await point.press("Enter");
  await expect(inspector.getByRole("heading", { level: 2 })).toHaveText("Контроль качества поддержки");
  await expect(point).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  const rank = page.getByRole("region", { name: "Рейтинг бизнес-моделей" });
  await rank.getByRole("button", { name: /^Автоматизация закупок/ }).click();
  await expect(inspector.getByRole("heading", { level: 2 })).toHaveText("Автоматизация закупок");
  await rank.getByRole("button", { name: /Venture Score.*Автоматизация закупок/ }).hover();
  await expect(page.getByRole("tooltip").locator("dl > div")).toHaveCount(6);
  await page.keyboard.press("Escape");
  await inspector.getByRole("button", { name: "Свернуть досье" }).click();
  await expect(inspector).toHaveCount(0);
  await point.click();
  await expect(inspector).toBeVisible();
  await page.getByRole("button", { name: "Динамика", exact: true }).click();
  const timeline = page.getByRole("group", { name: /Число найденных/ });
  const dateCount = await timeline.getByRole("button").count();
  await page.getByLabel("Период аналитики").selectOption("three");
  await expect(page).toHaveURL(/period=three/);
  await expect.poll(() => timeline.getByRole("button").count()).toBeLessThan(dateCount);
  await timeline.getByRole("button").last().focus();
  await expect(page.getByRole("tooltip")).toContainText("Прошли отбор");
});
