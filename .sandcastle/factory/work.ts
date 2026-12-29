import { branchFor } from "./claim.ts";
import type { FactoryConfig, RepoConfig } from "./config.ts";
import type { GitHub } from "./github.ts";
import { inTurn } from "./inTurn.ts";
import type { JobResult, RunJob } from "./job.ts";
import { BLOCKED, IN_PROGRESS, START, START_LABELS } from "./labels.ts";
import type { Platform } from "./labels.ts";

/** How often a job starts over after the factory died in the middle of it. */
const MAX_ATTEMPTS = 3;
const MAX_REASON_CHARS = 4000;
/** GitHub refuses a body of more than 65536 characters. */
const MAX_REPORT_CHARS = 30_000;

export interface Factory {
  readonly github: GitHub;
  readonly config: Pick<FactoryConfig, "machine" | "repos">;
  readonly platform: Platform;
  readonly runJob: RunJob;
  readonly log: (message: string) => void;
}

/** An issue whose branch this machine created, and has not pushed to yet. */
export interface HeldClaim {
  readonly repo: RepoConfig;
  readonly number: number;
  readonly sha: string;
  readonly attempt: number;
  readonly baseBranch: string;
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Gives up the claim, unless the branch holds something else by now. */
export const release = async (
  { github }: Factory,
  claim: Pick<HeldClaim, "repo" | "number" | "sha">,
): Promise<void> => {
  const branch = branchFor(claim.number);
  const head = await github.branchHead(claim.repo.repo, branch);
  if (head?.sha === claim.sha) {
    await github.deleteBranch(claim.repo.repo, branch);
  }
};

const prBody = (number: number, machine: string, result: JobResult): string => {
  const parts = [
    `Closes #${number}`,
    ...result.reports.map((report) => report.slice(0, MAX_REPORT_CHARS)),
    `Implemented by the software factory on \`${machine}\`.`,
  ];
  if (result.check === "passed") {
    parts.push("The repo's check passed.");
  }
  if (result.check === "failed") {
    parts.push("⚠️ **The repo's check still fails on this branch.**");
  }
  if (result.uncommitted.length > 0) {
    const files = result.uncommitted.slice(0, 20).join("\n");
    parts.push(
      `⚠️ The agent left these files out of its commits:\n\n\`\`\`text\n${files}\n\`\`\``,
    );
  }
  return parts.join("\n\n");
};

/** Runs the job and opens its PR; returns the PR's URL. */
const implement = async (
  { github, config, runJob }: Factory,
  claim: HeldClaim,
): Promise<string> => {
  const { repo, number, baseBranch } = claim;
  const { machine } = config;
  if (claim.attempt > MAX_ATTEMPTS) {
    throw new Error(
      `The factory on \`${machine}\` stopped in the middle of this issue ${MAX_ATTEMPTS} times.`,
    );
  }
  const branch = branchFor(number);
  const issue = await github.issueText(repo.repo, number);
  const result = await runJob({
    repo,
    number,
    issue,
    branch,
    baseBranch,
    claimSha: claim.sha,
  });
  return github.openPr(repo.repo, {
    branch,
    base: baseBranch,
    title: `Fix #${number}: ${issue.title}`,
    body: prBody(number, machine, result),
  });
};

/** Works on a claimed issue, and reports on the issue when that fails. */
export const work = async (
  factory: Factory,
  claim: HeldClaim,
): Promise<void> => {
  const { github, config, log } = factory;
  const { number } = claim;
  const { repo } = claim.repo;
  const name = `${repo}#${number}`;
  // The start labels go before the claim does, so a machine that saw them
  // earlier and claims the issue after this job finds them gone.
  await inTurn([...START_LABELS, BLOCKED], async (label) =>
    github.removeLabel(repo, number, label),
  );
  await github.addLabel(repo, number, IN_PROGRESS);
  log(`${name}: started (attempt ${claim.attempt})`);
  try {
    const url = await implement(factory, claim);
    log(`${name}: opened ${url}`);
  } catch (error) {
    const reason = messageOf(error);
    log(`${name}: failed: ${reason}`);
    await github.addLabel(repo, number, BLOCKED);
    await github.comment(
      repo,
      number,
      `The software factory on \`${config.machine}\` could not finish this issue.\n\n${reason.slice(0, MAX_REASON_CHARS)}\n\nAdd \`${START}\` again to retry.`,
    );
    await release(factory, claim);
  }
  await github.removeLabel(repo, number, IN_PROGRESS);
};
