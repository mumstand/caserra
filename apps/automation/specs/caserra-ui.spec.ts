import { expect, test } from "@playwright/test";

// Smoke test against the Caserra web UI itself. It only runs when the web
// dev server is up: if the UI is not reachable the whole file is skipped,
// so a plain `npx playwright test` never fails just because the UI is down.
const WEB_URL = process.env.CASERRA_WEB_URL ?? "http://127.0.0.1:5173";

test.beforeAll(async () => {
  try {
    const res = await fetch(WEB_URL);
    if (!res.ok) {
      test.skip(true, `Caserra web UI at ${WEB_URL} is not up (HTTP ${res.status})`);
    }
  } catch {
    test.skip(true, `Caserra web UI at ${WEB_URL} is not reachable`);
  }
});

test("projects page loads and shows the Caserra heading", async ({ page }) => {
  await page.goto(WEB_URL);
  await expect(page.locator("h1")).toContainText("Caserra");
});
