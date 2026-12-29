import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { claimMessage, parseClaim } from "./claim.ts";
import { parseConfig } from "./config.ts";
import { isRunning, lockMachine } from "./lock.ts";
import { reportIn } from "./prompt.ts";
import { serviceFile } from "./service.ts";
import { formatStatus } from "./status.ts";

describe("claims", () => {
  it("reads back what it writes, and nothing else", () => {
    const claim = { issue: 42, machine: "mac.local", attempt: 2 };

    expect(parseClaim(claimMessage(claim))).toStrictEqual(claim);
    expect(parseClaim(`${claimMessage(claim)}\n`)).toStrictEqual(claim);
    expect(parseClaim("feat: claim #42 for mac")).toBeUndefined();
  });
});

describe("config", () => {
  it("fills in the defaults", () => {
    expect(
      parseConfig('{"machine":"mac","repos":[{"repo":"o/shop"}]}'),
    ).toMatchObject({ pollSeconds: 60, repos: [{ allowPublic: false }] });
  });

  it("names a misspelled key", () => {
    expect(() =>
      parseConfig('{"machine":"mac","repos":[{"repo":"o/shop","chek":"x"}]}'),
    ).toThrow(/chek/u);
  });
});

describe.skipIf(process.platform === "win32")("lock", () => {
  it("lets one factory run, and survives a stale socket", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "fl-"));
    writeFileSync(path.join(home, "factory.sock"), "");
    await expect(isRunning(home)).resolves.toBe(false);

    const lock = await lockMachine(home);

    await expect(isRunning(home)).resolves.toBe(true);

    await expect(lockMachine(home)).rejects.toThrow(/already running/u);

    lock.close();
  });
});

describe("service file", () => {
  it("keeps the shell's PATH, without npm's additions", () => {
    const file = serviceFile({
      platform: "linux",
      repoDir: "/src/sandcastle",
      home: "/home/me/.sandcastle-factory",
      path: ["/src/node_modules/.bin", "/opt/node/bin", "/usr/bin"].join(
        path.delimiter,
      ),
    });

    expect(file).toContain(
      `PATH=${["/opt/node/bin", "/usr/bin"].join(path.delimiter)}"`,
    );
  });
});

describe("status", () => {
  const item = (number: number) => ({
    number,
    title: `Issue ${number}`,
    url: `https://github.com/o/shop/issues/${number}`,
  });

  it("names the machine at work, and keeps going past an unreadable repo", () => {
    const text = formatStatus({
      machine: "mac",
      running: false,
      agentLog: { file: "/logs/o-shop-1.log", ageSeconds: 600 },
      repos: [
        {
          repo: "o/shop",
          working: [
            { ...item(1), claim: { issue: 1, machine: "linux", attempt: 2 } },
          ],
          waiting: [],
          blocked: [item(3)],
          pullRequests: [],
        },
        { repo: "o/gone", error: "HTTP 404" },
      ],
    });

    expect(text).toContain("Factory on mac: NOT RUNNING");
    expect(text).toContain("(last written 10 min ago)");
    expect(text).toContain("#1 Issue 1 (on linux, attempt 2)");
    expect(text).toContain("#3 Issue 3");
    expect(text).not.toContain("Waiting");
    expect(text).toContain("o/gone\n  can't be read: HTTP 404");
  });
});

describe("report", () => {
  const wrap = (text: string) => `<pr_description>${text}</pr_description>`;

  it("takes the last report, without what the agent said around it", () => {
    expect(reportIn(`Looking.${wrap("old")}\n${wrap("\nnew\n")}\ndone`)).toBe(
      "new",
    );
    expect(reportIn("I am done.")).toBeUndefined();
  });

  it("can't close another issue", () => {
    expect(reportIn(wrap("Fixes #7, closes: o/shop#8. Fixed 9 tests."))).toBe(
      "Fixes issue #7, closes: issue o/shop#8. Fixed 9 tests.",
    );
  });
});
