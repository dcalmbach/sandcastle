import path from "node:path";
import * as sandcastle from "@ai-hero/sandcastle";
import type { AgentProvider, SandboxProvider } from "@ai-hero/sandcastle";
import type { RepoConfig } from "./config.ts";
import type { Author, IssueText } from "./github.ts";
import { fixPrompt, implementPrompt, reportIn } from "./prompt.ts";
import {
  changesWorkflows,
  commitCount,
  createWorkspace,
  push,
  uncommittedFiles,
} from "./workspace.ts";
import type { Workspace } from "./workspace.ts";
import { swiftDirs } from "./swift.ts";
import type { SwiftDirs } from "./swift.ts";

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
  /** What the agent wrote for the PR: on its work, then on any fix. */
  readonly reports: readonly string[];
}

/** Implements an issue and pushes the branch; rejects when it can't. */
export type RunJob = (job: Job) => Promise<JobResult>;

const tail = (text: string, chars = OUTPUT_TAIL_CHARS): string =>
  text.trim().slice(-chars);

interface Deps {
  readonly home: string;
  readonly cloneUrl: (repo: string) => string;
  readonly agent: AgentProvider;
  readonly sandbox: (options?: SwiftDirs["options"]) => SandboxProvider;
  /** Whom the agent's commits are by. */
  readonly author: Author;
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

/** Runs prompts in the job's sandbox and its log, and collects the reports. */
const agentIn = (
  sandbox: sandcastle.Sandbox,
  { deps, job, signal }: { deps: Deps; job: Job; signal: AbortSignal },
) => {
  const reports: string[] = [];
  const logging = {
    type: "file",
    path: path.join(deps.home, "logs", `${slugOf(job)}-${Date.now()}.log`),
  } as const;
  const runAgent = async (prompt: string) => {
    const result = await sandbox.run({
      name: slugOf(job),
      agent: deps.agent,
      prompt,
      logging,
      signal,
    });
    const report = reportIn(result.stdout);
    if (report !== undefined) {
      reports.push(report);
    }
    return result;
  };
  return { runAgent, reports };
};

const usesSwiftDirs = ({ repo }: Job): boolean =>
  repo.swift === true && process.platform === "darwin";

/** Everything that happens in the sandbox. */
const implement = async (
  deps: Deps,
  job: Job,
  workspace: Workspace,
): Promise<Pick<JobResult, "check" | "reports">> => {
  const { repo, branch } = job;
  const signal = AbortSignal.timeout(deps.timeoutMinutes * 60_000);
  const sandbox = await openSandbox(deps, job, workspace.dir);
  try {
    const { runAgent, reports } = agentIn(sandbox, { deps, job, signal });
    const { stdout } = await runAgent(
      implementPrompt({
        ...job,
        repo: repo.repo,
        check: repo.check,
        swift: usesSwiftDirs(job),
      }),
    );
    if ((await commitCount(workspace)) === 0) {
      throw new Error(
        `The agent made no commits. It ended with:\n\n${tail(stdout, 2000)}`,
      );
    }
    const { check: command } = repo;
    const check =
      command === undefined
        ? "none"
        : await runCheck(sandbox, command, {
            signal,
            fix: async (output) =>
              runAgent(fixPrompt({ check: command, output, branch })),
          });
    return { check, reports };
  } finally {
    // Before the host touches the checkout: closing the sandbox stops what
    // the agent left running.
    await sandbox.close();
  }
};

/** `implement`, with the dirs Swift needs around it where the repo asks. */
const implementWithDirs: typeof implement = async (deps, job, workspace) => {
  if (!usesSwiftDirs(job)) {
    return implement(deps, job, workspace);
  }
  const { options, remove } = await swiftDirs(slugOf(job));
  const sandbox = () => deps.sandbox(options);
  try {
    return await implement({ ...deps, sandbox }, job, workspace);
  } finally {
    await remove();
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
      author: deps.author,
    });
    const done = await implementWithDirs(deps, job, workspace);
    if (await changesWorkflows(workspace)) {
      throw new Error(
        `The agent changed files under .github/, which the factory never pushes. Its work is in ${workspace.dir} on the machine that ran it, until the next try.`,
      );
    }
    const uncommitted = await uncommittedFiles(workspace);
    await push(workspace, job.claimSha);
    return { ...done, uncommitted };
  };
