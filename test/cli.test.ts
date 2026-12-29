import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { analyse } from "../src/analyse.ts";
import { run } from "../src/cli.ts";
import { addRun } from "../src/history.ts";
import { duration, htmlReport, markdownReport, trace } from "../src/report.ts";
import type { RunRecord } from "../src/types.ts";

let dir: string;
let history: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flakewatch-"));
  history = join(dir, "sub", "history.jsonl");
});

const junit = (results: Record<string, boolean>) =>
  `<testsuite name="s">${Object.entries(results)
    .map(([name, ok]) => `<testcase name="${name}">${ok ? "" : '<failure message="boom"/>'}</testcase>`)
    .join("")}</testsuite>`;

function report(name: string, results: Record<string, boolean>) {
  const path = join(dir, name);
  writeFileSync(path, junit(results));
  return path;
}
let clock = 0;
const flakewatch = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  run([...args, "--history", history], env, new Date(Date.UTC(2026, 0, 1) + clock++ * 60_000));

async function makeCheckoutFlaky() {
  await flakewatch([
    "add",
    report("a.xml", { checkout: false, cart: true }),
    "--commit",
    "abc",
    "--run",
    "1",
  ]);
  await flakewatch(["add", report("b.xml", { checkout: true, cart: true }), "--commit", "abc", "--run", "2"]);
}

describe("add and report", () => {
  it("finds a test that failed, then passed when the job was run again", async () => {
    await makeCheckoutFlaky();
    const { text } = await flakewatch(["report"]);
    expect(text).toMatch(/^1 flaky test trips 50% of runs/);
    expect(text).toMatch(/FLAKY {4}s > checkout/);
    expect(text).not.toMatch(/cart/);
  });

  it("uses GitHub's variables, and tells re-runs of a job apart", async () => {
    const env = { GITHUB_SHA: "abc", GITHUB_RUN_ID: "77", GITHUB_REF_NAME: "main" };
    const file = report("a.xml", { a: true });
    await flakewatch(["add", file], { ...env, GITHUB_RUN_ATTEMPT: "1" });
    await flakewatch(["add", file], { ...env, GITHUB_RUN_ATTEMPT: "2" });
    const runs = readFileSync(history, "utf8").trim().split("\n");
    expect(runs.map((r) => JSON.parse(r).run)).toEqual(["77.1", "77.2"]);
  });

  it("reads globs, and joins shards that share a run id", async () => {
    report("shard-1.xml", { a: true });
    report("shard-2.xml", { b: true });
    await flakewatch(["add", join(dir, "shard-*.xml"), "--commit", "abc", "--run", "1"]);
    await flakewatch(["add", report("other.xml", { c: true }), "--commit", "abc", "--run", "1"]);
    const lines = readFileSync(history, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "").attempts).toHaveLength(3);
  });

  it("loses only the damaged line of a damaged history", async () => {
    await makeCheckoutFlaky();
    appendFileSync(history, '{"half": \n');
    expect((await flakewatch(["report"])).text).toMatch(/Skipped 1 unreadable line/);
  });

  it("writes a page, JSON and the job summary, and can look at one branch", async () => {
    await makeCheckoutFlaky();
    const [html, json, summary] = ["r.html", "r.json", "s.md"].map((f) => join(dir, f)) as [
      string,
      string,
      string,
    ];
    await flakewatch(["report", "--html", html, "--json", json, "--summary"], {
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(readFileSync(html, "utf8")).toMatch(/^<!doctype html>/);
    expect(JSON.parse(readFileSync(json, "utf8")).tests).toHaveLength(2);
    expect(readFileSync(summary, "utf8")).toMatch(/\| s &gt; checkout \| flaky \|/);
    expect((await flakewatch(["report", "--only", "other"])).text).toMatch(/No tests recorded yet/);
  });
});

describe("check", () => {
  it("lets a known flaky test through but stops a real failure", async () => {
    await makeCheckoutFlaky();
    const flaky = await flakewatch(["check", report("c.xml", { checkout: false, cart: true })]);
    expect(flaky).toEqual({ text: "EXCUSED  s > checkout (known to be flaky)", code: 0 });
    const real = await flakewatch(["check", report("d.xml", { checkout: true, cart: false })]);
    expect(real).toEqual({ text: "FAILED   s > cart", code: 1 });
    expect((await flakewatch(["check", report("e.xml", { checkout: true })])).code).toBe(0);
  });

  it("stops excusing a flaky test once it is really broken", async () => {
    await makeCheckoutFlaky();
    for (const commit of ["d1", "d2", "d3"]) {
      await flakewatch(["add", report("x.xml", { checkout: false }), "--commit", commit, "--run", commit]);
    }
    expect((await flakewatch(["check", report("c.xml", { checkout: false })])).code).toBe(1);
  });
});

describe("mistakes", () => {
  it.each([
    [["add", "nothing-*.xml", "--commit", "a"], /No report matches/],
    [["add", "--commit", "a"], /at least one report/],
    [["add", "x.xml"], /--commit is needed/],
    [["add", "x.xml", "--commit", "a", "--keep", "0"], /--keep/],
    [["report", "--summary"], /only works in GitHub Actions/],
    [["dance"], /Unknown command/],
  ])("%j", async (args, message) => expect(flakewatch(args)).rejects.toThrow(message));

  it("shows help", async () => expect((await run([])).text).toMatch(/flakewatch add/));

  it("does not take an empty report for a perfect run", async () => {
    const path = join(dir, "empty.xml");
    writeFileSync(path, "<testsuites/>");
    await expect(flakewatch(["add", path, "--commit", "a"])).rejects.toThrow(/No tests in/);
  });
});

describe("details", () => {
  const record = (id: number): RunRecord => ({
    run: String(id),
    commit: String(id),
    branch: "main",
    at: new Date(id * 1000).toISOString(),
    attempts: [{ test: "<img src=x onerror=alert(1)>|", status: "fail", ms: 5, error: "<script>" }],
  });

  it("keeps only the newest runs", () => {
    const runs = [1, 2, 3, 4].reduce<RunRecord[]>((all, id) => addRun(all, record(id), 2), []);
    expect(runs.map((r) => r.run)).toEqual(["3", "4"]);
  });

  it("escapes test names and errors", () => {
    const analysis = analyse([record(1)]);
    expect(htmlReport(analysis)).not.toMatch(/<img|<script>/);
    expect(markdownReport(analysis)).toMatch(/&lt;img src=x onerror=alert\(1\)&gt;\\\|/);
  });

  it("leaves a gap in the trace where a test did not run", () => {
    expect(trace(["pass", "none", "pass"]).match(/M/g)).toHaveLength(2);
  });

  it.each([
    [900, "900 ms"],
    [1_500, "1.5 s"],
    [120_000, "2 min"],
    [5_400_000, "1 h 30 min"],
  ])("writes %i ms as %s", (ms, text) => expect(duration(ms)).toBe(text));
});

describe("the built file", () => {
  it("runs on its own and uses exit code 2 for a mistake", () => {
    const cli = new URL("../dist/flakewatch.js", import.meta.url).pathname;
    expect(execFileSync("node", [cli, "--help"], { encoding: "utf8" })).toMatch(/flakewatch add/);
    expect(() => execFileSync("node", [cli, "dance"], { stdio: "pipe" })).toThrow(
      expect.objectContaining({ status: 2 }) as Error,
    );
  });
});
