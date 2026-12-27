import { spawn } from "node:child_process";
import type { RunJob } from "./job.ts";

/** Keeps an idle Mac from sleeping while a job runs. */
export const awake =
  (runJob: RunJob): RunJob =>
  async (job) => {
    const caffeinate = spawn("caffeinate", ["-i", "-w", String(process.pid)], {
      stdio: "ignore",
    });
    caffeinate.on("error", () => {
      // Without it the job still runs; the Mac may just sleep.
    });
    try {
      return await runJob(job);
    } finally {
      caffeinate.kill();
    }
  };
