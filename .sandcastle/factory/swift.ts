import { mkdir, readdir, realpath, rm } from "node:fs/promises";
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

/**
 * Never rejects. Foundation makes a `TemporaryItems` dir that macOS lets a
 * terminal delete but not a launchd service, and that mustn't cost a job its
 * work. macOS clears old temp files itself.
 */
const removeAll = async (dirs: readonly string[]): Promise<void> => {
  await Promise.allSettled(
    dirs.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
};

/** What earlier tries at the job left in `parent`. */
const leftIn = async (parent: string, prefix: string): Promise<string[]> => {
  const names = await readdir(parent);
  return names
    .filter(
      (name) =>
        name.startsWith(prefix) && /^\d+$/u.test(name.slice(prefix.length)),
    )
    .map((name) => path.join(parent, name));
};

/**
 * Foundation and the Swift compiler ignore TMPDIR: they write to the user's
 * own temp and cache dirs, which the sandbox denies and other apps share.
 * This makes an empty dir in each for one try at a job, and points them there
 * with DIRHELPER_USER_DIR_SUFFIX, a macOS variable Apple doesn't document.
 */
export const swiftDirs = async (job: string): Promise<SwiftDirs> => {
  const prefix = `sandcastle-swift-${job}-`;
  // New for each try: the last one's may still be there.
  const suffix = `${prefix}${Date.now()}`;
  const parents = await Promise.all(
    ["DARWIN_USER_TEMP_DIR", "DARWIN_USER_CACHE_DIR"].map(async (name) => {
      const parent = await exec("/usr/bin/getconf", [name]);
      return realpath(parent.trim());
    }),
  );
  const left = await Promise.all(
    parents.map(async (parent) => leftIn(parent, prefix)),
  );
  await removeAll(left.flat());
  const dirs = parents.map((parent) => path.join(parent, suffix));
  await Promise.all(dirs.map(async (dir) => mkdir(dir, { mode: 0o700 })));
  return {
    options: {
      env: { DIRHELPER_USER_DIR_SUFFIX: suffix },
      mounts: dirs.map((dir) => ({ hostPath: dir, sandboxPath: dir })),
    },
    remove: async () => removeAll(dirs),
  };
};
