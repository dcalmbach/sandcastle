import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { exec } from "./exec.ts";
import type { Author } from "./github.ts";

/**
 * `gh`'s login, handed to one git command. Never stored in the checkout's
 * config, which the agent can read.
 */
const CREDENTIALS = [
  "-c",
  "credential.helper=",
  "-c",
  "credential.helper=!gh auth git-credential",
];

export const githubUrl = (repo: string): string =>
  `https://github.com/${repo}.git`;

/** A job's own clone. The agent writes it, so nothing in it runs on the host. */
export interface Workspace {
  readonly dir: string;
  readonly url: string;
  readonly branch: string;
  /** The commit the branch starts from. Kept here: the agent can move refs. */
  readonly base: string;
}

/** Clones `url` afresh into `dir`, on a new `branch`, with no remote. */
export const createWorkspace = async (options: {
  readonly dir: string;
  readonly url: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly author: Author;
}): Promise<Workspace> => {
  const { dir, url, branch, baseBranch, author } = options;
  // Whatever an earlier job left here was written by its agent.
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.dirname(dir), { recursive: true });
  await exec("git", [
    ...CREDENTIALS,
    "clone",
    "--quiet",
    "--single-branch",
    `--branch=${baseBranch}`,
    "--",
    url,
    dir,
  ]);
  const git = async (...args: string[]) => exec("git", args, { cwd: dir });
  await git("remote", "remove", "origin");
  await git("config", "user.name", author.name);
  await git("config", "user.email", author.email);
  await git("checkout", "--quiet", "-b", branch);
  const head = await git("rev-parse", "HEAD");
  return { dir, url, branch, base: head.trim() };
};

export const commitCount = async (workspace: Workspace): Promise<number> =>
  Number(
    await exec(
      "git",
      [
        "rev-list",
        "--count",
        `${workspace.base}..refs/heads/${workspace.branch}`,
      ],
      { cwd: workspace.dir },
    ),
  );

/** Files the agent left out of its commits. */
export const uncommittedFiles = async (
  workspace: Workspace,
): Promise<string[]> => {
  const status = await exec("git", ["status", "--porcelain"], {
    cwd: workspace.dir,
  });
  return status.split("\n").filter((line) => line !== "");
};

/** Whether the branch changes `.github/`, whose workflows can reach secrets. */
export const changesWorkflows = async (
  workspace: Workspace,
): Promise<boolean> => {
  const changed = await exec(
    "git",
    [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      workspace.base,
      `refs/heads/${workspace.branch}`,
      "--",
      ".github",
    ],
    { cwd: workspace.dir },
  );
  return changed.trim() !== "";
};

/**
 * Replaces the claim on GitHub with the agent's commits. The lease refuses
 * when the branch is no longer the claim this job made. Hooks are off: the
 * agent could have written one, and it would run on the host.
 */
export const push = async (
  workspace: Workspace,
  claimSha: string,
): Promise<void> => {
  const ref = `refs/heads/${workspace.branch}`;
  await exec(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      ...CREDENTIALS,
      "push",
      "--quiet",
      `--force-with-lease=${ref}:${claimSha}`,
      "--",
      workspace.url,
      `${ref}:${ref}`,
    ],
    { cwd: workspace.dir },
  );
};
