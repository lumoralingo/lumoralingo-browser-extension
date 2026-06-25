import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  reporter: "line",
  use: {
    channel: "chrome",
    headless: true,
    trace: "retain-on-failure"
  }
});

