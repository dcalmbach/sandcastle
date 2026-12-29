import { z } from "zod";
import { BRANCH_PREFIX, branchFor, parseClaim } from "./claim.ts";
import type { Claim } from "./claim.ts";
import { ghCli, ghJson } from "./github.ts";
import { BLOCKED, IN_PROGRESS, START_LABELS } from "./labels.ts";

const Item = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
});
const PullRequests = z.array(Item.extend({ headRefName: z.string() }));

export type Item = z.infer<typeof Item>;

/** What the factory, on any machine, has going on in one repo. */
export interface Activity {
  readonly repo: string;
  readonly working: readonly (Item & { readonly claim: Claim | undefined })[];
  readonly waiting: readonly Item[];
  readonly blocked: readonly Item[];
  readonly pullRequests: readonly Item[];
}

const issuesWith = async (repo: string, label: string): Promise<Item[]> =>
  ghJson(z.array(Item), [
    "issue",
    "list",
    `--repo=${repo}`,
    "--state=open",
    `--label=${label}`,
    "--limit=100",
    "--json=number,title,url",
  ]);

const waitingIn = async (repo: string): Promise<Item[]> => {
  const lists = await Promise.all(
    START_LABELS.map(async (label) => issuesWith(repo, label)),
  );
  return [...new Map(lists.flat().map((i) => [i.number, i])).values()];
};

const workingIn = async (repo: string): Promise<Activity["working"]> => {
  const issues = await issuesWith(repo, IN_PROGRESS);
  return Promise.all(
    issues.map(async ({ number, title, url }) => {
      const head = await ghCli.branchHead(repo, branchFor(number));
      return { number, title, url, claim: parseClaim(head?.message ?? "") };
    }),
  );
};

const pullRequestsIn = async (repo: string): Promise<Item[]> => {
  const all = await ghJson(PullRequests, [
    "pr",
    "list",
    `--repo=${repo}`,
    "--state=open",
    "--limit=100",
    "--json=number,title,url,headRefName",
  ]);
  return all.filter(({ headRefName }) => headRefName.startsWith(BRANCH_PREFIX));
};

export const activityIn = async (repo: string): Promise<Activity> => {
  const [working, waiting, blocked, pullRequests] = await Promise.all([
    workingIn(repo),
    waitingIn(repo),
    issuesWith(repo, BLOCKED),
    pullRequestsIn(repo),
  ]);
  return { repo, working, waiting, blocked, pullRequests };
};
