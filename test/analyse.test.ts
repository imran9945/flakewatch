import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyse, fingerprint } from "../src/analyse.ts";
import type { RunRecord, Status } from "../src/types.ts";

/** "p f pf" is three commits: passed, failed, then failed-and-passed on one commit. */
function history(pattern: string, test = "t"): RunRecord[] {
  return pattern.split(" ").map((attempts, i) => ({
    run: String(i),
    commit: `c${i}`,
    branch: "main",
    at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
    attempts: [...attempts].map((a) => ({
      test,
      status: ({ p: "pass", f: "fail", s: "skip" } as Record<string, Status>)[a] ?? "skip",
      ms: 100,
      ...(a === "f" ? { error: "boom" } : {}),
    })),
  }));
}
const verdict = (pattern: string) => analyse(history(pattern)).tests[0]?.verdict;

describe("verdicts", () => {
  it.each([
    ["p p p p", "steady"],
    ["p fp p p", "flaky"],
    ["p p p f", "broken"],
    ["p fp p f f f", "broken"],
    ["p fp p f f", "flaky"],
    ["p f p f p", "suspect"],
    ["p f p p p", "steady"],
    ["f f f p p", "steady"],
    ["f", "broken"],
    ["s p s p", "steady"],
  ])("%s is %s", (pattern, expected) => expect(verdict(pattern)).toBe(expected));

  it("ignores a test that was only ever skipped", () => expect(analyse(history("s s")).tests).toEqual([]));

  it("names the commit where a test broke, not where it last flaked", () => {
    expect(analyse(history("p fp p f f f")).tests[0]?.brokenSince).toBe("c3");
  });

  it("joins runs of the same commit, so a re-run job counts as proof", () => {
    const [first, second] = history("f p");
    if (!first || !second) throw new Error("unreachable");
    expect(analyse([first, { ...second, commit: first.commit }]).tests[0]?.verdict).toBe("flaky");
  });
});

describe("figures", () => {
  it("counts only first attempts, and only where the code is proven innocent", () => {
    // 4 commits: one flaked on the first try, one failed outright.
    const [t] = analyse(history("p fp f p")).tests;
    expect(t?.flakeRate).toBe(0.25);
    expect(t?.retryMs).toBe(100);
  });

  it("combines the chances of separate tests", () => {
    const a = history("fp p", "a");
    const b = history("fp p", "b");
    const runs = a.map((r, i) => ({ ...r, attempts: [...r.attempts, ...(b[i]?.attempts ?? [])] }));
    expect(analyse(runs).redByChance).toBeCloseTo(0.75); // 1 - 0.5 * 0.5
  });

  it("does not depend on the order runs were recorded in", () => {
    const runs = history("p fp p f f f p");
    fc.assert(
      fc.property(fc.shuffledSubarray(runs, { minLength: runs.length }), (shuffled) => {
        expect(analyse(shuffled)).toEqual(analyse(runs));
      }),
    );
  });

  it("copes with no history", () => {
    expect(analyse([])).toMatchObject({ runs: 0, tests: [], redByChance: 0 });
  });
});

describe("fingerprint", () => {
  it.each([
    ["Timeout 5012ms exceeded", "Timeout 4998ms exceeded"],
    ["refused 127.0.0.1:41022", "refused 127.0.0.1:55120"],
    [
      "user 3f2504e0-4f89-11d3-9a0c-0305e82c3301 missing",
      "user 9b2504e0-4f89-11d3-9a0c-0305e82c3399 missing",
    ],
    ["at 2026-12-30T10:00:00Z", "at 2026-12-31T11:22:33.123+05:00"],
    ["no file /tmp/a1/x.txt", "no file /home/ci/work/y.txt"],
    ["commit 91ec8ab lost", "commit 0fe1d2c lost"],
  ])("groups %s with %s", (a, b) => expect(fingerprint(a)).toBe(fingerprint(b)));

  it("keeps different problems apart", () => {
    expect(fingerprint("Timeout 5000ms")).not.toBe(fingerprint("Expected 5000 items"));
    expect(fingerprint("the facade was added")).toBe("the facade was added");
  });
});
