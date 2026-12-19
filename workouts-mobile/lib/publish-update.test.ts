import { describe, expect, it } from "vitest";
import { confirmed, easUpdateArgs, guardProblems, parseArgs } from "../scripts/publish-update.mjs";

const main = "a".repeat(40);

describe("publish-update arguments", () => {
  it("maps each channel to the EAS environment of the same name", () => {
    for (const channel of ["development", "preview", "production"] as const) {
      expect(parseArgs(["--channel", channel])).toMatchObject({ channel, environment: channel, platform: "all", yes: false, allowOffMain: false, dryRun: false });
    }
  });

  it("reads the message, platform and flags", () => {
    expect(parseArgs(["--channel", "preview", "--message", "Fix rest timer", "--platform", "ios", "--yes", "--allow-off-main", "--dry-run"]))
      .toEqual({ channel: "preview", environment: "preview", message: "Fix rest timer", platform: "ios", yes: true, allowOffMain: true, dryRun: true });
  });

  it("refuses a missing, unknown or misspelled channel", () => {
    expect(() => parseArgs([])).toThrow(/--channel must be one of/);
    expect(() => parseArgs(["--channel", "staging"])).toThrow(/--channel must be one of/);
    expect(() => parseArgs(["--channel", "Production"])).toThrow(/--channel must be one of/);
  });

  it("refuses unknown arguments, missing values and an empty message", () => {
    expect(() => parseArgs(["--channel", "preview", "--force"])).toThrow(/Unknown argument "--force"/);
    expect(() => parseArgs(["--channel", "preview", "production"])).toThrow(/Unknown argument "production"/);
    expect(() => parseArgs(["--channel", "--yes"])).toThrow(/--channel needs a value/);
    expect(() => parseArgs(["--channel", "preview", "--message"])).toThrow(/--message needs a value/);
    expect(() => parseArgs(["--channel", "preview", "--message", "  "])).toThrow(/--message cannot be empty/);
    expect(() => parseArgs(["--channel", "preview", "--platform", "web"])).toThrow(/--platform must be one of/);
  });
});

describe("publish-update guards", () => {
  it("allows a clean tree at origin/main", () => {
    expect(guardProblems({ porcelain: "", head: main, originMain: main, allowOffMain: false })).toEqual([]);
  });

  it("refuses uncommitted or untracked changes, even with --allow-off-main", () => {
    for (const porcelain of [" M app.config.ts\n", "?? scratch.txt\n"]) {
      expect(guardProblems({ porcelain, head: main, originMain: main, allowOffMain: true })).toEqual([expect.stringMatching(/uncommitted or untracked/)]);
    }
  });

  it("refuses a HEAD that is not origin/main unless --allow-off-main is given", () => {
    const head = "b".repeat(40);
    expect(guardProblems({ porcelain: "", head, originMain: main, allowOffMain: false })).toEqual([expect.stringMatching(/is not origin\/main/)]);
    expect(guardProblems({ porcelain: "", head, originMain: main, allowOffMain: true })).toEqual([]);
  });

  it("reports every problem at once", () => {
    expect(guardProblems({ porcelain: " M x\n", head: "b".repeat(40), originMain: main, allowOffMain: false })).toHaveLength(2);
  });
});

describe("publish-update command", () => {
  it("passes channel, environment and message as separate arguments", () => {
    expect(easUpdateArgs({ channel: "production", environment: "production", message: "Fix; rm -rf $HOME", platform: "ios" }))
      .toEqual(["update", "--channel", "production", "--environment", "production", "--message", "Fix; rm -rf $HOME", "--platform", "ios", "--non-interactive"]);
  });

  it("publishes only when the answer repeats the channel", () => {
    expect(confirmed("production", "production")).toBe(true);
    expect(confirmed(" preview\n", "preview")).toBe(true);
    for (const answer of ["", "y", "yes", "prod", "preview"]) expect(confirmed(answer, "production")).toBe(false);
  });
});
