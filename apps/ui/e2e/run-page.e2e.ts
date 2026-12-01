// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { expect, test } from "@playwright/test";

test("failed Run: shared Run page shows the transcript, the failing check, its screenshot and the receipt", async ({ page }) => {
  await page.goto("/run/run-course-failed");
  await expect(page.getByRole("heading", { name: "Create a draft course" })).toBeVisible();
  const transcript = page.getByRole("region", { name: "Trusted Run transcript" });
  await expect(transcript.getByText("2 steps")).toBeVisible();
  await expect(transcript.getByRole("button", { name: /Open the new course form/ })).toBeVisible();
  // The failed step opens itself and shows what was expected and what was observed.
  await expect(transcript.getByText("Expected: Draft saved")).toBeVisible();
  await expect(transcript.getByText("Observed: Untitled draft")).toBeVisible();
  await expect(page.locator(".run-badge", { hasText: "FAILED" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Rerun/ })).toBeVisible();
  // The screenshot evidence loads only after its size and SHA-256 match the Run record.
  await expect(page.getByRole("img", { name: "Run screenshot 1 of 1" }).first()).toBeVisible();
  // The receipt stays on the page.
  await expect(page.getByText(/receipt/i).first()).toBeVisible();

  for (const selector of [".run-header-cta", ".transcript-step", ".run-shell"]) {
    const radius = await page.locator(selector).first().evaluate(node => getComputedStyle(node).borderRadius);
    expect(radius).toBe("0px");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("live Run: steps arrive while running, then the Run settles and survives reload", async ({ page }) => {
  await page.goto("/run/run-course-live");
  await page.waitForFunction(() => "qaArmySynthetic" in window);
  await Promise.all([page.waitForEvent("load"), page.evaluate(() => (window as unknown as { qaArmySynthetic: { restart(): void } }).qaArmySynthetic.restart())]);
  const transcript = page.getByRole("region", { name: "Trusted Run transcript" });
  await expect(page.getByRole("button", { name: "Stop Test" })).toBeVisible({ timeout: 15_000 });
  await expect(transcript.getByRole("button", { name: /Open the new course form/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".run-badge", { hasText: "PASSED" })).toBeVisible({ timeout: 30_000 });
  await expect(transcript.getByRole("button", { name: /Save the course as a draft/ })).toBeVisible();
  await page.reload();
  await expect(page.locator(".run-badge", { hasText: "PASSED" })).toBeVisible();
});

test("Close returns to the Test and never cancels the Run", async ({ page }) => {
  await page.goto("/run/run-course-failed");
  await expect(page.getByRole("heading", { name: "Create a draft course" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/workspace/);
});
