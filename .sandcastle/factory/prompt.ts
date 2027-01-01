import type { IssueText } from "./github.ts";
import { SWIFT_FLAGS } from "./swift.ts";

const commentsOf = (issue: IssueText): string =>
  issue.comments.length === 0
    ? "(none)"
    : issue.comments
        .map((comment) => `${comment.author}:\n${comment.body}`)
        .join("\n\n---\n\n");

/** Where the agent puts its report: all it says while it works is output too. */
const REPORT = /<pr_description>(?<text>[\s\S]*?)<\/pr_description>/gu;

/** `Fixes #12`, in the forms that make GitHub close an issue on merge. */
const CLOSES =
  /\b(?<verb>close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?<gap>:?\s+)(?=(?:[\w.-]+\/[\w.-]+)?#\d|https:\/\/github\.com\/)/giu;

/**
 * The agent's last report, or undefined when it wrote none. The factory
 * alone says which issue a PR closes, so the report can't close others.
 */
export const reportIn = (output: string): string | undefined => {
  const text = [...output.matchAll(REPORT)].at(-1)?.groups?.["text"]?.trim();
  return text === undefined || text === ""
    ? undefined
    : text.replaceAll(CLOSES, "$<verb>$<gap>issue ");
};

const reportRule = (what: string): string =>
  `When you are done, describe ${what} for the person who reviews the pull request, in the issue's language: what changed and why, what you tested, and anything you noticed but left alone. Use Markdown without a title, and put names that start with \`@\` in backticks. Write it between <pr_description> and </pr_description>, then output <promise>COMPLETE</promise>.`;

export const implementPrompt = (input: {
  readonly repo: string;
  readonly number: number;
  readonly issue: IssueText;
  readonly branch: string;
  readonly check: string | undefined;
  /** Whether the agent works on a Swift package in the Mac sandbox. */
  readonly swift: boolean;
}): string => `# Task

Implement issue #${input.number} of ${input.repo}: ${input.issue.title}

You are on the branch \`${input.branch}\`, in a fresh clone. Read the repo's own agent instructions (CLAUDE.md, AGENTS.md) and follow them. Explore the code and its tests before you edit.

# Issue

${input.issue.body}

## Comments

${commentsOf(input.issue)}

# Rules

- Work only on this issue.
- Add or update tests where the repo has them.
${input.check === undefined ? "" : `- Before your last commit, run \`${input.check}\` and make it pass.\n`}${input.swift ? `- Run \`swift build\` and \`swift test\` with \`${SWIFT_FLAGS}\`. They fail in this sandbox without it. \`xcodebuild\` doesn't work here.\n` : ""}- Commit all of your work on \`${input.branch}\`. What you don't commit is lost.
- Don't change anything under \`.github/\`: the whole branch would be thrown away.
- You have no GitHub login and no git remote. Don't push, open PRs or edit issues: that happens after you finish.
- If the issue can't be implemented as written, commit nothing and end by saying what is missing.

${reportRule("your work")}
`;

export const fixPrompt = (input: {
  readonly check: string;
  readonly output: string;
  readonly branch: string;
}): string => `The check \`${input.check}\` fails on the branch \`${input.branch}\`, which holds the work on an issue. See \`git log\` for what was done.

Fix the cause, run the check again, and commit the fix. Don't weaken or delete tests to make it pass, and don't change anything under \`.github/\`.

The end of the check's output:

${input.output}

${reportRule("this fix")}
`;
