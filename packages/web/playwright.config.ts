import { defineConfig } from "@playwright/test";

const port = Number(process.env.CODEPIPER_E2E_PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("CODEPIPER_E2E_PORT must be a valid port number.");
const baseURL = `http://127.0.0.1:${port}`;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.pw.ts",
  forbidOnly: Boolean(process.env.CI),
  reporter: "line",
  workers: 1,
  use: {
    baseURL,
    browserName: "chromium",
    launchOptions: executablePath ? { executablePath } : {},
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `bun run preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
  },
});
