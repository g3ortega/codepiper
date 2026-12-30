import { defineConfig } from "@playwright/test";

const port = 4329;
const baseURL = `http://127.0.0.1:${port}/codepiper/`;

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  outputDir: "./.astro/test-results",
  use: {
    baseURL,
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: {
    command: `bun run preview --host 127.0.0.1 --port ${port}`,
    url: baseURL,
  },
});
