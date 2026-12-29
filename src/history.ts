import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { RunRecord } from "./types.ts";

/** History is one JSON object per line, so it diffs well and a broken line costs one run, not all of them. */
export async function readHistory(path: string): Promise<{ runs: RunRecord[]; skipped: number }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { runs: [], skipped: 0 };
    throw error;
  }
  const runs: RunRecord[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const run = JSON.parse(line) as RunRecord;
      if (typeof run.commit !== "string" || !Array.isArray(run.attempts)) throw new Error("not a run");
      runs.push(run);
    } catch {
      skipped++;
    }
  }
  return { runs, skipped };
}

/** Adds a run, or extends it when the same run is reported in parts, such as shards. Keeps the newest `keep`. */
export function addRun(runs: RunRecord[], run: RunRecord, keep: number): RunRecord[] {
  const existing = runs.find((r) => r.run === run.run && r.commit === run.commit);
  const next = existing
    ? runs.map((r) => (r === existing ? { ...r, attempts: [...r.attempts, ...run.attempts] } : r))
    : [...runs, run];
  return next.sort((a, b) => a.at.localeCompare(b.at)).slice(-keep);
}

export async function writeHistory(path: string, runs: RunRecord[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // Write beside it and swap, so a cancelled job can't leave half a file.
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, runs.map((run) => JSON.stringify(run) + "\n").join(""));
  await rename(temporary, path);
}
