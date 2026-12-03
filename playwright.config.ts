import { defineConfig } from "@playwright/test";

export const FIXTURE_PORT = Number(process.env.RECALL_FIXTURE_PORT ?? 5473);
export const FIXTURE_ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;

export default defineConfig({
  testDir: "e2e",
  // One worker, and no retries.
  //
  // Each test owns a browser profile with the extension loaded into it, which
  // is the heaviest fixture in this repository — and the run is a handful of
  // tests, so there is nothing to gain by overlapping them. No retries because
  // a flaky pass here would be worse than a red one: this is the only test that
  // exercises the real service worker, so a retry would hide exactly the class
  // of fault it exists to catch.
  workers: 1,
  retries: 0,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  use: {
    baseURL: FIXTURE_ORIGIN,
    trace: process.env.CI ? "retain-on-failure" : "off",
  },
  webServer: {
    command: "node e2e/fixture-server.mjs",
    url: `${FIXTURE_ORIGIN}/shadow-dom`,
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
  },
});
