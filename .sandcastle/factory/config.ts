import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

/**
 * Where a machine keeps its config, token, job checkouts and logs. Outside
 * this repo, which is public: nothing about the watched repos lands in it.
 */
export const factoryHome = (): string =>
  process.env["FACTORY_HOME"] ?? path.join(homedir(), ".sandcastle-factory");

const RepoConfig = z.strictObject({
  /** `owner/name` on GitHub. */
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/u, "must be owner/name"),
  /** Runs in the sandbox before the agent starts, such as `npm ci`. */
  setup: z.string().min(1).optional(),
  /** Runs in the sandbox after the agent, such as `npm test`. */
  check: z.string().min(1).optional(),
  /** Lets `swift build` and `swift test` work in the Mac sandbox. */
  swift: z.boolean().optional(),
  /** The branch PRs go to; the repo's default branch when left out. */
  baseBranch: z.string().min(1).optional(),
  /** Strangers can write issues on a public repo, so it must opt in. */
  allowPublic: z.boolean().default(false),
});

const FactoryConfig = z.strictObject({
  /** This machine's name in claims. Every machine needs its own, for good. */
  machine: z
    .string()
    .regex(/^[\w.-]+$/u, "may hold only letters, digits, `.`, `_` and `-`"),
  model: z.string().min(1).default("claude-opus-5-6"),
  pollSeconds: z.number().int().min(10).default(60),
  jobTimeoutMinutes: z.number().int().min(1).default(60),
  repos: z.array(RepoConfig).min(1),
});

export type RepoConfig = z.infer<typeof RepoConfig>;
export type FactoryConfig = z.infer<typeof FactoryConfig>;

export const parseConfig = (text: string): FactoryConfig => {
  const result = FactoryConfig.safeParse(JSON.parse(text));
  if (!result.success) {
    throw new Error(`Invalid config:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
};

export const loadConfig = async (home: string): Promise<FactoryConfig> => {
  const file = path.join(home, "config.json");
  const text = await readFile(file, "utf8").catch(() => {
    throw new Error(
      `No config at ${file}. See .sandcastle/factory/README.md for an example.`,
    );
  });
  return parseConfig(text);
};
