import { claudeCode } from "@ai-hero/sandcastle";
import { awake } from "./awake.ts";
import type { FactoryConfig } from "./config.ts";
import { createDispatcher } from "./dispatcher.ts";
import { ghCli, noreplyAuthor } from "./github.ts";
import { createJobRunner } from "./job.ts";
import type { Platform } from "./labels.ts";
import { lockMachine } from "./lock.ts";
import { agentEnv, nativeSandbox } from "./setup.ts";
import { githubUrl } from "./workspace.ts";

/** Polls until the process is stopped. */
export const watch = async (options: {
  readonly home: string;
  readonly config: FactoryConfig;
  readonly platform: Platform;
  readonly log: (message: string) => void;
}): Promise<void> => {
  const { home, config, platform, log } = options;
  await lockMachine(home);
  const runJob = createJobRunner({
    home,
    cloneUrl: githubUrl,
    sandbox: nativeSandbox,
    author: await noreplyAuthor(),
    timeoutMinutes: config.jobTimeoutMinutes,
    agent: claudeCode(config.model, {
      env: agentEnv(),
      captureSessions: false,
    }),
  });
  const dispatcher = createDispatcher({
    github: ghCli,
    config,
    platform,
    log,
    runJob: platform === "mac" ? awake(runJob) : runJob,
  });
  const repos = config.repos.map(({ repo }) => repo).join(", ");
  log(`${config.machine} watches ${repos}`);

  const poll = async (): Promise<void> => {
    const took = await dispatcher.pollOnce();
    // Right after a job, look again at once: more may be waiting.
    setTimeout(
      () => {
        void poll();
      },
      took ? 0 : config.pollSeconds * 1000,
    );
  };
  await poll();
};
