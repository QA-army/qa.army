// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { defineConfig, devices } from "@playwright/test";

// E2E against the synthetic preview (`vite --mode synthetic`): the same /v1 routes as the local API,
// answered from the contract's example fixtures. It proves the page, not real execution.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: false,
  retries: 0,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:5199", trace: "retain-on-failure" },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "vite --mode synthetic --port 5199 --strictPort",
    url: "http://127.0.0.1:5199",
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
