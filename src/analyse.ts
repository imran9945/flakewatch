import type { RunRecord } from "./types.ts";

export type Verdict = "flaky" | "suspect" | "broken" | "steady";

/** What one commit showed for one test. `both` is the proof of a flaky test: same code, two answers. */
export type Mark = "pass" | "fail" | "both" | "none";

export interface TestHealth {
  test: string;
  verdict: Verdict;
  /** Oldest to newest, one per commit in the history. */
  marks: Mark[];
  /** Commits where this test both passed and failed. */
  proof: string[];
  /** For a broken test, the first commit of the current run of failures. */
  brokenSince: string | null;
  attempts: number;
  failures: number;
  /** Share of CI runs where the first attempt failed for no reason in the code. */
  flakeRate: number;
  /** Time spent on attempts after the first. */
  retryMs: number;
  medianMs: number;
  errors: ErrorGroup[];
}

export interface ErrorGroup {
  pattern: string;
  example: string;
  count: number;
}

export interface Analysis {
  commits: { sha: string; at: string }[];
  runs: number;
  tests: TestHealth[];
  /** Chance that at least one flaky test fails its first attempt in a run. */
  redByChance: number;
  retryMs: number;
}

/** How many failing commits in a row it takes to call a test broken rather than flaky. */
const BROKEN_AFTER = 3;
/** Changes between passing and failing, on different commits, before a test looks suspicious. */
const SUSPECT_FLIPS = 3;

export function analyse(runs: RunRecord[]): Analysis {
  const ordered = [...runs].sort((a, b) => a.at.localeCompare(b.at));
  const commits = [...new Map(ordered.map((r) => [r.commit, { sha: r.commit, at: r.at }])).values()];
  const position = new Map(commits.map((c, i) => [c.sha, i]));

  interface Seen {
    byCommit: { pass: number; fail: number }[];
    firsts: { commit: string; failed: boolean }[];
    durations: number[];
    errors: Map<string, ErrorGroup>;
    attempts: number;
    failures: number;
    retryMs: number;
  }
  const seen = new Map<string, Seen>();
  for (const run of ordered) {
    const started = new Set<string>();
    for (const a of run.attempts) {
      if (a.status === "skip") continue;
      let s = seen.get(a.test);
      if (!s) {
        s = {
          byCommit: commits.map(() => ({ pass: 0, fail: 0 })),
          firsts: [],
          durations: [],
          errors: new Map(),
          attempts: 0,
          failures: 0,
          retryMs: 0,
        };
        seen.set(a.test, s);
      }
      const cell = s.byCommit[position.get(run.commit) ?? 0];
      if (cell) cell[a.status]++;
      s.attempts++;
      s.durations.push(a.ms);
      if (started.has(a.test)) s.retryMs += a.ms;
      else s.firsts.push({ commit: run.commit, failed: a.status === "fail" });
      started.add(a.test);
      if (a.status === "fail") {
        s.failures++;
        const pattern = fingerprint(a.error ?? "No message");
        const group = s.errors.get(pattern) ?? { pattern, example: a.error ?? "No message", count: 0 };
        group.count++;
        s.errors.set(pattern, group);
      }
    }
  }

  const tests = [...seen].map(([test, s]): TestHealth => {
    const marks = s.byCommit.map(({ pass, fail }): Mark =>
      pass && fail ? "both" : pass ? "pass" : fail ? "fail" : "none",
    );
    const proof = commits.filter((_, i) => marks[i] === "both").map((c) => c.sha);
    const { verdict, brokenFrom } = judge(marks);
    const brokenSince = brokenFrom === null ? null : (commits[brokenFrom]?.sha ?? null);
    // A first failure on a commit where the test also passed can't be the code's fault.
    const chance = s.firsts.filter((f) => f.failed && proof.includes(f.commit)).length;
    return {
      test,
      verdict,
      marks,
      proof,
      brokenSince,
      attempts: s.attempts,
      failures: s.failures,
      flakeRate: s.firsts.length ? chance / s.firsts.length : 0,
      retryMs: s.retryMs,
      medianMs: median(s.durations),
      errors: [...s.errors.values()].sort((a, b) => b.count - a.count),
    };
  });

  const rank: Record<Verdict, number> = { broken: 0, flaky: 1, suspect: 2, steady: 3 };
  tests.sort(
    (a, b) => rank[a.verdict] - rank[b.verdict] || b.flakeRate - a.flakeRate || a.test.localeCompare(b.test),
  );
  return {
    commits,
    runs: ordered.length,
    tests,
    redByChance: 1 - tests.reduce((ok, t) => ok * (1 - t.flakeRate), 1),
    retryMs: tests.reduce((sum, t) => sum + t.retryMs, 0),
  };
}

function judge(marks: Mark[]): { verdict: Verdict; brokenFrom: number | null } {
  const known = marks.flatMap((mark, at) => (mark === "none" ? [] : [{ mark, at }]));
  let tail = 0;
  while (tail < known.length && known[known.length - 1 - tail]?.mark === "fail") tail++;
  const brokenFrom = tail > 0 ? (known[known.length - tail]?.at ?? null) : null;

  if (tail >= BROKEN_AFTER) return { verdict: "broken", brokenFrom };
  if (known.some((k) => k.mark === "both")) return { verdict: "flaky", brokenFrom: null };
  const flips = known.filter((k, i) => i > 0 && k.mark !== known[i - 1]?.mark).length;
  if (flips >= SUSPECT_FLIPS) return { verdict: "suspect", brokenFrom: null };
  return tail > 0 ? { verdict: "broken", brokenFrom } : { verdict: "steady", brokenFrom: null };
}

/** The part of an error that stays the same each time, so "waited 5012ms" and "waited 5007ms" group together. */
export function fingerprint(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<time>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi, "<hash>")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@-]+){2,}/g, "<path>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2
    ? (sorted[middle] ?? 0)
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}
