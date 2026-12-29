import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { activityIn } from "./activity.ts";
import type { Activity, Item } from "./activity.ts";
import type { FactoryConfig } from "./config.ts";
import { isRunning } from "./lock.ts";
import { messageOf } from "./work.ts";

interface AgentLog {
  readonly file: string;
  readonly ageSeconds: number;
}

export interface Status {
  readonly machine: string;
  readonly running: boolean;
  readonly agentLog: AgentLog | undefined;
  readonly repos: readonly (
    | Activity
    | { readonly repo: string; readonly error: string }
  )[];
}

const newestLog = async (home: string): Promise<AgentLog | undefined> => {
  const dir = path.join(home, "logs");
  // No directory yet: no job has run on this machine.
  const names = await readdir(dir).catch(() => []);
  const logs = await Promise.all(
    names
      .filter((name) => name.endsWith(".log"))
      .map(async (name) => {
        const file = path.join(dir, name);
        const { mtimeMs } = await stat(file);
        return { file, ageSeconds: Math.round((Date.now() - mtimeMs) / 1000) };
      }),
  );
  logs.sort((a, b) => a.ageSeconds - b.ageSeconds);
  return logs[0];
};

export const readStatus = async (
  home: string,
  config: FactoryConfig,
): Promise<Status> => {
  const [running, agentLog, repos] = await Promise.all([
    isRunning(home),
    newestLog(home),
    Promise.all(
      config.repos.map(async ({ repo }) =>
        activityIn(repo).catch((error: unknown) => ({
          repo,
          error: messageOf(error),
        })),
      ),
    ),
  ]);
  return { machine: config.machine, running, agentLog, repos };
};

const ago = (seconds: number): string => {
  if (seconds < 120) {
    return `${seconds} s ago`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 120
    ? `${minutes} min ago`
    : `${Math.round(minutes / 60)} h ago`;
};

const section = (
  title: string,
  items: readonly Item[],
  note: (item: Item) => string = () => "",
): string[] =>
  items.length === 0
    ? []
    : [
        `  ${title}`,
        ...items.map(
          (item) =>
            `    #${item.number} ${item.title}${note(item)}\n      ${item.url}`,
        ),
      ];

const repoLines = (repo: Status["repos"][number]): string[] => {
  if ("error" in repo) {
    return [repo.repo, `  can't be read: ${repo.error}`];
  }
  const claims = new Map(repo.working.map((i) => [i.number, i.claim]));
  const lines = [
    ...section("Working", repo.working, ({ number }) => {
      const claim = claims.get(number);
      return claim === undefined
        ? ""
        : ` (on ${claim.machine}, attempt ${claim.attempt})`;
    }),
    ...section("Waiting", repo.waiting),
    ...section("Blocked (the reason is in the issue)", repo.blocked),
    ...section("Open PRs", repo.pullRequests),
  ];
  return [repo.repo, ...(lines.length === 0 ? ["  nothing to do"] : lines)];
};

export const formatStatus = (status: Status): string => {
  const { machine, running, agentLog, repos } = status;
  const lines = [
    `Factory on ${machine}: ${running ? "running" : "NOT RUNNING"}`,
    agentLog === undefined
      ? "Agent log: none yet"
      : `Agent log: ${agentLog.file} (last written ${ago(agentLog.ageSeconds)})`,
    ...repos.map((repo) => `\n${repoLines(repo).join("\n")}`),
  ];
  return lines.join("\n");
};
