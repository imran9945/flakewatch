import type { Analysis, Mark, TestHealth } from "./analyse.ts";

const percent = (n: number) => (n > 0 && n < 0.01 ? "under 1%" : `${Math.round(n * 100)}%`);
const short = (sha: string) => sha.slice(0, 7);
const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function headline(a: Analysis): string {
  if (a.tests.length === 0) return "No tests recorded yet";
  const flaky = a.tests.filter((t) => t.verdict === "flaky").length;
  if (flaky === 0) return "No flaky tests found";
  return `${count(flaky, "flaky test")} ${flaky === 1 ? "trips" : "trip"} ${percent(a.redByChance)} of runs`;
}

export function explain(t: TestHealth): string {
  switch (t.verdict) {
    case "flaky":
      return `Passed and failed on the same code ${t.proof.length === 1 ? "once" : `on ${t.proof.length} commits`}. The first try fails ${percent(t.flakeRate)} of the time.`;
    case "suspect":
      return "Keeps switching between passing and failing on different commits. Turn on retries to find out if it is flaky.";
    case "broken":
      return `Has failed every time since ${short(t.brokenSince ?? "")}. This looks like a real problem, not a flaky test.`;
    case "steady":
      return "Steady.";
  }
}

export function textReport(a: Analysis): string {
  const lines = [
    headline(a),
    `${count(a.runs, "run")}, ${count(a.commits.length, "commit")}, ${count(a.tests.length, "test")}`,
    "",
  ];
  for (const t of a.tests.filter((t) => t.verdict !== "steady")) {
    lines.push(`${t.verdict.toUpperCase().padEnd(8)} ${t.test}`);
    lines.push(
      `         ${t.marks.map((m) => ({ pass: ".", fail: "x", both: "?", none: " " })[m]).join("")}`,
    );
    lines.push(`         ${explain(t)}`);
    if (t.errors[0]) lines.push(`         ${t.errors[0].example}`);
    lines.push("");
  }
  if (a.retryMs > 0) lines.push(`Retries took ${duration(a.retryMs)}.`);
  return lines.join("\n").trimEnd();
}

/** For a GitHub job summary or pull request comment. */
export function markdownReport(a: Analysis, limit = 20): string {
  const bad = a.tests.filter((t) => t.verdict !== "steady");
  const lines = [
    `## ${headline(a)}`,
    "",
    `From ${count(a.runs, "run")} over ${count(a.commits.length, "commit")}.`,
  ];
  if (a.retryMs > 0) lines.push(`Retries took ${duration(a.retryMs)}.`);
  if (bad.length === 0) return lines.join("\n") + "\n";
  lines.push("", "| Test | Verdict | Why |", "|---|---|---|");
  for (const t of bad.slice(0, limit)) lines.push(`| ${cell(t.test)} | ${t.verdict} | ${explain(t)} |`);
  if (bad.length > limit) lines.push("", `And ${bad.length - limit} more.`);
  return lines.join("\n") + "\n";
}

const cell = (text: string) =>
  escape(text).replaceAll("|", "\\|").replaceAll("`", "\\`").replace(/\s+/g, " ");

const HEIGHT = 34;
const MIDDLE = HEIGHT / 2;
const STEP = 14;

/** A test drawn like a seismograph: flat while it passes, a kick for a failure, a full swing for both at once. */
export function trace(marks: Mark[]): string {
  let path = "";
  marks.forEach((mark, i) => {
    const x = i * STEP;
    const draw = path === "" || marks[i - 1] === "none" ? "M" : "L";
    if (mark === "none") return;
    path += `${draw}${x} ${MIDDLE}`;
    if (mark === "fail") path += `L${x + 4} ${HEIGHT - 3}L${x + 8} ${MIDDLE}`;
    if (mark === "both") path += `L${x + 2.5} 3L${x + 6.5} ${HEIGHT - 3}L${x + 9} ${MIDDLE}`;
    path += `L${x + STEP} ${MIDDLE}`;
  });
  return path;
}

