// The software factory: watches other repos' issues for a label and has an
// agent implement them, in this machine's native sandbox. See README.md.
//
//   npm run factory             watch until stopped
//   npm run factory -- check    check this machine's setup, change nothing
//   npm run factory -- labels   create the labels in every configured repo
//   npm run factory -- service  print the launchd or systemd service file

import { existsSync } from "node:fs";
import path from "node:path";
import { factoryHome, loadConfig } from "./config.ts";
import type { FactoryConfig } from "./config.ts";
import { ghCli } from "./github.ts";
import { inTurn } from "./inTurn.ts";
import { BLOCKED, IN_PROGRESS, START_LABELS } from "./labels.ts";
import type { Platform } from "./labels.ts";
import { serviceFile } from "./service.ts";
import { problems } from "./setup.ts";
import { watch } from "./watch.ts";

const log = (message: string): void => {
  console.log(`${new Date().toISOString()} ${message}`);
};

const currentPlatform = (): Platform => {
  if (process.platform === "darwin") {
    return "mac";
  }
  if (process.platform === "linux") {
    return "linux";
  }
  throw new Error("The factory runs on macOS and Linux only.");
};

const loadHome = async (): Promise<FactoryConfig> => {
  const envFile = path.join(factoryHome(), ".env");
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  return loadConfig(factoryHome());
};

const readyConfig = async (): Promise<FactoryConfig> => {
  const config = await loadHome();
  const found = await problems(config);
  if (found.length > 0) {
    throw new Error(`Not ready:\n- ${found.join("\n- ")}`);
  }
  return config;
};

const commands: Record<string, () => Promise<void>> = {
  watch: async () =>
    watch({
      home: factoryHome(),
      platform: currentPlatform(),
      config: await readyConfig(),
      log,
    }),
  check: async () => {
    await readyConfig();
    log("Ready.");
  },
  labels: async () => {
    const { repos } = await loadHome();
    await inTurn(repos, async ({ repo }) => {
      await inTurn([...START_LABELS, IN_PROGRESS, BLOCKED], async (label) =>
        ghCli.createLabel(repo, label),
      );
      log(`${repo}: labels are in place`);
    });
  },
  service: async () => {
    console.log(
      serviceFile({
        platform: currentPlatform(),
        repoDir: path.resolve(import.meta.dirname, "..", ".."),
        home: factoryHome(),
        path: process.env["PATH"] ?? "",
      }),
    );
  },
};

try {
  const name = process.argv[2] ?? "watch";
  const command = commands[name];
  if (command === undefined) {
    throw new Error(
      `Unknown command "${name}": use check, labels, service, or none.`,
    );
  }
  await command();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
