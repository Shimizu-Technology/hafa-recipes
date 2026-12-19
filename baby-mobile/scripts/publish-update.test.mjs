import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { channelTarget, CHANNELS, checkServerEnv, childEnv, parseArgs, parseEasEnvList, planPublish, profileEnv, REQUIRED_SERVER_KEYS } from "./publish-update.mjs";

const { assertHealthRelease } = createRequire(import.meta.url)("../lib/health-release.cjs");
const easJson = JSON.parse(createRequire(import.meta.url)("node:fs").readFileSync(new URL("../eas.json", import.meta.url), "utf8"));

/** What `eas env:list production --format short` prints today, with stand-in values. */
const productionList = [
  "",
  "\x1b[1mEnvironment: production\x1b[22m",
  "\x1b[1mEXPO_PUBLIC_API_BASE_URL\x1b[22m=https://api.example.com",
  "\x1b[1mEXPO_PUBLIC_CLERK_ENVIRONMENT\x1b[22m=production",
  "\x1b[1mEXPO_PUBLIC_CLERK_PUBLISHABLE_KEY\x1b[22m=pk_live_example",
  "",
].join("\n");
const developmentList = productionList.replace("=production", "=development").replace("pk_live_", "pk_test_");
const serverFor = (environment) => parseEasEnvList(environment === "production" ? productionList : developmentList);
const shell = { PATH: "/usr/bin", HOME: "/home/x", EXPO_PUBLIC_BABY_CHILD_HOMES: "off", EXPO_PUBLIC_API_BASE_URL: "http://localhost:8000", EXPO_PUBLIC_CLERK_ENVIRONMENT: "development" };
const ready = (channel, overrides = {}) => ({
  channel,
  message: "Fix the feed timer label",
  dirty: "",
  onOriginMain: true,
  processEnv: shell,
  easJson,
  serverEnv: serverFor(channel in CHANNELS ? CHANNELS[channel].environment : "production"),
  assertHealthRelease,
  ...overrides,
});
const withLine = (list, line) => parseEasEnvList(`${list}${line}\n`);
const without = (list, key) => parseEasEnvList(list.split("\n").filter((l) => !l.includes(key)).join("\n"));

