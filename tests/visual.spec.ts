import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const root = "docs/visual-review/screenshots";
const routes = [
  ["overview", "/"], ["radar", "/radar"], ["models", "/models"], ["model-overview", "/models/vr-001"],
  ["compare", "/compare"], ["projects", "/projects?model=vr-001"], ["review", "/review"], ["rejected", "/rejected"],
  ["history", "/history?job=demo-procurement"], ["sources", "/sources"], ["settings", "/settings"], ["help", "/help"],
] as const;

async function open(page: Page, route: string) {
  const response = await page.goto(route);
  expect(response?.ok(), route).toBeTruthy();
  await expect(page.getByRole("heading", { level: 1 }), route).toBeVisible();
  if (route === "/") await expect(page.getByRole("region", { name: "Рейтинг бизнес-моделей" })).toBeVisible();
  await expect(page.locator("[data-app-shell]")).toHaveCount(1);
  await expect(page.locator("[data-app-shell]")).toHaveAttribute("data-ready","true");
  await page.evaluate(() => document.fonts.ready);
  const bounds = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(bounds.document, `${route} при ширине ${bounds.viewport}px`).toBeLessThanOrEqual(bounds.viewport);
}

async function makeComparison(page: Page) {
  await open(page, "/compare");
  for (const id of ["vr-001", "vr-002", "vr-003"]) {
    await page.getByLabel("Добавить бизнес-модель").selectOption(id);
    await page.getByRole("button", { name: "Добавить", exact: true }).click();
  }
}

test("review every main section in light, dark and mobile layouts", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await makeComparison(page);
  for (const [mode, width, height, theme] of [["desktop",1440,900,"light"],["dark",1440,900,"dark"],["mobile",390,844,"light"]] as const) {
    await page.setViewportSize({ width, height });
    const shell = page.locator("[data-app-shell]");
    if (await shell.getAttribute("data-theme") !== theme) await page.getByRole("switch", { name: "Тёмная тема" }).click();
    for (const [name, path] of routes) {
      await open(page,path);
      await expect(shell).toHaveAttribute("data-theme",theme);
      await page.screenshot({ path: `${root}/${mode}/${name}.png`, caret: "initial", animations: "disabled", style: "[data-sonner-toaster] { visibility: hidden; }" });
      if (name === "overview" && mode === "desktop") await page.screenshot({ path: `${root}/desktop/overview-full.png`, caret: "initial", animations: "disabled", fullPage: true });
    }
  }
  expect(errors).toEqual([]);
});

test("dossier tabs, individual states and small laptops", async ({ page }) => {
  test.setTimeout(140_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const states = [
    ...["criteria","market","plan","economy","risks","sources"].map(tab => [`model-${tab}`, `/models/vr-001?tab=${tab}`]),
    ["projects-board","/projects?view=board&model=vr-001"],["settings-score","/settings?tab=score"],
    ["research-error","/history?job=demo-ecommerce"],["catalog-empty","/models?q=xyz999"],
    ["source-original","/sources?original=vr-001-s1"],["catalog-preview","/models?preview=vr-001"],
  ];
  for (const [name, route] of states) {
    await open(page, route);
    await page.screenshot({ path: `${root}/states/${name}.png`, caret: "initial", animations: "disabled" });
  }
  await open(page, "/");
  const charts = page.getByRole("region",{ name: "Аналитика выборки" });
  await charts.getByRole("button",{ name: "Динамика", exact: true }).click();
  await expect(charts.getByRole("heading",{ name: "Динамика исследований" })).toBeVisible();
  await charts.screenshot({ path: `${root}/states/timeline.png`, animations: "disabled" });
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog",{ name: "Поиск и команды" })).toBeVisible();
  await page.screenshot({ path: `${root}/states/search.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  for (const [width, height] of [[1920,1080],[1366,768],[1024,768],[768,1024]]) {
    await page.setViewportSize({ width,height });
    for (const route of ["/", "/models", "/models/vr-001"]) {
      await open(page, route);
      if (route === "/") await page.screenshot({ path: `${root}/viewports/${width}x${height}.png`, animations: "disabled" });
    }
  }
});

test("Cyrillic and tabular figure specimen", async ({ page }) => {
  await page.setViewportSize({ width: 1170, height: 760 });
  await page.goto(pathToFileURL(resolve("docs/visual-review/type/index.html")).href);
  await page.evaluate(() => document.fonts.ready);
  for (const font of ["Onest","Manrope","Golos","Inter","Plex"]) {
    expect(await page.evaluate(name => document.fonts.check(`660 32px ${name}`,"Исследование"),font)).toBe(true);
  }
  await page.screenshot({ path: "docs/visual-review/type/specimen.png", animations: "disabled" });
});
