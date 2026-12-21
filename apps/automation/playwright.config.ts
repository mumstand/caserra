import { defineConfig } from "@playwright/test";

// In sandboxed or proxied environments (e.g. this VM's egress proxy),
// Chromium does not pick up proxy settings from the environment on its
// own. If a proxy is configured through HTTPS_PROXY, pass it to the
// browser; otherwise browse directly. The value is only read from the
// environment at run time — nothing about it is stored in this repo.
// Credentials, when present in the proxy URL, are dropped: this egress
// proxy does not need them, and Chromium rejects proxy URLs that carry
// embedded credentials (ERR_NO_SUPPORTED_PROXIES).
function proxyFromEnv(): { server: string; bypass: string } | undefined {
  const raw = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? "";
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    return { server: `${u.protocol}//${u.host}`, bypass: "localhost,127.0.0.1,::1" };
  } catch {
    return { server: raw, bypass: "localhost,127.0.0.1,::1" };
  }
}

const proxy = proxyFromEnv();

// The Caserra runner gives every job its own artifact directory through
// CASERRA_JOB_DIR, so a job can never read a previous job's report
// (architecture QA review ARCH-01). Manual runs keep the default folder.
const jobDir = process.env.CASERRA_JOB_DIR;

export default defineConfig({
  testDir: "./specs",
  outputDir: jobDir ? `${jobDir}/output` : "./test-results",
  // The Caserra runner parses this JSON report to map results to cases.
  reporter: [
    ["json", { outputFile: jobDir ? `${jobDir}/report.json` : "./test-results/report.json" }],
  ],
  use: {
    screenshot: "only-on-failure",
    trace: "off",
    ...(proxy ? { proxy } : {}),
  },
  // Keep the local run serial and predictable.
  workers: 1,
  timeout: 30_000,
});
