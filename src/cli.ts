#!/usr/bin/env node
import { appendFile, glob, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { analyse } from "./analyse.ts";
import { addRun, readHistory, writeHistory } from "./history.ts";
import { parseReport, ReportError } from "./parse.ts";
import { htmlReport, markdownReport, textReport } from "./report.ts";
import type { Attempt } from "./types.ts";

const HELP = `flakewatch: find flaky tests from the reports your CI already makes

  flakewatch add <report...>    record a run (JUnit XML or Playwright JSON, globs allowed)
  flakewatch report             show what the history says
  flakewatch check <report...>  exit 1 only if a test failed that is not known to be flaky

Options
  --history <file>   where runs are kept (.flakewatch/history.jsonl)
  --commit <sha>     defaults to GITHUB_SHA
  --run <id>         defaults to GITHUB_RUN_ID and the attempt number
  --branch <name>    defaults to GITHUB_REF_NAME
  --keep <n>         runs to keep (300)
  --only <branch>    report on one branch
  --html <file>      write the report as a web page
  --json <file>      write the full analysis
  --summary          add the report to the GitHub job summary`;

export class UsageError extends Error {}

interface Output {
  text: string;
  code: number;
}

export async function run(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): Promise<Output> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      history: { type: "string", default: ".flakewatch/history.jsonl" },
      commit: { type: "string" },
      run: { type: "string" },
      branch: { type: "string" },
      keep: { type: "string", default: "300" },
      only: { type: "string" },
      html: { type: "string" },
      json: { type: "string" },
      summary: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...patterns] = positionals;
  if (values.help || !command) return { text: HELP, code: 0 };
  const { runs, skipped } = await readHistory(values.history);
  const notes = skipped ? [`Skipped ${skipped} unreadable line(s) in ${values.history}.`] : [];

  if (command === "add") {
    const commit = values.commit ?? env["GITHUB_SHA"];
    if (!commit) throw new UsageError("--commit is needed outside GitHub Actions");
    const keep = Number(values.keep);
    if (!Number.isInteger(keep) || keep < 1) throw new UsageError("--keep should be a whole number from 1");
    const attempts = await readReports(patterns);
    // Re-running a job keeps its run id, so the attempt number is what tells the two apart.
    const id = env["GITHUB_RUN_ID"]
      ? `${env["GITHUB_RUN_ID"]}.${env["GITHUB_RUN_ATTEMPT"] ?? "1"}`
      : now.toISOString();
    const record = {
      run: values.run ?? id,
      commit,
      branch: values.branch ?? env["GITHUB_REF_NAME"] ?? "main",
      at: now.toISOString(),
      attempts,
    };
    await writeHistory(values.history, addRun(runs, record, keep));
    const failed = attempts.filter((a) => a.status === "fail").length;
    return {
      text: [...notes, `Recorded ${attempts.length} attempts, ${failed} failed.`].join("\n"),
      code: 0,
    };
  }

  if (command === "check") {
    const known = new Set(
      analyse(runs)
        .tests.filter((t) => t.verdict === "flaky")
        .map((t) => t.test),
    );
    return { ...check(await readReports(patterns), known) };
  }

  if (command === "report") {
    const analysis = analyse(values.only ? runs.filter((r) => r.branch === values.only) : runs);
    if (values.html) await writeFile(values.html, htmlReport(analysis));
    if (values.json) await writeFile(values.json, JSON.stringify(analysis, null, 2) + "\n");
    if (values.summary) {
      const file = env["GITHUB_STEP_SUMMARY"];
      if (!file) throw new UsageError("--summary only works in GitHub Actions");
      await appendFile(file, markdownReport(analysis));
    }
    return { text: [...notes, textReport(analysis)].join("\n"), code: 0 };
  }
  throw new UsageError(`Unknown command "${command}"`);
}

/** A test counts as failed only when no attempt in this run passed. */
function check(attempts: Attempt[], known: Set<string>): Output {
  const passed = new Set(attempts.filter((a) => a.status === "pass").map((a) => a.test));
  const failed = [
    ...new Set(attempts.filter((a) => a.status === "fail" && !passed.has(a.test)).map((a) => a.test)),
  ];
  const real = failed.filter((test) => !known.has(test));
  const excused = failed.filter((test) => known.has(test));
  const lines = [
    ...real.map((test) => `FAILED   ${test}`),
    ...excused.map((test) => `EXCUSED  ${test} (known to be flaky)`),
  ];
  if (failed.length === 0) lines.push("Every test passed.");
  return { text: lines.join("\n"), code: real.length > 0 ? 1 : 0 };
}

async function readReports(patterns: string[]): Promise<Attempt[]> {
  if (patterns.length === 0) throw new UsageError("Name at least one report file");
  const files = new Set<string>();
  for (const pattern of patterns) for await (const file of glob(pattern)) files.add(file);
  // A wrong path would otherwise look like a perfect run.
  if (files.size === 0) throw new UsageError(`No report matches ${patterns.join(" ")}`);
  const all: Attempt[] = [];
  for (const file of [...files].sort()) all.push(...parseReport(await readFile(file, "utf8"), file));
  if (all.length === 0) throw new UsageError(`No tests in ${[...files].join(", ")}`);
  return all;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { text, code } = await run(process.argv.slice(2));
    console.log(text);
    process.exitCode = code;
  } catch (error) {
    const expected = error instanceof UsageError || error instanceof ReportError;
    if (!expected && !(error instanceof TypeError && "code" in error)) throw error;
    console.error(`${(error as Error).message}\nRun "flakewatch --help" to see the options.`);
    process.exitCode = 2;
  }
}
