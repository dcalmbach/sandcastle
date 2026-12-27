import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { claimMessage, parseClaim } from "./claim.ts";
import { parseConfig } from "./config.ts";
import { lockMachine } from "./lock.ts";
import { serviceFile } from "./service.ts";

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
    const lock = await lockMachine(home);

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
