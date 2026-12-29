import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseReport } from "../src/parse.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const summary = (name: string) => parseReport(fixture(name)).map((a) => [a.test, a.status]);

describe("a real pytest report", () => {
  it("reads passes, failures, set-up errors and skips", () => {
    expect(summary("pytest.xml")).toEqual([
      ["test_sample.TestCart > test_total", "pass"],
      ["test_sample.TestCart > test_discount", "fail"],
      ["test_sample > test_later", "skip"],
      ["test_sample > test_needs_db", "fail"],
      ["test_sample > test_each[1]", "pass"],
      ["test_sample > test_each[2]", "pass"],
    ]);
  });

  it("keeps the first line of the error", () => {
    expect(parseReport(fixture("pytest.xml"))[1]?.error).toMatch(/^AssertionError: discount <not> applied/);
  });
});

describe("a real Playwright report", () => {
  it("keeps every retry as its own attempt", () => {
    expect(summary("playwright.json")).toEqual([
      ["sample.spec.ts > cart > adds an item [chromium]", "pass"],
      ["sample.spec.ts > cart > flaky one [chromium]", "fail"],
      ["sample.spec.ts > cart > flaky one [chromium]", "pass"],
      ["sample.spec.ts > cart > always fails [chromium]", "fail"],
      ["sample.spec.ts > cart > always fails [chromium]", "fail"],
      ["sample.spec.ts > cart > always fails [chromium]", "fail"],
      ["sample.spec.ts > cart > not yet [chromium]", "skip"],
    ]);
  });

  it("removes terminal colours from errors", () => {
    const error = parseReport(fixture("playwright.json"))[1]?.error ?? "";
    expect(error).toMatch(/^Error: expect\(received\)/);
  });
});

describe("Maven Surefire", () => {
  it("counts a recovered retry as a failure and a pass", () => {
    expect(summary("surefire.xml")).toEqual([
      ["com.shop.CartTest > recovers", "fail"],
      ["com.shop.CartTest > recovers", "pass"],
      ["com.shop.CartTest > neverPasses", "fail"],
      ["com.shop.CartTest > neverPasses", "fail"],
      ["com.shop.CartTest > fine", "pass"],
    ]);
  });

  it("reads times with thousands separators", () => {
    expect(parseReport(fixture("surefire.xml"))[2]?.ms).toBe(1_234_500);
  });
});

describe("unusable reports", () => {
  it.each([
    ["hello", /neither JUnit XML nor Playwright/],
    ["<testsuites><testsuite>", /not valid XML/],
    ["<html></html>", /no test suites/],
    ["{", /not valid JSON/],
    ['{"a":1}', /not a Playwright report/],
  ])("%s", (content, message) => expect(() => parseReport(content)).toThrow(message));

  it("accepts an empty but valid report", () => expect(parseReport("<testsuites/>")).toEqual([]));

  it("does not expand entities declared inside the file", () => {
    const xml = `<!DOCTYPE t [<!ENTITY x SYSTEM "file:///etc/passwd">]><testsuite name="s"><testcase name="a"><failure message="&x;"/></testcase></testsuite>`;
    let error = "";
    try {
      error = parseReport(xml)[0]?.error ?? "";
    } catch {
      // Refusing the file is just as safe.
    }
    expect(error).not.toMatch(/root:/);
  });
});
