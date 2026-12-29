import { XMLParser } from "fast-xml-parser";
import type { Attempt, Status } from "./types.ts";

export class ReportError extends Error {
  override name = "ReportError";
}

/** Reads JUnit XML (pytest, Jest, Surefire, Go, .NET and most others) or Playwright's JSON report. */
export function parseReport(content: string, name = "report"): Attempt[] {
  const text = content.replace(/^\uFEFF/, "").trimStart();
  if (text.startsWith("<")) return parseJUnit(text, name);
  if (text.startsWith("{")) return parsePlaywright(text, name);
  throw new ReportError(`${name} is neither JUnit XML nor Playwright JSON`);
}

type Node = Record<string, unknown>;
const LISTS = new Set([
  "testsuite",
  "testcase",
  "failure",
  "error",
  "flakyFailure",
  "flakyError",
  "rerunFailure",
  "rerunError",
]);

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#",
  parseTagValue: false,
  isArray: (tag) => LISTS.has(tag),
});

function parseJUnit(text: string, name: string): Attempt[] {
  let root: Node;
  try {
    root = xml.parse(text, true) as Node;
  } catch (error) {
    throw new ReportError(`${name} is not valid XML: ${(error as Error).message}`);
  }
  const top = (root["testsuites"] ?? root) as Node | "";
  if (!("testsuites" in root) && !("testsuite" in root)) throw new ReportError(`${name} has no test suites`);
  const attempts: Attempt[] = [];
  const visit = (suite: Node) => {
    for (const test of list(suite["testcase"]))
      attempts.push(...fromTestCase(test, String(suite["@name"] ?? "")));
    list(suite["testsuite"]).forEach(visit);
  };
  if (top) list(top["testsuite"]).forEach(visit);
  return attempts;
}

function fromTestCase(node: Node, suite: string): Attempt[] {
  const where = String(node["@file"] ?? node["@classname"] ?? "") || suite;
  const test = [where, String(node["@name"] ?? "")].filter(Boolean).join(" > ");
  const ms = Math.round(Number(String(node["@time"] ?? "0").replaceAll(",", "")) * 1000) || 0;
  if ("skipped" in node) return [{ test, status: "skip", ms: 0 }];

  const failures = [...list(node["failure"]), ...list(node["error"])];
  // Maven records a retry that later passed as flakyFailure, and one that never did as rerunFailure.
  const recovered = [...list(node["flakyFailure"]), ...list(node["flakyError"])];
  const again = [...list(node["rerunFailure"]), ...list(node["rerunError"])];
  const failed = (list: Node[]) => list.map((f) => attempt(test, "fail", ms, messageOf(f)));
  if (failures.length === 0) return [...failed(recovered), attempt(test, "pass", ms)];
  return [...failed(failures.slice(0, 1)), ...failed(again)];
}

interface PlaywrightSuite {
  title: string;
  file?: string;
  suites?: PlaywrightSuite[];
  specs?: {
    title: string;
    tests: {
      projectName?: string;
      results: { status: string; duration: number; error?: { message?: string } }[];
    }[];
  }[];
}

function parsePlaywright(text: string, name: string): Attempt[] {
  let report: { suites?: PlaywrightSuite[] };
  try {
    report = JSON.parse(text);
  } catch (error) {
    throw new ReportError(`${name} is not valid JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(report.suites)) throw new ReportError(`${name} is JSON, but not a Playwright report`);
  const attempts: Attempt[] = [];
  const visit = (suite: PlaywrightSuite, path: string[]) => {
    for (const spec of suite.specs ?? []) {
      for (const run of spec.tests) {
        const project = run.projectName ? ` [${run.projectName}]` : "";
        const test = [...path, spec.title].join(" > ") + project;
        for (const result of run.results) {
          attempts.push(
            attempt(test, playwrightStatus(result.status), result.duration, result.error?.message),
          );
        }
      }
    }
    for (const child of suite.suites ?? []) visit(child, [...path, child.title]);
  };
  for (const file of report.suites) visit(file, [file.file ?? file.title]);
  return attempts;
}

function playwrightStatus(status: string): Status {
  if (status === "passed") return "pass";
  return status === "skipped" || status === "interrupted" ? "skip" : "fail";
}

function attempt(test: string, status: Status, ms: number, error?: string): Attempt {
  const line = error && firstLine(error);
  return { test, status, ms, ...(status === "fail" && line ? { error: line } : {}) };
}

function firstLine(text: string): string {
  // eslint-disable-next-line no-control-regex -- terminal colour codes are what this removes
  const plain = text.replace(/\u001b\[[0-9;]*m/g, "");
  return (plain.split("\n").find((line) => line.trim()) ?? "").trim().slice(0, 300);
}

const messageOf = (node: Node) => String(node["@message"] || node["#"] || node["@type"] || "");
const list = (value: unknown): Node[] =>
  (Array.isArray(value) ? value : value === undefined || value === "" ? [] : [value]).map((v) =>
    typeof v === "object" && v !== null ? (v as Node) : { "#": v },
  );
