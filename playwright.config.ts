import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.VENTURERADAR_TEST_URL ?? "http://127.0.0.1:3100";
const executablePath = process.env.VENTURERADAR_CHROMIUM_EXECUTABLE;
const demoStorageState = { cookies: [{ name: "ventureradar_mode", value: "demo", domain: new URL(baseURL).hostname,
  path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const }], origins: [] };

export default defineConfig({
  testDir: "./tests",
  timeout: 35_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["json", { outputFile: process.env.VENTURERADAR_REPORT ?? "playwright-report/results.json" }]],
  use: { ...devices["Desktop Chrome"], channel: executablePath ? undefined : "chromium", baseURL, trace: "retain-on-failure",
    launchOptions: { executablePath, args: process.env.VENTURERADAR_LOW_RESOURCE ? ["--renderer-process-limit=1", "--disable-gpu"] : undefined } },
  webServer: process.env.VENTURERADAR_TEST_URL ? undefined : {
    command: "npm run dev -- --hostname 127.0.0.1",
    url: `${baseURL}/api/health`, reuseExistingServer: true, timeout: 60000,
  },
  projects: [
    { name: "functional", testMatch: ["workspace.spec.ts", "app-shell.spec.ts"], outputDir: "test-results/demo-artifacts", use: { storageState: demoStorageState } },
    { name: "visual", testMatch: "visual.spec.ts", outputDir: "test-results/visual-artifacts", use: { storageState: demoStorageState } },
    ...(process.env.VENTURERADAR_PROVIDER_E2E ? [{ name: "providers", testMatch: "providers.spec.ts",
      outputDir: "test-results/provider-artifacts", use: { video: process.env.VENTURERADAR_RECORD ? "on" as const : "off" as const } }] : []),
    ...(process.env.VENTURERADAR_LIVE_E2E ? [{ name: "live", testMatch: "live.spec.ts", outputDir: "test-results/live-artifacts" }] : []),
  ],
});