export function htmlReport(a: Analysis, title = "Flaky test report", note = ""): string {
  const width = a.commits.length * STEP;
  const groups = (["broken", "flaky", "suspect", "steady"] as const)
    .map((verdict) => ({ verdict, tests: a.tests.filter((t) => t.verdict === verdict) }))
    .filter((g) => g.tests.length > 0);
  const names = {
    broken: "Broken, not flaky",
    flaky: "Flaky",
    suspect: "Suspicious, no proof yet",
    steady: "Steady",
  };
  const first = a.commits[0];
  const last = a.commits.at(-1);
  const row = (t: TestHealth) => `<li class="${t.verdict}">
<div class="name"><h3>${escape(t.test)}</h3>${t.verdict === "steady" ? "" : `<p>${escape(explain(t))}</p>`}</div>
<div class="chart"><svg viewBox="0 0 ${width} ${HEIGHT}" width="${width}" height="${HEIGHT}" role="img" aria-label="${describe(t.marks)}"><path d="${trace(t.marks)}"/></svg></div>
${
  t.errors.length
    ? `<details><summary>${t.errors.length === 1 ? "The error" : `${t.errors.length} different errors`}</summary><ul>${t.errors
        .map((e) => `<li><b>${e.count}&times;</b> <code>${escape(e.example)}</code></li>`)
        .join("")}</ul></details>`
    : ""
}</li>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}: ${escape(headline(a))}</title><style>${CSS}</style></head><body>
<header><h1>${escape(headline(a))}</h1>
<p>${escape(title)}. ${count(a.runs, "run")} over ${count(a.commits.length, "commit")}${
    first && last ? `, ${first.at.slice(0, 10)} to ${last.at.slice(0, 10)}` : ""
  }.${a.retryMs ? ` Retries took ${duration(a.retryMs)}.` : ""}</p>${note ? `<p class="note">${escape(note)}</p>` : ""}
<ul class="key"><li>${sample("pass")} passed</li><li>${sample("fail")} failed</li><li>${sample("both")} did both on the same commit</li></ul></header>
<main>${groups
    .map(
      (g) =>
        `<section><h2>${names[g.verdict]} <span>${g.tests.length}</span></h2><ul class="tests">${g.tests.map(row).join("\n")}</ul></section>`,
    )
    .join("\n")}</main></body></html>
`;
}

const sample = (mark: Mark) =>
  `<svg viewBox="0 0 ${STEP * 3} ${HEIGHT}" width="${STEP * 3}" height="${HEIGHT}" aria-hidden="true"><path d="${trace(["pass", mark, "pass"])}"/></svg>`;

function describe(marks: Mark[]): string {
  const of = (mark: Mark) => marks.filter((m) => m === mark).length;
  return `${of("pass")} commits passed, ${of("fail")} failed, ${of("both")} did both`;
}

export const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

// Chart-recorder paper: pale green stock with a printed grid, and one pen.
const CSS = `
:root{--paper:#eef5ec;--grid:#c5dcc6;--ink:#1c3a33;--soft:#4d6a62;--red:#b3261e;--amber:#8a5200}
*{box-sizing:border-box}body{margin:0 auto;max-width:1080px;padding:44px 24px 72px;background:var(--paper);color:var(--ink);
font:1rem/1.45 "Avenir Next","Segoe UI Variable Text","Segoe UI",Seravek,Ubuntu,Cantarell,sans-serif}
h1{font-size:clamp(1.9rem,5.2vw,3.25rem);line-height:1.05;letter-spacing:-.025em;margin:0 0 12px;max-width:20ch;text-wrap:balance}
header p{margin:0;max-width:70ch}.note{margin-top:8px!important;font-weight:600}
.key{list-style:none;display:flex;flex-wrap:wrap;gap:4px 28px;padding:0;margin:20px 0 0}.key li{display:flex;align-items:center;gap:8px}
h2{font-size:1.4rem;margin:48px 0 8px}h2 span{color:var(--soft);font-weight:400}
.tests{list-style:none;margin:0;padding:0}.tests>li{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 28px;align-items:center;
padding:12px 0;border-top:1px solid var(--grid)}
h3{font-size:1rem;font-weight:600;margin:0;overflow-wrap:anywhere}.name p{margin:3px 0 0;color:var(--soft);font-size:.9375rem}
.chart{overflow-x:auto;direction:rtl;background:linear-gradient(90deg,var(--grid) 1px,transparent 1px) 0 0/${STEP}px 100%,linear-gradient(var(--grid),var(--grid)) 0 50%/100% 1px no-repeat;
border:1px solid var(--grid)}
svg{display:block}path{fill:none;stroke:var(--ink);stroke-width:1.75;stroke-linejoin:round}
.broken path{stroke:var(--red);stroke-width:2.25}.flaky path,.suspect path{stroke:var(--amber);stroke-width:2.25}
.steady{padding:6px 0!important}.steady h3{font-weight:400}
details{grid-column:1/-1;font-size:.9375rem}summary{cursor:pointer;color:var(--soft)}details ul{padding-left:1.2em;margin:6px 0}
code{font:.875rem ui-monospace,"Cascadia Mono",Menlo,Consolas,monospace;overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
@media(max-width:720px){.tests>li{grid-template-columns:minmax(0,1fr)}}
`;
