import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

export class CommandError extends Error {
  override readonly name = "CommandError";
  readonly stderr: string;
  constructor(command: string, stderr: string) {
    super(`${command} failed: ${stderr.trim()}`);
    this.stderr = stderr;
  }
}

/** Runs a host command without a shell; rejects on a non-zero exit. */
export const exec = async (
  command: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly stdin?: string } = {},
): Promise<string> => {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => {
    // A command that exits without reading its stdin is not an error.
  });
  child.stdin.end(options.stdin ?? "");
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    // Rejects when the command can't be started.
    once(child, "close"),
  ]);
  if (child.exitCode !== 0) {
    throw new CommandError(`${command} ${args[0] ?? ""}`, stderr);
  }
  return stdout;
};
