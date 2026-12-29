import { describe, expect, it, vi } from "vitest";
import { claimMessage } from "./claim.ts";
import type { RepoConfig } from "./config.ts";
import { createDispatcher } from "./dispatcher.ts";
import type { GitHub, PullRequest } from "./github.ts";
import type { RunJob } from "./job.ts";
import type { Platform } from "./labels.ts";

const REPO: RepoConfig = { repo: "o/shop", allowPublic: false };

/** GitHub in memory: one repo's issues, branches and PRs. */
class FakeGitHub implements GitHub {
  isPrivate = true;
  readonly issues = new Map<number, { open: boolean; labels: Set<string> }>();
  readonly heads = new Map<string, { sha: string; message: string }>();
  readonly comments: string[] = [];
  readonly prs: PullRequest[] = [];
  private commits = 0;

  addIssue(number: number, ...labels: string[]): void {
    this.issues.set(number, { open: true, labels: new Set(labels) });
  }
  labelsOf(number: number): string[] {
    return [...this.issue(number).labels];
  }
  private issue(number: number) {
    const issue = this.issues.get(number);
    if (issue === undefined) {
      throw new Error(`no issue ${number}`);
    }
    return issue;
  }

  repoInfo: GitHub["repoInfo"] = async () => ({
    isPrivate: this.isPrivate,
    hasIssues: true,
    defaultBranch: "main",
  });
  openIssues: GitHub["openIssues"] = async (_repo, label) =>
    [...this.issues]
      .filter(([, issue]) => issue.open && issue.labels.has(label))
      .map(([number]) => ({
        number,
        createdAt: `2026-01-${String(number).padStart(2, "0")}`,
      }));
  issueState: GitHub["issueState"] = async (_repo, number) => ({
    open: this.issue(number).open,
    labels: this.labelsOf(number),
  });
  issueText: GitHub["issueText"] = async (_repo, number) => ({
    title: `Issue ${number}`,
    body: "Do it",
    comments: [],
  });
  branches: GitHub["branches"] = async (_repo, prefix) =>
    [...this.heads.keys()].filter((name) => name.startsWith(prefix));
  branchHead: GitHub["branchHead"] = async (_repo, branch) =>
    this.heads.get(branch);
  createClaim: GitHub["createClaim"] = async (_repo, { branch, message }) => {
    if (this.heads.has(branch)) {
      return undefined;
    }
    this.commits += 1;
    const sha = `claim-${this.commits}`;
    this.heads.set(branch, { sha, message });
    return sha;
  };
  deleteBranch: GitHub["deleteBranch"] = async (_repo, branch) => {
    this.heads.delete(branch);
  };
  addLabel: GitHub["addLabel"] = async (_repo, number, label) => {
    this.issue(number).labels.add(label);
  };
  removeLabel: GitHub["removeLabel"] = async (_repo, number, label) => {
    this.issue(number).labels.delete(label);
  };
  createLabel: GitHub["createLabel"] = async () => undefined;
  comment: GitHub["comment"] = async (_repo, _number, body) => {
    this.comments.push(body);
  };
  openPr: GitHub["openPr"] = async (_repo, pr) => {
    this.prs.push(pr);
    return "https://github.test/pull/1";
  };
}

/** A job that pushes: the claim gives way to the agent's commit. */
const pushes =
  (github: FakeGitHub, done: number[] = []): RunJob =>
  async (job) => {
    github.heads.set(job.branch, { sha: "work", message: "feat: work" });
    done.push(job.number);
    return {
      check: "passed",
      uncommitted: [],
      reports: ["Adds the thing."],
    };
  };

const factoryOn = (
  github: GitHub,
  options: {
    machine?: string;
    platform?: Platform;
    runJob: RunJob;
    repo?: RepoConfig;
  },
) =>
  createDispatcher({
    github,
    config: {
      machine: options.machine ?? "mac",
      repos: [options.repo ?? REPO],
    },
    platform: options.platform ?? "mac",
    runJob: options.runJob,
    log: () => undefined,
  });

