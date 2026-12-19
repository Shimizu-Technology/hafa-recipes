import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { confirmed, easUpdateArgs, envCheck, guardProblems, parseArgs, OPTIONAL_SERVER_KEYS, parseEnvList, profileForChannel, publishEnv, REQUIRED_SERVER_KEYS } from "../scripts/publish-update.mjs";

const main = "a".repeat(40);

describe("publish-update arguments", () => {
  it("maps each channel to the EAS environment of the same name", () => {
    for (const channel of ["development", "preview", "production"] as const) {
      expect(parseArgs(["--channel", channel])).toMatchObject({ channel, environment: channel, platform: "all", yes: false, allowOffMain: false, skipEnvCheck: false, dryRun: false });
    }
  });

  it("reads the message, platform and flags", () => {
    expect(parseArgs(["--channel", "preview", "--message", "Fix rest timer", "--platform", "ios", "--yes", "--allow-off-main", "--skip-env-check", "--dry-run"]))
      .toEqual({ channel: "preview", environment: "preview", message: "Fix rest timer", platform: "ios", yes: true, allowOffMain: true, skipEnvCheck: true, dryRun: true });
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
      .toEqual(["update", "--channel", "production", "--environment", "production", "--message=Fix; rm -rf $HOME", "--platform", "ios", "--non-interactive"]);
  });

  it("keeps a message that starts with a dash inside the --message argument", () => {
    const args = easUpdateArgs({ channel: "preview", environment: "preview", message: "--channel production", platform: "all" });
    expect(args).toContain("--message=--channel production");
    expect(args.filter(arg => arg === "--channel")).toHaveLength(1);
    expect(args[args.indexOf("--channel") + 1]).toBe("preview");
  });

  it("publishes only when the answer repeats the channel", () => {
    expect(confirmed("production", "production")).toBe(true);
    expect(confirmed(" preview\n", "preview")).toBe(true);
    for (const answer of ["", "y", "yes", "prod", "preview"]) expect(confirmed(answer, "production")).toBe(false);
  });
});

describe("publish-update environment", () => {
  const easJson = JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8"));

  it("drops every inherited EXPO_PUBLIC_* key and keeps the rest of the shell", () => {
    const env = publishEnv({ PATH: "/bin", HOME: "/h", EXPO_PUBLIC_API_BASE_URL: "http://localhost:8000", EXPO_PUBLIC_APP_ENV: "development", EXPO_TOKEN: "t" }, {});
    expect(env).toEqual({ PATH: "/bin", HOME: "/h", EXPO_TOKEN: "t" });
  });

  it("sets EXPO_PUBLIC_APP_ENV from the eas.json profile that owns the channel", () => {
    for (const channel of ["development", "preview", "production"]) {
      const profile = profileForChannel(easJson, channel);
      expect(profile.name).toBe(channel);
      const env = publishEnv({ PATH: "/bin", EXPO_PUBLIC_APP_ENV: "development", EXPO_PUBLIC_CLERK_ENVIRONMENT: "development" }, profile.env);
      expect(env).toEqual({ PATH: "/bin", EXPO_PUBLIC_APP_ENV: channel });
    }
  });

  it("refuses a channel that no profile or several profiles use", () => {
    expect(() => profileForChannel({ build: { preview: { channel: "preview", environment: "preview" } } }, "production")).toThrow(/no build profile .* use channel "production"/);
    expect(() => profileForChannel({}, "production")).toThrow(/no build profile/);
    const twice = { build: { production: { channel: "production", environment: "production" }, store: { channel: "production", environment: "production" } } };
    expect(() => profileForChannel(twice, "production")).toThrow(/2 build profiles \(production, store\)/);
  });

  it("refuses a profile that extends another or uses a different EAS environment", () => {
    expect(() => profileForChannel({ build: { production: { channel: "production", environment: "production", extends: "base" } } }, "production")).toThrow(/extends/);
    expect(() => profileForChannel({ build: { production: { channel: "production", environment: "preview" } } }, "production")).toThrow(/uses EAS environment "preview"/);
  });
});

describe("publish-update env preflight", () => {
  const listing = [
    "\u001b[1mEnvironment: production\u001b[22m",
    "\u001b[1mEXPO_PUBLIC_API_BASE_URL\u001b[22m=https://api.example.test",
    "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=***** (This is a sensitive env variable. To access it, run command with --include-sensitive flag. Learn more.)",
    "EXPO_PUBLIC_CLERK_ENVIRONMENT=***** (This is a secret env variable that can only be accessed on EAS builder and can't be read in any UI. Learn more.)",
    "SENTRY_AUTH_TOKEN=*****",
    "",
  ].join("\n");

  it("lists names only, keeping Secret variables apart because eas update can't read them", () => {
    const listed = parseEnvList(listing, "production");
    expect(listed).toEqual({ available: ["EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "SENTRY_AUTH_TOKEN"], secret: ["EXPO_PUBLIC_CLERK_ENVIRONMENT"] });
    expect(JSON.stringify(listed)).not.toContain("api.example.test");
  });

  it("reports present, missing and absent optional keys by name", () => {
    expect(envCheck(parseEnvList(listing, "production")!)).toEqual({
      present: ["EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY"],
      missing: ["EXPO_PUBLIC_CLERK_ENVIRONMENT"],
      absent: [...OPTIONAL_SERVER_KEYS],
      secret: ["EXPO_PUBLIC_CLERK_ENVIRONMENT"],
    });
    const all = parseEnvList(["Environment: preview", ...REQUIRED_SERVER_KEYS.map(key => `${key}=*****`)].join("\n"), "preview")!;
    expect(envCheck(all)).toEqual({ present: [...REQUIRED_SERVER_KEYS], missing: [], absent: [...OPTIONAL_SERVER_KEYS], secret: [] });
  });

  it("treats an empty environment as every key missing", () => {
    const listed = parseEnvList("\nEnvironment: preview\nNo variables found for this environment.\n", "preview")!;
    expect(envCheck(listed).missing).toEqual([...REQUIRED_SERVER_KEYS]);
  });

  it("never blocks on an optional key", () => {
    const listed = parseEnvList(["Environment: production", ...REQUIRED_SERVER_KEYS.map(key => `${key}=*****`), "EXPO_PUBLIC_WORKOUTS_WEBSITE_URL=*****"].join("\n"), "production")!;
    expect(envCheck(listed)).toMatchObject({ missing: [], absent: ["EXPO_PUBLIC_SOURCE_PLAYBACK_MODE"] });
    expect(envCheck(listed).present).toContain("EXPO_PUBLIC_WORKOUTS_WEBSITE_URL");
  });

  it("returns null for output from another environment or an unrecognized format", () => {
    expect(parseEnvList(listing, "preview")).toBeNull();
    expect(parseEnvList("Error: You are not logged in.", "production")).toBeNull();
    expect(parseEnvList("", "production")).toBeNull();
  });

  it("requires every EXPO_PUBLIC_* key lib/config.ts reads except APP_ENV, which eas.json sets", () => {
    const config = readFileSync(new URL("./config.ts", import.meta.url), "utf8");
    const read = [...new Set([...config.matchAll(/process\.env\.(EXPO_PUBLIC_[A-Z0-9_]+)/g)].map(match => match[1]))];
    expect([...REQUIRED_SERVER_KEYS].sort()).toEqual(read.filter(key => key !== "EXPO_PUBLIC_APP_ENV").sort());
    expect(read).toContain("EXPO_PUBLIC_APP_ENV");
  });
});
