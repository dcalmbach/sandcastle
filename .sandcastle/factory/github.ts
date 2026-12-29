import { z } from "zod";
import { CommandError, exec } from "./exec.ts";

export interface Issue {
  readonly number: number;
  readonly createdAt: string;
}

export interface IssueText {
  readonly title: string;
  readonly body: string;
  readonly comments: readonly { author: string; body: string }[];
}

/** A git identity. */
export interface Author {
  readonly name: string;
  readonly email: string;
}

export interface PullRequest {
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

/** What the factory needs from GitHub. */
export interface GitHub {
  readonly repoInfo: (repo: string) => Promise<{
    readonly isPrivate: boolean;
    readonly hasIssues: boolean;
    readonly defaultBranch: string;
  }>;
  readonly openIssues: (repo: string, label: string) => Promise<Issue[]>;
  readonly issueState: (
    repo: string,
    issue: number,
  ) => Promise<{ readonly open: boolean; readonly labels: string[] }>;
  readonly issueText: (repo: string, issue: number) => Promise<IssueText>;
  /** Branches whose name starts with `prefix`. */
  readonly branches: (repo: string, prefix: string) => Promise<string[]>;
  /** The branch's head commit, or undefined when there is no such branch. */
  readonly branchHead: (
    repo: string,
    branch: string,
  ) => Promise<{ readonly sha: string; readonly message: string } | undefined>;
  /**
   * Creates `branch` with one empty commit on top of `base` and returns its
   * sha, or undefined when the branch exists. GitHub creates a ref once, so
   * of two machines that try at the same time, exactly one gets a sha.
   */
  readonly createClaim: (
    repo: string,
    claim: {
      readonly branch: string;
      readonly base: string;
      readonly message: string;
    },
  ) => Promise<string | undefined>;
  readonly deleteBranch: (repo: string, branch: string) => Promise<void>;
  readonly addLabel: (
    repo: string,
    issue: number,
    label: string,
  ) => Promise<void>;
  readonly removeLabel: (
    repo: string,
    issue: number,
    label: string,
  ) => Promise<void>;
  readonly createLabel: (repo: string, label: string) => Promise<void>;
  readonly comment: (
    repo: string,
    issue: number,
    body: string,
  ) => Promise<void>;
  /** Opens a PR, as a draft where the repo's plan has drafts; returns its URL. */
  readonly openPr: (repo: string, pr: PullRequest) => Promise<string>;
}

const gh = async (args: readonly string[], stdin?: string): Promise<string> =>
  exec("gh", args, stdin === undefined ? {} : { stdin });

/** Runs `gh` and parses the JSON it prints. */
export const ghJson = async <T>(
  schema: z.ZodType<T>,
  args: readonly string[],
  body?: unknown,
): Promise<T> => {
  const text =
    body === undefined
      ? await gh(args)
      : await gh([...args, "--input", "-"], JSON.stringify(body));
  return schema.parse(JSON.parse(text));
};

/** `undefined` in place of a failure whose stderr matches `pattern`. */
const unless = async <T>(
  pattern: RegExp,
  result: Promise<T>,
): Promise<T | undefined> =>
  result.catch((error: unknown) => {
    if (error instanceof CommandError && pattern.test(error.stderr)) {
      return undefined;
    }
    throw error;
  });

const NOT_FOUND = /HTTP 404/u;

const Commit = z.object({
  sha: z.string(),
  message: z.string(),
  tree: z.object({ sha: z.string() }),
});
const Ref = z.object({
  ref: z.string(),
  object: z.object({ sha: z.string() }),
});
const Repo = z.object({
  private: z.boolean(),
  has_issues: z.boolean(),
  default_branch: z.string(),
});
const Issues = z.array(z.object({ number: z.number(), createdAt: z.string() }));
const State = z.object({
  state: z.string(),
  labels: z.array(z.object({ name: z.string() })),
});
const Text = z.object({
  title: z.string(),
  body: z.string(),
  comments: z.array(
    z.object({
      author: z.object({ login: z.string() }).nullable(),
      body: z.string(),
    }),
  ),
});

const headOf = async (repo: string, branch: string) => {
  const ref = await ghJson(Ref, [
    "api",
    `repos/${repo}/git/ref/heads/${branch}`,
  ]);
  return ghJson(Commit, ["api", `repos/${repo}/git/commits/${ref.object.sha}`]);
};

const User = z.object({
  id: z.number(),
  login: z.string(),
  name: z.string().nullable(),
});

/**
 * The logged-in user with GitHub's noreply address, which links commits to
 * the account without showing the address in this machine's git config.
 */
export const noreplyAuthor = async (): Promise<Author> => {
  const { id, login, name } = await ghJson(User, ["api", "user"]);
  return {
    name: name === null || name === "" ? login : name,
    email: `${id}+${login}@users.noreply.github.com`,
  };
};

/** GitHub through the host's `gh` CLI and its login. */
export const ghCli: GitHub = {
  repoInfo: async (repo) => {
    const info = await ghJson(Repo, ["api", `repos/${repo}`]);
    return {
      isPrivate: info.private,
      hasIssues: info.has_issues,
      defaultBranch: info.default_branch,
    };
  },
  openIssues: async (repo, label) =>
    ghJson(Issues, [
      "issue",
      "list",
      `--repo=${repo}`,
      "--state=open",
      `--label=${label}`,
      "--limit=100",
      "--json=number,createdAt",
    ]),
  issueState: async (repo, issue) => {
    const state = await ghJson(State, ["api", `repos/${repo}/issues/${issue}`]);
    return {
      open: state.state === "open",
      labels: state.labels.map((label) => label.name),
    };
  },
  issueText: async (repo, issue) => {
    const text = await ghJson(Text, [
      "issue",
      "view",
      String(issue),
      `--repo=${repo}`,
      "--json=title,body,comments",
    ]);
    return {
      title: text.title,
      body: text.body,
      comments: text.comments.map((comment) => ({
        author: comment.author?.login ?? "ghost",
        body: comment.body,
      })),
    };
  },
  branches: async (repo, prefix) => {
    const pages = await ghJson(z.array(z.array(Ref)), [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/git/matching-refs/heads/${prefix}`,
    ]);
    return pages.flat().map(({ ref }) => ref.replace(/^refs\/heads\//u, ""));
  },
  branchHead: async (repo, branch) => unless(NOT_FOUND, headOf(repo, branch)),
  createClaim: async (repo, { branch, base, message }) => {
    const head = await headOf(repo, base);
    const commit = await ghJson(
      Commit,
      ["api", "--method=POST", `repos/${repo}/git/commits`],
      { message, tree: head.tree.sha, parents: [head.sha] },
    );
    const created = await unless(
      /Reference already exists/iu,
      ghJson(Ref, ["api", "--method=POST", `repos/${repo}/git/refs`], {
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      }),
    );
    return created === undefined ? undefined : commit.sha;
  },
  deleteBranch: async (repo, branch) => {
    await gh([
      "api",
      "--method=DELETE",
      `repos/${repo}/git/refs/heads/${branch}`,
    ]);
  },
  addLabel: async (repo, issue, label) => {
    await ghJson(
      z.unknown(),
      ["api", "--method=POST", `repos/${repo}/issues/${issue}/labels`],
      { labels: [label] },
    );
  },
  removeLabel: async (repo, issue, label) => {
    const url = `repos/${repo}/issues/${issue}/labels/${encodeURIComponent(label)}`;
    await unless(NOT_FOUND, gh(["api", "--method=DELETE", url]));
  },
  createLabel: async (repo, label) => {
    await unless(
      /already exists/iu,
      gh(["label", "create", label, `--repo=${repo}`]),
    );
  },
  comment: async (repo, issue, body) => {
    await gh(
      ["issue", "comment", String(issue), `--repo=${repo}`, "--body-file=-"],
      body,
    );
  },
  openPr: async (repo, { branch, base, title, body }) => {
    const args = [
      "pr",
      "create",
      `--repo=${repo}`,
      `--head=${branch}`,
      `--base=${base}`,
      `--title=${title.slice(0, 256)}`,
      "--body-file=-",
    ];
    // Free plans have no draft PRs in private repos.
    const draft = await unless(
      /draft pull requests are not supported/iu,
      gh([...args, "--draft"], body),
    );
    return (draft ?? (await gh(args, body))).trim();
  },
};
