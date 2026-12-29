/** Builds the public sample report from an invented test suite. The seed is fixed, so it is the same every time. */
import { mkdir, writeFile } from "node:fs/promises";
import { analyse } from "../src/analyse.ts";
import { htmlReport } from "../src/report.ts";
import type { Attempt, RunRecord } from "../src/types.ts";

let state = 20261230;
/** Mulberry32, a small seeded random number generator. */
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}

const COMMITS = 36;
const SUITE: {
  test: string;
  ms: number;
  flake?: number;
  brokenFrom?: number;
  noRetry?: number;
  error?: () => string;
}[] = [
  {
    test: "checkout.spec.ts > pays with a saved card",
    ms: 6_200,
    flake: 0.16,
    error: () => `TimeoutError: locator.click: Timeout ${4_990 + Math.round(random() * 30)}ms exceeded.`,
  },
  {
    test: "search.spec.ts > shows results while typing",
    ms: 2_900,
    flake: 0.1,
    error: () => `expect(received).toHaveCount(expected) Expected: 10 Received: ${Math.floor(random() * 9)}`,
  },
  {
    test: "test_orders.py > test_export_contains_todays_orders",
    ms: 800,
    flake: 0.05,
    error: () => `AssertionError: assert ${Math.floor(random() * 5)} == 5`,
  },
  {
    test: "account.spec.ts > changes the delivery address",
    ms: 3_400,
    brokenFrom: 31,
    error: () => "expect(received).toHaveText(expected) Expected: 'Saved' Received: 'Something went wrong'",
  },
  {
    test: "test_webhooks.py > test_retries_after_timeout",
    ms: 1_500,
    noRetry: 0.2,
    error: () => `ConnectionError: 127.0.0.1:${40_000 + Math.floor(random() * 9_999)} refused`,
  },
  { test: "login.spec.ts > signs in with an email and password", ms: 2_100 },
  { test: "login.spec.ts > rejects a wrong password", ms: 1_900 },
  { test: "cart.spec.ts > keeps items after a reload", ms: 2_600 },
  { test: "test_orders.py > test_total_includes_postage", ms: 120 },
  { test: "test_tax.py > test_rounds_half_up", ms: 15 },
];

const runs: RunRecord[] = Array.from({ length: COMMITS }, (_, i) => {
  const attempts: Attempt[] = [];
  for (const t of SUITE) {
    const broken = t.brokenFrom !== undefined && i >= t.brokenFrom;
    const chance = t.flake ?? t.noRetry ?? 0;
    for (let tries = 0; tries < (t.noRetry ? 1 : 3); tries++) {
      const failed = broken || random() < chance;
      const ms = Math.round(t.ms * (0.85 + random() * 0.3) * (failed ? 1.6 : 1));
      attempts.push({
        test: t.test,
        status: failed ? "fail" : "pass",
        ms,
        ...(failed && t.error ? { error: t.error() } : {}),
      });
      if (!failed) break;
    }
  }
  const at = new Date(Date.UTC(2026, 10, 2 + i, 9, 30)).toISOString();
  const commit = Array.from({ length: 40 }, () => Math.floor(random() * 16).toString(16)).join("");
  return { run: String(1000 + i), commit, branch: "main", at, attempts };
});

await mkdir("site", { recursive: true });
await writeFile(
  "site/index.html",
  htmlReport(analyse(runs), "Example shop", "This is an invented test suite, made to show each verdict."),
);
console.log("Wrote site/index.html");
