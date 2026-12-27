import { BRANCH_PREFIX, branchFor, claimMessage, parseClaim } from "./claim.ts";
import type { RepoConfig } from "./config.ts";
import { inTurn } from "./inTurn.ts";
import { START_LABELS, startLabelsFor } from "./labels.ts";
import { messageOf, release, work } from "./work.ts";
import type { Factory } from "./work.ts";

export interface Dispatcher {
  /**
   * Works on the oldest issue waiting; false when there was none to take. The
   * first poll, and the one after an error, first take up the claims this
   * machine still holds: it runs one job at a time, so those are left over.
   */
  readonly pollOnce: () => Promise<boolean>;
}

/** The branch exists: another machine is on it, or it holds earlier work. */
const explainTaken = async (
  { github }: Factory,
  repo: string,
  number: number,
): Promise<void> => {
  const branch = branchFor(number);
  const head = await github.branchHead(repo, branch);
  if (head === undefined || parseClaim(head.message) !== undefined) {
    return;
  }
  await inTurn(START_LABELS, async (label) =>
    github.removeLabel(repo, number, label),
  );
  await github.comment(
    repo,
    number,
    `The software factory did not start: the branch \`${branch}\` already holds work on this issue. Merge it or delete it, then add the label again.`,
  );
};

/** Claims the issue and works on it; false when it is not ours to take. */
const take = async (
  factory: Factory,
  repo: RepoConfig,
  number: number,
): Promise<boolean> => {
  const { github, config, platform, log } = factory;
  const info = await github.repoInfo(repo.repo);
  if (!info.isPrivate && !repo.allowPublic) {
    log(`${repo.repo}: skipped, it is public and allowPublic is not set`);
    return false;
  }
  const baseBranch = repo.baseBranch ?? info.defaultBranch;
  const sha = await github.createClaim(repo.repo, {
    branch: branchFor(number),
    base: baseBranch,
    message: claimMessage({
      issue: number,
      machine: config.machine,
      attempt: 1,
    }),
  });
  if (sha === undefined) {
    await explainTaken(factory, repo.repo, number);
    return false;
  }
  const claim = { repo, number, sha, attempt: 1, baseBranch };
  // Another machine may have finished the issue since we listed it.
  const { open, labels } = await github.issueState(repo.repo, number);
  if (!open || !startLabelsFor(platform).some((l) => labels.includes(l))) {
    await release(factory, claim);
    return false;
  }
  await work(factory, claim);
  return true;
};

/** Starts the job over when `branch` is a claim this machine left behind. */
const recoverBranch = async (
  factory: Factory,
  repo: RepoConfig,
  branch: string,
): Promise<void> => {
  const { github, config } = factory;
  const { machine } = config;
  const head = await github.branchHead(repo.repo, branch);
  const old = parseClaim(head?.message ?? "");
  if (
    head === undefined ||
    old?.machine !== machine ||
    branch !== branchFor(old.issue)
  ) {
    return;
  }
  const number = old.issue;
  const { defaultBranch } = await github.repoInfo(repo.repo);
  const { open } = await github.issueState(repo.repo, number);
  await release(factory, { repo, number, sha: head.sha });
  if (!open) {
    return;
  }
  // A new claim, so that the count of attempts survives the next crash too.
  const attempt = old.attempt + 1;
  const baseBranch = repo.baseBranch ?? defaultBranch;
  const sha = await github.createClaim(repo.repo, {
    branch,
    base: baseBranch,
    message: claimMessage({ issue: number, machine, attempt }),
  });
  if (sha !== undefined) {
    await work(factory, { repo, number, sha, attempt, baseBranch });
  }
};

const waitingIn = async ({ github, platform }: Factory, repo: RepoConfig) => {
  const lists = await Promise.all(
    startLabelsFor(platform).map(async (label) =>
      github.openIssues(repo.repo, label),
    ),
  );
  const byNumber = new Map(lists.flat().map((i) => [i.number, i]));
  return [...byNumber.values()].map((issue) => ({ repo, issue }));
};

type Guarded = (name: string, action: () => Promise<void>) => Promise<void>;

/** The issues waiting in every repo, oldest first. */
const allWaiting = async (factory: Factory, guarded: Guarded) => {
  const waiting: Awaited<ReturnType<typeof waitingIn>> = [];
  await inTurn(factory.config.repos, async (repo) =>
    guarded(repo.repo, async () => {
      waiting.push(...(await waitingIn(factory, repo)));
    }),
  );
  waiting.sort((a, b) => a.issue.createdAt.localeCompare(b.issue.createdAt));
  return waiting;
};

const recoverAll = async (factory: Factory, guarded: Guarded) =>
  inTurn(factory.config.repos, async (repo) =>
    guarded(repo.repo, async () => {
      const branches = await factory.github.branches(repo.repo, BRANCH_PREFIX);
      await inTurn(branches, async (branch) =>
        recoverBranch(factory, repo, branch),
      );
    }),
  );

export const createDispatcher = (factory: Factory): Dispatcher => {
  let mayHoldClaims = true;

  /** One repo or issue that fails must not stop the others. */
  const guarded: Guarded = async (name, action) => {
    try {
      await action();
    } catch (error) {
      factory.log(`${name}: ${messageOf(error)}`);
      mayHoldClaims = true;
    }
  };

  const pollOnce = async (): Promise<boolean> => {
    if (mayHoldClaims) {
      mayHoldClaims = false;
      await recoverAll(factory, guarded);
    }
    let took = false;
    await inTurn(
      await allWaiting(factory, guarded),
      async ({ repo, issue }) => {
        if (!took) {
          await guarded(`${repo.repo}#${issue.number}`, async () => {
            took = await take(factory, repo, issue.number);
          });
        }
      },
    );
    return took;
  };

  return { pollOnce };
};
