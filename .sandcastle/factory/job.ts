import path from "node:path";
import * as sandcastle from "@ai-hero/sandcastle";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import type { RepoConfig } from "./config.ts";
import type { IssueText } from "./github.ts";
import { fixPrompt, implementPrompt } from "./prompt.ts";
import {
  changesWorkflows,
  commitCount,
  createWorkspace,
  push,
  uncommittedFiles,
} from "./workspace.ts";
import type { Workspace } from "./workspace.ts";

const SETUP_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_TAIL_CHARS = 8000;

export interface Job {
  readonly repo: RepoConfig;
  readonly number: number;
  readonly issue: IssueText;
  readonly branch: string;
  readonly baseBranch: string;
  /** The commit of this job's claim, which its push replaces. */
  readonly claimSha: string;
}

export interface JobResult {
  readonly check: "passed" | "failed" | "none";
  readonly uncommitted: readonly string[];
}

/** Implements an issue and pushes the branch; rejects when it can't. */
export type RunJob = (job: Job) => Promise<JobResult>;

const tail = (text: string, chars = OUTPUT_TAIL_CHARS): string =>
  text.trim().slice(-chars);

interface Deps {
  readonly home: string;
  readonly cloneUrl: (repo: string) => string;
  readonly agent: AgentProvider;
  readonly sandbox: () => SandboxProvider;
  readonly timeoutMinutes: number;
}

const slugOf = (job: Job): string =>
  `${job.repo.repo.replace("/", "-")}-${job.number}`;

const openSandbox = async (deps: Deps, job: Job, cwd: string) => {
  const { setup } = job.repo;
  return sandcastle.createSandbox({
    branchStrategy: { type: "head" },
    cwd,
    sandbox: deps.sandbox(),
    hooks: {
      sandbox: {
        onSandboxReady:
          setup === undefined
            ? []
            : [{ command: setup, timeoutMs: SETUP_TIMEOUT_MS }],
      },
    },
  });
};

/** Runs the check, and the agent once more when it fails. */
const runCheck = async (
  sandbox: sandcastle.Sandbox,
  command: string,
  context: {
    readonly signal: AbortSignal;
    readonly fix: (output: string) => Promise<unknown>;
  },
): Promise<"passed" | "failed"> => {
  const { signal, fix } = context;
  const first = await sandbox.exec(command, { signal });
  if (first.exitCode === 0) {
    return "passed";
  }
  await fix(tail(`${first.stdout}\n${first.stderr}`));
  const second = await sandbox.exec(command, { signal });
  return second.exitCode === 0 ? "passed" : "failed";
};

/** Everything that happens in the sandbox. */
const implement = async (
  deps: Deps,
  job: Job,
  workspace: Workspace,
): Promise<JobResult["check"]> => {
  const { repo, branch } = job;
  const signal = AbortSignal.timeout(deps.timeoutMinutes * 60_000);
  const logging = {
    type: "file",
    path: path.join(deps.home, "logs", `${slugOf(job)}-${Date.now()}.log`),
  } as const;
  const sandbox = await openSandbox(deps, job, workspace.dir);
  try {
    const runAgent = async (prompt: string) =>
      sandbox.run({
        name: slugOf(job),
        agent: deps.agent,
        prompt,
        logging,
        signal,
      });
    const { stdout } = await runAgent(
      implementPrompt({ ...job, repo: repo.repo, check: repo.check }),
    );
    if ((await commitCount(workspace)) === 0) {
      throw new Error(
        `The agent made no commits. It ended with:\n\n${tail(stdout, 2000)}`,
      );
    }
    const { check } = repo;
    return check === undefined
      ? "none"
      : await runCheck(sandbox, check, {
          signal,
          fix: async (output) => runAgent(fixPrompt({ check, output, branch })),
        });
  } finally {
    // Before the host touches the checkout: closing the sandbox stops what
    // the agent left running.
    await sandbox.close();
  }
};

export const createJobRunner =
  (deps: Deps): RunJob =>
  async (job) => {
    const workspace = await createWorkspace({
      dir: path.join(deps.home, "jobs", slugOf(job)),
      url: deps.cloneUrl(job.repo.repo),
      branch: job.branch,
      baseBranch: job.baseBranch,
    });
    const check = await implement(deps, job, workspace);
    if (await changesWorkflows(workspace)) {
      throw new Error(
        `The agent changed files under .github/, which the factory never pushes. Its work is in ${workspace.dir} on the machine that ran it, until the next try.`,
      );
    }
    const uncommitted = await uncommittedFiles(workspace);
    await push(workspace, job.claimSha);
    return { check, uncommitted };
  };
