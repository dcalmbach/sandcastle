/**
 * A machine claims an issue by creating the issue's branch on GitHub. The
 * branch's first commit names the machine, so a claim that outlived a crash
 * can be told from another machine's, and from finished work.
 */
export const BRANCH_PREFIX = "agent/issue-";

export const branchFor = (issue: number): string => `${BRANCH_PREFIX}${issue}`;

export interface Claim {
  readonly issue: number;
  readonly machine: string;
  /** 1 for the first try; each restart after a crash adds one. */
  readonly attempt: number;
}

/** `[skip ci]`: the claim commit changes nothing, so CI need not run on it. */
export const claimMessage = ({ issue, machine, attempt }: Claim): string =>
  `factory: claim #${issue} for ${machine}, attempt ${attempt} [skip ci]`;

const CLAIM =
  /^factory: claim #(?<issue>\d+) for (?<machine>[\w.-]+), attempt (?<attempt>\d+) \[skip ci\]$/u;

/** The claim in a commit message, or undefined when it is any other commit. */
export const parseClaim = (message: string): Claim | undefined => {
  const groups = CLAIM.exec(message.trim())?.groups;
  return groups === undefined
    ? undefined
    : {
        issue: Number(groups["issue"]),
        machine: groups["machine"] ?? "",
        attempt: Number(groups["attempt"]),
      };
};
