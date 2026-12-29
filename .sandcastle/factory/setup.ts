import path from "node:path";
import { NativeSandboxUnavailableError } from "@ai-hero/sandcastle";
import { bwrap } from "@ai-hero/sandcastle/sandboxes/bwrap";
import { seatbelt } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { factoryHome } from "./config.ts";
import type { FactoryConfig, RepoConfig } from "./config.ts";
import { exec } from "./exec.ts";
import { ghCli } from "./github.ts";
import { inTurn } from "./inTurn.ts";
import { BLOCKED, IN_PROGRESS, START_LABELS } from "./labels.ts";

const TOKENS = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"];

/** Never noSandbox(): the agent reads text other people wrote. */
export const nativeSandbox = () =>
  process.platform === "darwin" ? seatbelt() : bwrap();

/** The agent's login: the first of `TOKENS` that is set. */
export const agentEnv = (): Record<string, string> => {
  const key = TOKENS.find((name) => (process.env[name] ?? "") !== "");
  if (key === undefined) {
    throw new Error(
      `No agent login: put ${TOKENS.join(" or ")} in ${path.join(factoryHome(), ".env")}.`,
    );
  }
  return { [key]: process.env[key] ?? "" };
};

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error);
  }
  return error instanceof NativeSandboxUnavailableError &&
    error.fixCommand !== undefined
    ? `${error.message}\n  Fix: ${error.fixCommand}`
    : error.message;
};

const checkGitIdentity = async (): Promise<void> => {
  try {
    await exec("git", ["config", "user.email"]);
  } catch {
    throw new Error("git has no user.email: the agent's commits need one.");
  }
};

const checkRepo = async ({ repo, allowPublic }: RepoConfig): Promise<void> => {
  const info = await ghCli.repoInfo(repo);
  const found = [
    ...(info.hasIssues ? [] : ["issues are turned off"]),
    ...(info.isPrivate || allowPublic
      ? []
      : [
          'public, so strangers can write what the agent reads. Set "allowPublic": true to accept that',
        ]),
  ];
  if (found.length > 0) {
    throw new Error(`${repo}: ${found.join("; ")}.`);
  }
};

/** What is wrong with this machine's setup or its repos, in plain words. */
export const problems = async (config: FactoryConfig): Promise<string[]> => {
  const checks: (() => unknown)[] = [
    agentEnv,
    nativeSandbox,
    async () => exec("claude", ["--version"]),
    checkGitIdentity,
    ...config.repos.map((repo) => async () => checkRepo(repo)),
  ];
  const results = await Promise.allSettled(
    checks.map(async (check) => check()),
  );
  return results.flatMap((result) =>
    result.status === "rejected" ? [describeError(result.reason)] : [],
  );
};

/** Creates the factory's labels in every repo that lacks them. */
export const createLabels = async (
  { repos }: FactoryConfig,
  log: (message: string) => void,
): Promise<void> =>
  inTurn(repos, async ({ repo }) => {
    await inTurn([...START_LABELS, IN_PROGRESS, BLOCKED], async (label) =>
      ghCli.createLabel(repo, label),
    );
    log(`${repo}: labels are in place`);
  });
