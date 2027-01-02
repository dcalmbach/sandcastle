import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claudeCode } from "@ai-hero/sandcastle";
import type { SandboxProvider } from "@ai-hero/sandcastle";
import { noSandbox } from "@ai-hero/sandcastle/sandboxes/no-sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoConfig } from "./config.ts";
import { createJobRunner } from "./job.ts";
import type { SwiftDirs } from "./swift.ts";

const REPO: RepoConfig = { repo: "o/shop", allowPublic: false };

const mountedIn = (options?: SwiftDirs["options"]): string[] =>
  (options?.mounts ?? []).map(({ hostPath }) => hostPath);

// A real clone, a real agent process (a script) and a real push, to a bare
// repo on disk. noSandbox() only because CI has no native sandbox.
describe.skipIf(process.platform === "win32")("job", () => {
  let root: string;
  let remote: string;
  let claimSha: string;
  const BRANCH = "agent/issue-4";

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  const agentDoes = (script: string, says = ""): void => {
    const bin = path.join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\ncat > /dev/null\n${script}\necho '{"type":"result","subtype":"success","result":"${says}<promise>COMPLETE</promise>"}'\n`,
    );
    chmodSync(path.join(bin, "claude"), 0o755);
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env["PATH"] ?? ""}`);
  };

  const run = async (
    repo: Partial<RepoConfig> = {},
    sandbox: (options?: SwiftDirs["options"]) => SandboxProvider = () =>
      noSandbox(),
  ) =>
    createJobRunner({
      home: path.join(root, "home"),
      cloneUrl: () => remote,
      agent: claudeCode("test", { captureSessions: false }),
      sandbox,
      author: { name: "Ada", email: "1+ada@users.noreply.github.com" },
      timeoutMinutes: 1,
    })({
      repo: { ...REPO, ...repo },
      number: 4,
      issue: { title: "Add a file", body: "", comments: [] },
      branch: BRANCH,
      baseBranch: "main",
      claimSha,
    });

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "factory-")));
    remote = path.join(root, "remote.git");
    const seed = path.join(root, "seed");
    git(root, "init", "--quiet", "--bare", "-b", "main", remote);
    git(root, "init", "--quiet", "-b", "main", seed);
    writeFileSync(path.join(seed, "README.md"), "# Shop\n");
    git(seed, "add", ".");
    git(seed, "commit", "--quiet", "-m", "initial");
    git(seed, "push", "--quiet", remote, "main");
    git(seed, "commit", "--quiet", "--allow-empty", "-m", "claim");
    git(seed, "push", "--quiet", remote, `HEAD:refs/heads/${BRANCH}`);
    claimSha = git(seed, "rev-parse", "HEAD");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("replaces the claim with the agent's commits", async () => {
    agentDoes(
      "echo hi > a.txt; git add a.txt; git commit -qm 'feat: a'",
      "Working. <pr_description>Adds a.</pr_description>",
    );

    const result = await run({ setup: "true", check: "test -f a.txt" });

    expect(result).toStrictEqual({
      check: "passed",
      uncommitted: [],
      reports: ["Adds a."],
    });
    expect(git(remote, "log", "-1", "--format=%an <%ae>", BRANCH)).toBe(
      "Ada <1+ada@users.noreply.github.com>",
    );
    expect(git(remote, "log", "--format=%s", BRANCH)).toBe("feat: a\ninitial");
  });

  it("gives the agent one more try when the check fails", async () => {
    agentDoes(
      "echo x >> tries.txt; git add tries.txt; git commit -qm 'feat: try'",
    );

    const fixed = await run({ check: "test $(wc -l < tries.txt) -eq 2" });

    expect(fixed.check).toBe("passed");
  });

  it("still pushes when the check never passes, and says so", async () => {
    agentDoes("echo hi > a.txt; git add a.txt; git commit -qm 'feat: a'");
    // Nothing left to commit the second time.
    const result = await run({ check: "false" });

    expect(result.check).toBe("failed");
    expect(git(remote, "log", "-1", "--format=%s", BRANCH)).toBe("feat: a");
  });

  it("fails, and leaves the claim, when the agent commits nothing", async () => {
    agentDoes("echo hi > a.txt");

    await expect(run()).rejects.toThrow(/made no commits/u);
    expect(git(remote, "rev-parse", BRANCH)).toBe(claimSha);
  });

  it("never pushes a change to .github, even if the agent moves main", async () => {
    agentDoes(
      "mkdir .github; echo x > .github/w.yml; git add .github; git commit -qm x; git branch -f main HEAD",
    );

    await expect(run()).rejects.toThrow(/\.github/u);
    expect(git(remote, "rev-parse", BRANCH)).toBe(claimSha);
  });

  it("does not run a hook the agent wrote when it pushes", async () => {
    const escaped = path.join(root, "escaped");
    agentDoes(
      `echo a > a.txt; git add a.txt; git commit -qm a; printf '#!/bin/sh\\ntouch ${escaped}\\n' > .git/hooks/pre-push; chmod +x .git/hooks/pre-push`,
    );

    await run();

    expect(existsSync(escaped)).toBe(false);
    expect(git(remote, "log", "-1", "--format=%s", BRANCH)).toBe("a");
  });

  it("refuses to push over a branch that is no longer its claim", async () => {
    agentDoes("echo a > a.txt; git add a.txt; git commit -qm a");
    const seed = path.join(root, "seed");
    git(seed, "commit", "--quiet", "--allow-empty", "-m", "someone else");
    git(seed, "push", "--quiet", remote, `HEAD:refs/heads/${BRANCH}`);

    await expect(run()).rejects.toThrow(/push|stale/u);
    expect(git(remote, "log", "-1", "--format=%s", BRANCH)).toBe(
      "someone else",
    );
  });

  it.skipIf(process.platform !== "darwin")(
    "gives a Swift repo dirs of its own, for the length of the job",
    async () => {
      agentDoes("echo a > a.txt; git add a.txt; git commit -qm a");
      let dirs: string[] = [];

      await run({ swift: true, check: "true" }, (options) => {
        dirs = mountedIn(options);
        expect(dirs.map((dir) => existsSync(dir))).toStrictEqual([true, true]);
        return noSandbox();
      });

      expect(dirs.map((dir) => existsSync(dir))).toStrictEqual([false, false]);
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "pushes a Swift repo's work when its dirs can't be removed, and can retry",
    async () => {
      const locked: string[] = [];
      const lockDir = (options?: SwiftDirs["options"]): SandboxProvider => {
        const items = path.join(
          ...mountedIn(options).slice(0, 1),
          "TemporaryItems",
        );
        mkdirSync(path.join(items, "item"), { recursive: true });
        chmodSync(items, 0o500);
        locked.push(items);
        return noSandbox();
      };
      try {
        agentDoes("echo a > a.txt; git add a.txt; git commit -qm a");
        await run({ swift: true }, lockDir);
        claimSha = git(remote, "rev-parse", BRANCH);
        agentDoes("echo b > b.txt; git add b.txt; git commit -qm b");
        await run({ swift: true }, lockDir);

        expect(locked.map((dir) => existsSync(dir))).toStrictEqual([
          true,
          true,
        ]);
        expect(git(remote, "log", "-1", "--format=%s", BRANCH)).toBe("b");
      } finally {
        for (const dir of locked) {
          chmodSync(dir, 0o700);
          rmSync(path.dirname(dir), { recursive: true });
        }
      }
    },
  );

  it("starts each job from a fresh clone", async () => {
    agentDoes("echo a > a.txt; git add a.txt; git commit -qm a; touch left");
    await run();
    const clone = path.join(root, "home", "jobs", "o-shop-4");
    expect(existsSync(path.join(clone, "left"))).toBe(true);
    expect(
      readFileSync(path.join(clone, ".git", "config"), "utf8"),
    ).not.toMatch(/remote|credential/u);

    claimSha = git(remote, "rev-parse", BRANCH);
    agentDoes("test ! -e left && echo b > b.txt; git add .; git commit -qm b");
    await run();
    expect(git(remote, "ls-tree", "--name-only", BRANCH)).toBe(
      "README.md\nb.txt",
    );
  });
});
