export type Status = "pass" | "fail" | "skip";

/** One attempt at one test, as read from a report. */
export interface Attempt {
  /** Stable name: file or class, then the titles. */
  test: string;
  status: Status;
  ms: number;
  /** First useful line of the failure. */
  error?: string;
}

/** Everything one CI run said. One line of the history file. */
export interface RunRecord {
  run: string;
  commit: string;
  branch: string;
  /** ISO time the run started. */
  at: string;
  attempts: Attempt[];
}