describe("dispatcher", () => {
  it("implements a labelled issue and opens a PR that closes it", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement", "bug");

    const took = await factoryOn(github, {
      runJob: pushes(github),
    }).pollOnce();

    expect(took).toBe(true);
    expect(github.prs).toMatchObject([
      { branch: "agent/issue-4", base: "main" },
    ]);
    expect(github.prs[0]?.body).toMatch(/^Closes #4\n\nAdds the thing\./u);
    expect(github.labelsOf(4)).toStrictEqual(["bug"]);
  });

  it("gives an issue to one of two machines that poll at the same time", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement");
    const done: number[] = [];
    const runJob = pushes(github, done);

    const took = await Promise.all([
      factoryOn(github, { machine: "mac", platform: "mac", runJob }).pollOnce(),
      factoryOn(github, {
        machine: "tower",
        platform: "linux",
        runJob,
      }).pollOnce(),
    ]);

    expect(took.filter(Boolean)).toHaveLength(1);
    expect(done).toStrictEqual([4]);
  });

  it("leaves the other platform's issues alone", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement:linux");
    const runJob = pushes(github);

    await expect(factoryOn(github, { runJob }).pollOnce()).resolves.toBe(false);
    await expect(
      factoryOn(github, { platform: "linux", runJob }).pollOnce(),
    ).resolves.toBe(true);
  });

  it("does not start an issue another machine finished since it was listed", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement");
    const list = github.openIssues;
    github.openIssues = async (repo, label) => {
      const issues = await list(repo, label);
      await github.removeLabel(repo, 4, "agent:implement");
      return issues;
    };
    const done: number[] = [];

    const took = await factoryOn(github, {
      runJob: pushes(github, done),
    }).pollOnce();

    expect(took).toBe(false);
    expect(done).toStrictEqual([]);
    expect(github.heads.size).toBe(0);
  });

  it("reports a failed job on the issue and frees it for a retry", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement");
    const failing = factoryOn(github, {
      runJob: async () => {
        throw new Error("The agent made no commits");
      },
    });

    await failing.pollOnce();

    expect(github.labelsOf(4)).toStrictEqual(["agent:blocked"]);
    expect(github.comments[0]).toContain("The agent made no commits");
    expect(github.heads.size).toBe(0);

    await github.addLabel("o/shop", 4, "agent:implement");
    await factoryOn(github, { runJob: pushes(github) }).pollOnce();
    expect(github.prs).toHaveLength(1);
    expect(github.labelsOf(4)).toStrictEqual([]);
  });

  it("explains why it won't start on a branch that holds work", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement");
    github.heads.set("agent/issue-4", { sha: "x", message: "feat: work" });

    const took = await factoryOn(github, { runJob: pushes(github) }).pollOnce();

    expect(took).toBe(false);
    expect(github.comments[0]).toContain("already holds work");
    expect(github.labelsOf(4)).toStrictEqual([]);
    expect(github.heads.get("agent/issue-4")?.sha).toBe("x");
  });

  it("takes its own claim up again after a crash, and leaves others' alone", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:in-progress");
    github.addIssue(5, "agent:in-progress");
    for (const [issue, machine] of [
      [4, "mac"],
      [5, "tower"],
    ] as const) {
      github.heads.set(`agent/issue-${issue}`, {
        sha: `old-${issue}`,
        message: claimMessage({ issue, machine, attempt: 1 }),
      });
    }
    const done: number[] = [];

    await factoryOn(github, { runJob: pushes(github, done) }).pollOnce();

    expect(done).toStrictEqual([4]);
    expect(github.heads.get("agent/issue-5")?.sha).toBe("old-5");
  });

  it("gives up on an issue that keeps taking the factory down", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:in-progress");
    github.heads.set("agent/issue-4", {
      sha: "old",
      message: claimMessage({ issue: 4, machine: "mac", attempt: 3 }),
    });
    const done: number[] = [];

    await factoryOn(github, { runJob: pushes(github, done) }).pollOnce();

    expect(done).toStrictEqual([]);
    expect(github.labelsOf(4)).toStrictEqual(["agent:blocked"]);
    expect(github.heads.size).toBe(0);
  });

  it("takes its claim up again when GitHub failed right after it", async () => {
    const github = new FakeGitHub();
    github.addIssue(4, "agent:implement");
    vi.spyOn(github, "issueState").mockRejectedValueOnce(new Error("HTTP 502"));
    const factory = factoryOn(github, { runJob: pushes(github) });

    await expect(factory.pollOnce()).resolves.toBe(false);
    await factory.pollOnce();

    expect(github.prs).toHaveLength(1);
  });

  it("skips a public repo unless the config allows it", async () => {
    const github = new FakeGitHub();
    github.isPrivate = false;
    github.addIssue(4, "agent:implement");
    const runJob = pushes(github);

    await expect(factoryOn(github, { runJob }).pollOnce()).resolves.toBe(false);
    await expect(
      factoryOn(github, {
        runJob,
        repo: { ...REPO, allowPublic: true },
      }).pollOnce(),
    ).resolves.toBe(true);
  });
});
