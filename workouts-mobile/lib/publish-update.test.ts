import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { confirmed, easUpdateArgs, guardProblems, isPublicHttpsUrl, parseArgs, OPTIONAL_SERVER_KEYS, parseEnvList, preflightEnv, profileForChannel, publishEnv, REQUIRED_SERVER_KEYS, VALUE_CHECKS } from "../scripts/publish-update.mjs";

const main = "a".repeat(40);

describe("publish-update arguments", () => {
  it("maps each channel to the EAS environment of the same name", () => {
    for (const channel of ["development", "preview", "production"] as const) {
      expect(parseArgs(["--channel", channel])).toMatchObject({ channel, environment: channel, platform: "all", yes: false, allowOffMain: false, skipEnvCheck: false, dryRun: false });
    }
  });

  it("reads the message, platform and flags", () => {
    expect(parseArgs(["--channel", "preview", "--message", "Fix rest timer", "--platform", "ios", "--yes", "--allow-off-main", "--dry-run"]))
      .toEqual({ channel: "preview", environment: "preview", message: "Fix rest timer", platform: "ios", yes: true, allowOffMain: true, skipEnvCheck: false, dryRun: true });
    expect(parseArgs(["--channel", "preview", "--skip-env-check"])).toMatchObject({ skipEnvCheck: true, yes: false });
  });

  it("refuses --skip-env-check with --yes, so a skipped check always needs the typed confirmation", () => {
    expect(() => parseArgs(["--channel", "production", "--skip-env-check", "--yes"])).toThrow(/--skip-env-check can't be combined with --yes/);
    expect(() => parseArgs(["--yes", "--channel", "preview", "--dry-run", "--skip-env-check"])).toThrow(/--skip-env-check can't be combined with --yes/);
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

// Mirrors eas-cli 28.5 `env:list --format long`: chalk-dim labels padded to the longest
// label ("Environments"), two spaces, then the value; blocks split by a dim "———" line.
type Variable = { name: string; value: string; visibility?: string; type?: string; environments?: string };
const LABEL_WIDTH = "Environments".length;
const field = (label: string, value: string) => `\u001b[2m${label.padEnd(LABEL_WIDTH)}\u001b[22m  ${value}`;
const MASK = {
  SENSITIVE: "***** (This is a sensitive env variable. To access it, run command with --include-sensitive flag. Learn more.)",
  SECRET: "***** (This is a secret env variable that can only be accessed on EAS builder and can't be read in any UI. Learn more.)",
  FILE: "***** (This is a file env variable. To access it, run command with --include-file-content flag. Learn more.)",
};
function block({ name, value, visibility = "PUBLIC", type = "string", environments }: Variable, environment: string) {
  return [
    field("ID", "0f3c2a1e-0000-4000-8000-000000000000"),
    field("Name", name),
    field("Value", value),
    field("Scope", "PROJECT"),
    field("Visibility", visibility),
    field("Environments", environments ?? environment),
    field("type", type),
    field("Created at", "Dec 20 09:00:00"),
    field("Updated at", "Dec 20 09:00:00"),
  ].join("\n");
}
function listing(environment: string, variables: Variable[]) {
  const head = `\n\u001b[1mEnvironment: ${environment}\u001b[22m`;
  if (!variables.length) return `${head}\nNo variables found for this environment.\n`;
  return `${head}\n\u001b[1mVariables for this project:\u001b[22m\n${variables.map(v => block(v, environment)).join("\n\n\u001b[2m———\u001b[22m\n\n")}\n`;
}

// A value that must never reach a log line or an error message.
const SENTINEL = "SENTINEL-c0ffee";
const goodProduction: Variable[] = [
  { name: "EXPO_PUBLIC_API_BASE_URL", value: `https://api.${SENTINEL}.example.com` },
  { name: "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", value: `pk_live_${SENTINEL}` },
  { name: "EXPO_PUBLIC_CLERK_ENVIRONMENT", value: "production" },
];
const replace = (variables: Variable[], name: string, change: Partial<Variable> | null) =>
  variables.flatMap(v => (v.name !== name ? [v] : change ? [{ ...v, ...change }] : []));

function run(stdoutOrError: { stdout: string } | { error: string }, overrides: Partial<Parameters<typeof preflightEnv>[0]> = {}) {
  const logs: string[] = [];
  const options = {
    environment: "production",
    profileName: "production",
    profileEnv: { EXPO_PUBLIC_APP_ENV: "production" },
    skipEnvCheck: false,
    required: REQUIRED_SERVER_KEYS,
    optional: OPTIONAL_SERVER_KEYS,
    valueChecks: VALUE_CHECKS,
    ...overrides,
  };
  let error: Error | undefined;
  let result;
  try {
    result = preflightEnv(options, () => stdoutOrError, (line: string) => logs.push(line));
  } catch (caught) {
    error = caught as Error;
  }
  const output = [...logs, error?.message ?? ""].join("\n");
  expect(output).not.toContain(SENTINEL);
  return { logs, error, result, output };
}

describe("publish-update env list parsing", () => {
  it("reads visibility and type from the long format, keeping only usable Plain text values", () => {
    const variables = parseEnvList(listing("production", [
      ...goodProduction,
      { name: "SENSITIVE_ONE", value: MASK.SENSITIVE, visibility: "SENSITIVE" },
      { name: "SECRET_ONE", value: MASK.SECRET, visibility: "SECRET" },
      { name: "FILE_ONE", value: MASK.FILE, type: "file" },
      { name: "EMPTY_ONE", value: "*****" },
      { name: "BARE_MASK", value: "*****", visibility: "PUBLIC" },
      { name: "NEW_VISIBILITY", value: "x", visibility: "INTERNAL" },
      { name: "NEW_TYPE", value: "x", type: "json" },
    ]), "production")!;
    expect(variables.EXPO_PUBLIC_CLERK_ENVIRONMENT).toEqual({ usable: true, visibility: "PUBLIC", type: "string", value: "production" });
    expect(variables.SENSITIVE_ONE).toEqual({ usable: true, visibility: "SENSITIVE", type: "string" });
    for (const name of ["SECRET_ONE", "FILE_ONE", "EMPTY_ONE", "BARE_MASK", "NEW_VISIBILITY", "NEW_TYPE"]) {
      expect(variables[name]).toMatchObject({ usable: false });
      expect(variables[name]).not.toHaveProperty("value");
    }
    expect(variables.FILE_ONE.reason).toMatch(/file variable/);
    expect(variables.EMPTY_ONE.reason).toMatch(/empty/);
  });

  it("treats a name listed twice as unusable", () => {
    const variables = parseEnvList(listing("production", [...goodProduction, { name: "EXPO_PUBLIC_CLERK_ENVIRONMENT", value: "production" }]), "production")!;
    expect(variables.EXPO_PUBLIC_CLERK_ENVIRONMENT).toMatchObject({ usable: false, reason: expect.stringMatching(/more than once/) });
  });

  it("reads only the target environment's section", () => {
    const both = listing("preview", [{ name: "EXPO_PUBLIC_API_BASE_URL", value: "https://preview.example.com" }]) + listing("production", []);
    expect(parseEnvList(both, "production")).toEqual({});
    expect(Object.keys(parseEnvList(both, "preview")!)).toEqual(["EXPO_PUBLIC_API_BASE_URL"]);
  });

  it("returns null when the output can't be parsed confidently", () => {
    const good = listing("production", goodProduction);
    const shortFormat = "\nEnvironment: production\nEXPO_PUBLIC_API_BASE_URL=*****\n";
    for (const output of [
      "",
      "Error: You are not logged in.",
      shortFormat,
      good.replace("Environment: production", "Environment: preview"),
      good + listing("production", []),
      good.replace(field("Scope", "PROJECT"), "Scope:PROJECT"),
      good.replace(field("Scope", "PROJECT"), field("Owner", "someone")),
      good.replace(field("Visibility", "PUBLIC"), ""),
      good.replace(field("Environments", "production"), field("Environments", "preview")),
      good.replace(field("Value", "production"), field("Value", "line one\nline two")),
      listing("production", []).replace("No variables found", "Nothing found"),
    ]) expect(parseEnvList(output, "production")).toBeNull();
  });
});

describe("publish-update env preflight", () => {
  it("passes the real production shape and prints names only", () => {
    const { error, result, logs } = run({ stdout: listing("production", goodProduction) });
    expect(error).toBeUndefined();
    expect(result).toEqual({ ran: true });
    expect(logs.join("\n")).toMatch(/ok +EXPO_PUBLIC_API_BASE_URL \(Plain text: value passes production checks\)/);
    expect(logs.join("\n")).toMatch(/absent +EXPO_PUBLIC_WORKOUTS_WEBSITE_URL/);
  });

  it("accepts a Sensitive required key without checking its value", () => {
    const variables = replace(goodProduction, "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", { value: MASK.SENSITIVE, visibility: "SENSITIVE" });
    const { error, logs } = run({ stdout: listing("production", variables) });
    expect(error).toBeUndefined();
    expect(logs.join("\n")).toMatch(/EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY \(Sensitive: value not checked\)/);
  });

  const unusable: [string, Variable[], RegExp][] = [
    ["missing", replace(goodProduction, "EXPO_PUBLIC_CLERK_ENVIRONMENT", null), /EXPO_PUBLIC_CLERK_ENVIRONMENT is missing/],
    ["Secret", replace(goodProduction, "EXPO_PUBLIC_CLERK_ENVIRONMENT", { value: MASK.SECRET, visibility: "SECRET" }), /EXPO_PUBLIC_CLERK_ENVIRONMENT is Secret/],
    ["file", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { value: MASK.FILE, type: "file" }), /EXPO_PUBLIC_API_BASE_URL is a file variable/],
    ["empty", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { value: "*****" }), /EXPO_PUBLIC_API_BASE_URL is empty/],
    ["unknown visibility", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { visibility: "INTERNAL" }), /unknown visibility/],
    ["development Clerk", replace(goodProduction, "EXPO_PUBLIC_CLERK_ENVIRONMENT", { value: `development-${SENTINEL}` }), /EXPO_PUBLIC_CLERK_ENVIRONMENT has a value that fails the production checks/],
    ["test publishable key", replace(goodProduction, "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", { value: `pk_test_${SENTINEL}` }), /EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY has a value that fails/],
    ["http API", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { value: `http://api.${SENTINEL}.example.com` }), /EXPO_PUBLIC_API_BASE_URL has a value that fails/],
    ["localhost API", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { value: `https://localhost:8000/${SENTINEL}` }), /EXPO_PUBLIC_API_BASE_URL has a value that fails/],
    ["space-padded API", replace(goodProduction, "EXPO_PUBLIC_API_BASE_URL", { value: ` https://api.${SENTINEL}.example.com` }), /EXPO_PUBLIC_API_BASE_URL has a value that fails/],
    ["bare pk_live_ key", replace(goodProduction, "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", { value: "pk_live_" }), /EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY has a value that fails/],
    ["space-padded live key", replace(goodProduction, "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", { value: `pk_live_${SENTINEL} ` }), /EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY has a value that fails/],
  ];
  for (const [label, variables, message] of unusable) {
    it(`refuses a ${label} required key, even with skipEnvCheck`, () => {
      for (const skipEnvCheck of [false, true]) {
        const { error } = run({ stdout: listing("production", variables) }, { skipEnvCheck });
        expect(error?.message).toMatch(/Refusing to publish/);
        expect(error?.message).toMatch(message);
      }
    });
  }

  it("refuses a failed or unparseable list without --skip-env-check, and continues only with it", () => {
    for (const listed of [{ error: "eas env:list exited with status 1" }, { stdout: `Error: ${SENTINEL}` }, { stdout: "\nEnvironment: production\nEXPO_PUBLIC_API_BASE_URL=*****\n" }]) {
      expect(run(listed).error?.message).toMatch(/environment check could not run/);
      const skipped = run(listed, { skipEnvCheck: true });
      expect(skipped.error).toBeUndefined();
      expect(skipped.result).toEqual({ ran: false });
      expect(skipped.logs.join("\n")).toMatch(/NOT RUN .*--skip-env-check/);
    }
  });

  it("refuses when a list call throws, without echoing what it threw", () => {
    const logs: string[] = [];
    expect(() => preflightEnv({ environment: "production", profileName: "production", profileEnv: {}, skipEnvCheck: false, required: REQUIRED_SERVER_KEYS }, () => {
      throw new Error(SENTINEL);
    }, (line: string) => logs.push(line))).toThrow(/^(?!.*SENTINEL)[\s\S]*could not run/);
  });

  it("refuses when an eas.json profile key is also on EAS and can't be confirmed equal", () => {
    for (const extra of [
      { name: "EXPO_PUBLIC_APP_ENV", value: `development-${SENTINEL}` },
      { name: "EXPO_PUBLIC_APP_ENV", value: MASK.SENSITIVE, visibility: "SENSITIVE" },
      { name: "EXPO_PUBLIC_APP_ENV", value: MASK.SECRET, visibility: "SECRET" },
      { name: "EXPO_PUBLIC_APP_ENV", value: "production ", visibility: "PUBLIC" },
    ]) {
      for (const skipEnvCheck of [false, true]) {
        const { error } = run({ stdout: listing("production", [...goodProduction, extra]) }, { skipEnvCheck });
        expect(error?.message).toMatch(/EXPO_PUBLIC_APP_ENV is also set on EAS "production" and would override eas.json "production"/);
      }
    }
    const same = run({ stdout: listing("production", [...goodProduction, { name: "EXPO_PUBLIC_APP_ENV", value: "production" }]) });
    expect(same.error).toBeUndefined();
    expect(same.logs.join("\n")).toMatch(/EXPO_PUBLIC_APP_ENV is also set on EAS and matches/);
  });

  it("checks presence but not production values for preview, and refuses an empty preview", () => {
    const preview = goodProduction.map(v => (v.name === "EXPO_PUBLIC_CLERK_ENVIRONMENT" ? { ...v, value: "development" } : v));
    expect(run({ stdout: listing("preview", preview) }, { environment: "preview", profileName: "preview", profileEnv: { EXPO_PUBLIC_APP_ENV: "preview" } }).error).toBeUndefined();
    const empty = run({ stdout: listing("preview", []) }, { environment: "preview", profileName: "preview", profileEnv: { EXPO_PUBLIC_APP_ENV: "preview" }, skipEnvCheck: true });
    expect(empty.error?.message).toMatch(/EXPO_PUBLIC_API_BASE_URL is missing/);
  });

  it("never blocks on an optional key, usable or not", () => {
    const { error, logs } = run({ stdout: listing("production", [...goodProduction, { name: "EXPO_PUBLIC_WORKOUTS_WEBSITE_URL", value: MASK.SECRET, visibility: "SECRET" }]) });
    expect(error).toBeUndefined();
    expect(logs.join("\n")).toMatch(/unused +EXPO_PUBLIC_WORKOUTS_WEBSITE_URL is Secret/);
  });

  it("treats a whitespace-only Plain text value as empty on every channel", () => {
    const blank = goodProduction.map(v => (v.name === "EXPO_PUBLIC_API_BASE_URL" ? { ...v, value: "   " } : v));
    const { error } = run({ stdout: listing("preview", blank) }, { environment: "preview", profileName: "preview", profileEnv: { EXPO_PUBLIC_APP_ENV: "preview" } });
    expect(error?.message).toMatch(/EXPO_PUBLIC_API_BASE_URL is empty/);
  });

  it("reads variables named like Object properties as ordinary names", () => {
    const variables = parseEnvList(listing("production", [...goodProduction, { name: "constructor", value: "x" }, { name: "__proto__", value: "y" }]), "production")!;
    expect(variables.constructor).toMatchObject({ usable: true });
    expect(Object.keys(variables)).toEqual(expect.arrayContaining(["constructor", "__proto__"]));
  });

  it("accepts only public https API hosts", () => {
    expect(isPublicHttpsUrl("https://api.example.com")).toBe(true);
    expect(isPublicHttpsUrl("https://api.example.com/v1/")).toBe(true);
    expect(isPublicHttpsUrl("https://api.example.com./")).toBe(true);
    for (const url of ["http://api.example.com", "https://localhost", "https://LOCALHOST.:443", "https://localhost..", "https://127.0.0.1:8000", "https://127.0.0.2:8000",
      "https://[::1]/", "https://[::]:8000", "https://[::ffff:127.0.0.1]:8000", "https://[::ffff:7f00:1]", "https://0.0.0.0", "https://169.254.169.254", "https://[fe80::1]:8000",
      "https://10.0.0.5", "https://172.16.0.1", "https://192.168.1.50:8000", "https://[fc00::1]", "https://8.8.8.8", "https://devbox", "https://mac.local", "https://x.localhost",
      "https://api.internal", "https://box.lan", "https://box.home.arpa", "api.example.com", "", "not a url"]) {
      expect(isPublicHttpsUrl(url)).toBe(false);
    }
  });

  it("requires every EXPO_PUBLIC_* key lib/config.ts reads except APP_ENV, which eas.json sets", () => {
    const config = readFileSync(new URL("./config.ts", import.meta.url), "utf8");
    const read = [...new Set([...config.matchAll(/process\.env\.(EXPO_PUBLIC_[A-Z0-9_]+)/g)].map(match => match[1]))];
    expect([...REQUIRED_SERVER_KEYS].sort()).toEqual(read.filter(key => key !== "EXPO_PUBLIC_APP_ENV").sort());
    expect(read).toContain("EXPO_PUBLIC_APP_ENV");
  });
});
