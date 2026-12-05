import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// Demo spec for the Caserra local runner. Two fast, deterministic tests
// against a local fixture page — no network needed, so the demo suite
// passes in any environment. (The first version hit example.com, but this
// VM's egress proxy refuses Chromium CONNECT tunnels while curl works,
// so an external page can never be deterministic here. The first two demo
// cases in the seed data link to these two tests.)

const fixture = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "example.html",
);

test("demo page has the expected title", async ({ page }) => {
  await page.goto(`file://${fixture}`);
  await expect(page).toHaveTitle(/Example Domain/);
});

test("demo page heading is visible", async ({ page }) => {
  await page.goto(`file://${fixture}`);
  await expect(page.locator("h1")).toHaveText("Example Domain");
});
