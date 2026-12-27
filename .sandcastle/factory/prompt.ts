import type { IssueText } from "./github.ts";

const commentsOf = (issue: IssueText): string =>
  issue.comments.length === 0
    ? "(none)"
    : issue.comments
        .map((comment) => `${comment.author}:\n${comment.body}`)
        .join("\n\n---\n\n");

export const implementPrompt = (input: {
  readonly repo: string;
  readonly number: number;
  readonly issue: IssueText;
  readonly branch: string;
  readonly check: string | undefined;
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
${input.check === undefined ? "" : `- Before your last commit, run \`${input.check}\` and make it pass.\n`}- Commit all of your work on \`${input.branch}\`. What you don't commit is lost.
- Don't change anything under \`.github/\`: the whole branch would be thrown away.
- You have no GitHub login and no git remote. Don't push, open PRs or edit issues: that happens after you finish.
- If the issue can't be implemented as written, commit nothing and end by saying what is missing.

When you are done, output <promise>COMPLETE</promise>.
`;

export const fixPrompt = (input: {
  readonly check: string;
  readonly output: string;
  readonly branch: string;
}): string => `The check \`${input.check}\` fails on the branch \`${input.branch}\`, which holds the work on an issue. See \`git log\` for what was done.

Fix the cause, run the check again, and commit the fix. Don't weaken or delete tests to make it pass, and don't change anything under \`.github/\`.

The end of the check's output:

${input.output}

When you are done, output <promise>COMPLETE</promise>.
`;
