import { mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import type { SeatbeltOptions } from "@ai-hero/sandcastle/sandboxes/seatbelt";
import { exec } from "./exec.ts";

/**
 * What `swift build` and `swift test` need in the Mac sandbox. SwiftPM's own
 * sandbox can't start inside another, and its default build system drops the
 * env of `swiftDirs` when it links.
 */
export const SWIFT_FLAGS = "--disable-sandbox --build-system native";

export interface SwiftDirs {
  readonly options: Pick<SeatbeltOptions, "env" | "mounts">;
  readonly remove: () => Promise<void>;
}

const removeAll = async (dirs: readonly string[]): Promise<void> => {
  await Promise.all(
    dirs.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
};

/**
 * Foundation and the Swift compiler ignore TMPDIR: they write to the user's
 * own temp and cache dirs, which the sandbox denies and other apps share.
 * This makes an empty dir in each for one job, and points them there with
 * DIRHELPER_USER_DIR_SUFFIX, a macOS variable Apple doesn't document.
 */
export const swiftDirs = async (job: string): Promise<SwiftDirs> => {
  const suffix = `sandcastle-swift-${job}`;
  const dirs = await Promise.all(
    ["DARWIN_USER_TEMP_DIR", "DARWIN_USER_CACHE_DIR"].map(async (name) => {
      const parent = await exec("/usr/bin/getconf", [name]);
      return path.join(await realpath(parent.trim()), suffix);
    }),
  );
  // What a factory that died in this job left behind.
  await removeAll(dirs);
  await Promise.all(dirs.map(async (dir) => mkdir(dir, { mode: 0o700 })));
  return {
    options: {
      env: { DIRHELPER_USER_DIR_SUFFIX: suffix },
      mounts: dirs.map((dir) => ({ hostPath: dir, sandboxPath: dir })),
    },
    remove: async () => removeAll(dirs),
  };
};