describe("publish-update channel mapping", () => {
  it("maps each channel to the audience and environment of the builds that listen to it", () => {
    for (const [profile, build] of Object.entries(easJson.build)) {
      const merged = build.extends ? { ...easJson.build[build.extends], ...build } : build;
      expect(merged.channel, profile).toBe(profile);
      expect(CHANNELS[profile], profile).toEqual({ audience: profileEnv(easJson, profile).EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, environment: merged.environment });
    }
    expect(Object.keys(CHANNELS).sort()).toEqual(Object.keys(easJson.build).sort());
  });

  it("resolves extends so family gets production's env plus its own", () => {
    const fake = { build: { production: { env: { A: "1", B: "2" } }, family: { extends: "production", env: { B: "3", C: "4" } } } };
    expect(profileEnv(fake, "family")).toEqual({ A: "1", B: "3", C: "4" });
    expect(() => profileEnv({ build: { a: { extends: "a" } } }, "a")).toThrow(/extends itself/);
    expect(() => profileEnv(easJson, "toString")).toThrow(/no build profile toString/);
  });

  it("publishes family once, bundled as private-family, to the family channel only", () => {
    const plan = planPublish(ready("family"));
    expect(plan.env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE).toBe("private-family");
    expect(plan.easArgs).toEqual(["update", "--channel", "family", "--environment", "production", "--platform", "ios", "--message=Fix the feed timer label", "--non-interactive"]);
  });

  it("puts every key of each profile's eas.json env in the child env, and drops every inherited EXPO_PUBLIC_* key", () => {
    for (const channel of Object.keys(CHANNELS)) {
      const approved = (audience) => assertHealthRelease(audience, { clinicianReview: "dated", whoChartPermission: "dated" });
      const plan = planPublish(ready(channel, { assertHealthRelease: approved }));
      const profile = profileEnv(easJson, channel);
      expect(Object.keys(profile).length, channel).toBeGreaterThan(0);
      for (const [key, value] of Object.entries(profile)) expect(plan.env[key], `${channel} ${key}`).toBe(value);
      const publicKeys = Object.keys(plan.env).filter((key) => key.startsWith("EXPO_PUBLIC_"));
      expect(publicKeys.sort(), channel).toEqual(Object.keys(profile).sort());
      expect(plan.env.EXPO_PUBLIC_BABY_CHILD_HOMES, channel).toBeUndefined();
      expect(plan.env.EXPO_PUBLIC_API_BASE_URL, channel).toBeUndefined();
      expect(plan.env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/x", EXPO_NO_DOTENV: "1" });
    }
    expect(planPublish(ready("family")).env.EXPO_PUBLIC_APP_ENV).toBe("production");
  });

  it("builds the same child env for the read-only env:list call, without a local audience", () => {
    expect(childEnv({ PATH: "/bin", EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "public" }, profileEnv(easJson, "family"))).toEqual({
      PATH: "/bin",
      EXPO_NO_DOTENV: "1",
      EXPO_PUBLIC_APP_ENV: "production",
      EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "private-family",
    });
  });
});

describe("publish-update refusals", () => {
  it("keeps production closed while clinician review and WHO permission are missing", () => {
    expect(() => planPublish(ready("production"))).toThrow(/clinician review AND WHO chart permission/);
  });

  it("bundles production as public once both records exist", () => {
    const approved = (audience) => assertHealthRelease(audience, { clinicianReview: "dated", whoChartPermission: "dated" });
    expect(planPublish(ready("production", { assertHealthRelease: approved })).env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE).toBe("public");
  });

  it.each([
    [{ channel: "beta" }, /Channel must be one of family, production, preview, development/],
    [{ channel: undefined }, /got nothing/],
    [{ channel: "toString" }, /Channel must be one of/],
    [{ channel: "__proto__" }, /Channel must be one of/],
    [{ message: " " }, /Give --message/],
    [{ dirty: " M app/settings.tsx\n" }, /uncommitted changes/],
    [{ onOriginMain: false }, /not on origin\/main/],
    [{ processEnv: { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "public" } }, /EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=public is set here, but the family channel needs private-family/],
    [{ processEnv: { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "" } }, /EXPO_PUBLIC_BABY_RELEASE_AUDIENCE= is set here/],
    [{ channel: "production", processEnv: { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "private-family" } }, /production channel needs public/],
  ])("refuses %o", (overrides, reason) => {
    expect(() => planPublish(ready(overrides.channel ?? "family", overrides))).toThrow(reason);
  });

  it("refuses an eas.json profile whose audience or app env doesn't fit the channel", () => {
    const broken = structuredClone(easJson);
    broken.build.family.env = { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "public" };
    broken.build.production.env = {};
    expect(() => planPublish(ready("family", { easJson: broken }))).toThrow(/family profile bundles EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=public[\s\S]*doesn't set EXPO_PUBLIC_APP_ENV/);
  });

  it("names every refusal at once", () => {
    const run = () => planPublish(ready("production", { dirty: "?? x", onOriginMain: false }));
    expect(run).toThrow(/uncommitted[\s\S]*origin\/main[\s\S]*clinician review/);
  });

  it("allows an unmerged commit only when asked, and still checks everything else", () => {
    expect(planPublish(ready("family", { onOriginMain: false, allowUnmerged: true })).channel).toBe("family");
    expect(() => planPublish(ready("family", { onOriginMain: false, allowUnmerged: true, dirty: " M x" }))).toThrow(/uncommitted/);
  });
});

describe("publish-update EAS server env preflight", () => {
  it("parses short output into names and visibility, ignoring headers", () => {
    const vars = parseEasEnvList(
      [
        "\x1b[1mEnvironment: production\x1b[22m",
        "\x1b[1mA\x1b[22m=plain=value",
        "B=***** (This is a sensitive env variable. To access it, run command with --include-sensitive flag. Learn more.)",
        "C=***** (This is a secret env variable that can only be accessed on EAS builder and can't be read in any UI. Learn more.)",
        "D=***** (This is a file env variable. To access it, run command with --include-file-content flag. Learn more.)",
        "E=*****",
        "No variables found for this environment.",
      ].join("\n"),
    );
    expect(Object.fromEntries(vars)).toEqual({
      A: { visibility: "plaintext", value: "plain=value" },
      B: { visibility: "sensitive", value: null },
      C: { visibility: "secret", value: null },
      D: { visibility: "file", value: null },
      E: { visibility: "hidden", value: null },
    });
    expect(parseEasEnvList("\nEnvironment: preview\nNo variables found for this environment.\n").size).toBe(0);
  });

  it("reports each required key by name only, never its value", () => {
    const plan = planPublish(ready("family"));
    expect(plan.serverReport).toEqual(REQUIRED_SERVER_KEYS.map((key) => `${key}: present (plaintext)`));
    expect(plan.serverReport.join("\n")).not.toMatch(/example|pk_live|https/);
  });

  it("accepts sensitive values, which eas update still loads", () => {
    const list = productionList.replace("=pk_live_example", "=***** (This is a sensitive env variable. Learn more.)");
    expect(planPublish(ready("family", { serverEnv: parseEasEnvList(list) })).serverReport).toContain("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: present (sensitive)");
  });

  it.each(["preview", "development"])("refuses %s until its EAS variables exist", (channel) => {
    const empty = parseEasEnvList(`Environment: ${channel}\nNo variables found for this environment.\n`);
    expect(() => planPublish(ready(channel, { serverEnv: empty }))).toThrow(
      new RegExp(`Configure the EAS ${channel} variables first. Missing: EXPO_PUBLIC_API_BASE_URL, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY, EXPO_PUBLIC_CLERK_ENVIRONMENT`),
    );
  });

  it.each([
    ["a missing API base URL", without(productionList, "API_BASE_URL"), /Missing: EXPO_PUBLIC_API_BASE_URL\./],
    ["a missing publishable key", without(productionList, "PUBLISHABLE_KEY"), /Missing: EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY\./],
    ["a missing Clerk environment", without(productionList, "CLERK_ENVIRONMENT"), /Missing: EXPO_PUBLIC_CLERK_ENVIRONMENT\./],
    ["a secret publishable key", parseEasEnvList(productionList.replace("=pk_live_example", "=***** (This is a secret env variable that can only be accessed on EAS builder. Learn more.)")), /PUBLISHABLE_KEY with secret visibility/],
    ["a file API base URL", parseEasEnvList(productionList.replace("=https://api.example.com", "=***** (This is a file env variable. Learn more.)")), /API_BASE_URL with file visibility/],
    ["a development Clerk environment", parseEasEnvList(productionList.replace("CLERK_ENVIRONMENT\x1b[22m=production", "CLERK_ENVIRONMENT\x1b[22m=development")), /CLERK_ENVIRONMENT isn't "production"/],
    ["a test publishable key", parseEasEnvList(productionList.replace("pk_live_", "pk_test_")), /isn't a live \(pk_live_\) key/],
    ["an http API base URL", parseEasEnvList(productionList.replace("https://api.example.com", "http://api.example.com")), /API_BASE_URL isn't an https address/],
    ["a localhost API base URL", parseEasEnvList(productionList.replace("https://api.example.com", "https://localhost:8000")), /API_BASE_URL isn't an https address/],
    ["a loopback API base URL", parseEasEnvList(productionList.replace("https://api.example.com", "https://127.0.0.1")), /API_BASE_URL isn't an https address/],
    ["a LAN API base URL", parseEasEnvList(productionList.replace("https://api.example.com", "https://192.168.1.20")), /API_BASE_URL isn't an https address/],
    ["an unparseable API base URL", parseEasEnvList(productionList.replace("https://api.example.com", "api.example.com")), /API_BASE_URL isn't an https address/],
    ["a conflicting EAS audience", withLine(productionList, "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=public"), /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE with a value that differs/],
    ["a conflicting EAS app env", withLine(productionList, "EXPO_PUBLIC_APP_ENV=preview"), /defines EXPO_PUBLIC_APP_ENV with a value that differs/],
    ["a hidden EAS audience", withLine(productionList, "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=***** (This is a sensitive env variable. Learn more.)"), /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE \(sensitive\)/],
  ])("refuses family with %s", (_name, serverEnv, reason) => {
    expect(() => planPublish(ready("family", { serverEnv }))).toThrow(reason);
  });

  it("allows EAS to repeat a profile value exactly", () => {
    expect(planPublish(ready("family", { serverEnv: withLine(productionList, "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=private-family") })).channel).toBe("family");
  });

  it("never puts a server value in a refusal", () => {
    const serverEnv = parseEasEnvList(productionList.replace("=production", "=staging").replace("https://api.example.com", "http://127.0.0.1:9") + "EXPO_PUBLIC_APP_ENV=sekrit\n");
    let message = "";
    try {
      planPublish(ready("family", { serverEnv }));
    } catch (error) {
      message = error.message;
    }
    expect(message).toMatch(/Refusing to publish to family/);
    expect(message).not.toMatch(/staging|127\.0\.0\.1|sekrit|pk_live/);
  });

  it("checks only presence outside production", () => {
    expect(checkServerEnv({ environment: "preview", serverEnv: serverFor("development"), profile: profileEnv(easJson, "preview") }).refusals).toEqual([]);
  });
});

describe("publish-update arguments", () => {
  it("parses the channel and flags", () => {
    expect(parseArgs(["family", "--message", "Fix", "--yes"])).toEqual({ channel: "family", message: "Fix", yes: true, allowUnmerged: false, dryRun: false });
    expect(parseArgs(["preview", "--message=Fix", "--allow-unmerged", "--dry-run"])).toMatchObject({ channel: "preview", message: "Fix", allowUnmerged: true, yes: false, dryRun: true });
    expect(parseArgs(["family", "-m", "Fix"]).message).toBe("Fix");
    expect(parseArgs(["family", "--message=-1 day fix"]).message).toBe("-1 day fix");
    expect(() => parseArgs(["family", "--rollout-percentage", "10"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["family", "production"])).toThrow(/Unexpected argument/);
  });

  it.each([[["family", "--message"]], [["family", "-m"]], [["family", "--message", "--yes"]], [["family", "-m", "-x"]]])("refuses a --message with no value: %o", (argv) => {
    expect(() => parseArgs(argv)).toThrow(/needs a value/);
  });

  it("validates the channel with an own-property lookup", () => {
    expect(channelTarget("family")).toEqual({ audience: "private-family", environment: "production" });
    for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__", undefined]) expect(() => channelTarget(name)).toThrow(/Channel must be one of/);
  });
});
