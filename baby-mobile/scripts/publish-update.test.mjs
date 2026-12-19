import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { channelTarget, CHANNELS, checkArgs, checkServerEnv, childEnv, isLocalHost, isPublicHttpsUrl, listServerEnv, parseArgs, parseEasEnvList, planPublish, profileEnv, REQUIRED_SERVER_KEYS } from "./publish-update.mjs";

const { assertHealthRelease } = createRequire(import.meta.url)("../lib/health-release.cjs");
const easJson = JSON.parse(createRequire(import.meta.url)("node:fs").readFileSync(new URL("../eas.json", import.meta.url), "utf8"));

/** A value that must never appear in a report, a refusal or a log line. */
const SENTINEL = "zz-sentinel-value-9f3c";

/** One `eas env:list <env> --format long --scope project` block, as eas-cli 19.1 prints it (labels padded to 14). */
const block = ({ name, value = "", visibility = "PUBLIC", type = "string", environments }) =>
  [
    `ID            0c1f9e2a-0000-4000-8000-${name.length.toString().padStart(12, "0")}`,
    `\x1b[1mName          ${name}\x1b[22m`,
    // Sensitive and secret values are masked; anything else (plain text, or a visibility eas-cli might add) is shown.
    `Value         ${visibility === "SENSITIVE" || visibility === "SECRET" ? "*****" : value || "*****"}`,
    "Scope         PROJECT",
    `Visibility    ${visibility}`,
    `Environments  ${environments}`,
    `type          ${type}`,
    "Created at    Dec 19 15:02:11",
    "Updated at    Dec 19 15:02:11",
  ].join("\n");
/** A whole `Environment: <env>` section; `vars` maps a name to its value or to block options. */
const section = (environment, vars) => {
  const blocks = Object.entries(vars).map(([name, v]) => block({ name, environments: environment, ...(typeof v === "string" ? { value: v } : v) }));
  if (!blocks.length) return `\n\x1b[1mEnvironment: ${environment}\x1b[22m\nNo variables found for this environment.\n`;
  return `\n\x1b[1mEnvironment: ${environment}\x1b[22m\nVariables for this project:\n${blocks.join("\n\n\x1b[2m———\x1b[22m\n\n")}\n`;
};
const productionVars = { EXPO_PUBLIC_API_BASE_URL: "https://api.example.com", EXPO_PUBLIC_CLERK_ENVIRONMENT: "production", EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example" };
const productionList = section("production", productionVars);
const developmentVars = { ...productionVars, EXPO_PUBLIC_CLERK_ENVIRONMENT: "development", EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example" };
const listFor = (environment) => (environment === "production" ? productionList : section(environment, developmentVars));
const shell = { PATH: "/usr/bin", HOME: "/home/x", EXPO_PUBLIC_BABY_CHILD_HOMES: "off", EXPO_PUBLIC_API_BASE_URL: "http://localhost:8000", EXPO_PUBLIC_CLERK_ENVIRONMENT: "development" };
const approved = (audience) => assertHealthRelease(audience, { clinicianReview: "dated", whoChartPermission: "dated" });
const ready = (channel, overrides = {}) => ({
  channel,
  message: "Fix the feed timer label",
  dirty: "",
  onOriginMain: true,
  processEnv: shell,
  easJson,
  envList: { stdout: listFor(channel in CHANNELS ? CHANNELS[channel].environment : "production") },
  assertHealthRelease,
  ...overrides,
});
/** The production list with some variables replaced (a string value or block options) or removed (undefined). */
const productionWith = (changes) => section("production", Object.fromEntries(Object.entries({ ...productionVars, ...changes }).filter(([, v]) => v !== undefined)));
const refusal = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.message;
  }
  throw new Error("expected a refusal");
};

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

  it("refuses a blank EXPO_PUBLIC_APP_ENV in the profile", () => {
    const broken = structuredClone(easJson);
    broken.build.family.env = { ...broken.build.family.env, EXPO_PUBLIC_APP_ENV: "  " };
    expect(() => planPublish(ready("family", { easJson: broken }))).toThrow(/family profile doesn't set EXPO_PUBLIC_APP_ENV/);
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

describe("publish-update EAS env list parsing (--format long)", () => {
  it("reads names, visibility and type, and keeps plain-text values in memory only", () => {
    const vars = parseEasEnvList(
      section("production", {
        A: "plain=value",
        B: { visibility: "SENSITIVE" },
        C: { visibility: "SECRET" },
        D: { type: "file", value: "x" },
        E: "",
        F: "   ",
      }),
      "production",
    );
    expect(Object.fromEntries(vars)).toEqual({
      A: { usable: true, visibility: "PUBLIC", type: "string", value: "plain=value" },
      B: { usable: true, visibility: "SENSITIVE", type: "string" },
      C: { usable: false, visibility: "SECRET", type: "string", reason: expect.stringMatching(/secret/) },
      D: { usable: false, visibility: "PUBLIC", type: "file", reason: expect.stringMatching(/file variable/) },
      E: { usable: false, visibility: "PUBLIC", type: "string", reason: expect.stringMatching(/empty/) },
      F: { usable: false, visibility: "PUBLIC", type: "string", reason: expect.stringMatching(/empty/) },
    });
  });

  it("accepts only the explicit empty state", () => {
    expect(parseEasEnvList(section("preview", {}), "preview")).toEqual(new Map());
    expect(parseEasEnvList("\nEnvironment: preview\n\n", "preview")).toBeNull();
    expect(parseEasEnvList("\nEnvironment: preview\nVariables for this project:\n", "preview")).toBeNull();
  });

  it.each([
    ["no output", ""],
    ["a missing header", productionList.replace(/\x1b\[1mEnvironment: production\x1b\[22m\n/, "")],
    ["another environment's header only", section("preview", developmentVars)],
    ["the target header twice", `${productionList}${productionList}`],
    ["the old short format", "Environment: production\nEXPO_PUBLIC_API_BASE_URL=https://api.example.com\n"],
    ["an unknown line in a block", productionList.replace("Scope         PROJECT", "Scope         PROJECT\nNote          this is new")],
    ["a block with no Visibility", productionList.replace("Visibility    PUBLIC\n", "")],
    ["a repeated field", productionList.replace("type          string", "type          string\ntype          string")],
    ["a value that spills onto its own line", productionWith({ EXPO_PUBLIC_CLERK_ENVIRONMENT: "production\nmore" })],
    ["an unknown visibility", productionWith({ EXPO_PUBLIC_CLERK_ENVIRONMENT: { value: "production", visibility: "INTERNAL" } })],
    ["an unknown type", productionWith({ EXPO_PUBLIC_CLERK_ENVIRONMENT: { value: "production", type: "json" } })],
    ["a block for another environment", productionWith({ EXPO_PUBLIC_CLERK_ENVIRONMENT: { value: "production", environments: "preview" } })],
    ["an invalid name", productionList.replace("Name          EXPO_PUBLIC_API_BASE_URL", "Name          EXPO-PUBLIC")],
  ])("can't read %s, and refuses as a check that couldn't run", (_name, stdout) => {
    expect(parseEasEnvList(stdout, "production")).toBeNull();
    const message = refusal(() => planPublish(ready("family", { envList: { stdout } })));
    expect(message).toMatch(/The EAS production check couldn't run \(eas env:list output wasn't recognized\)/);
    expect(message).toMatch(/EAS production keys:\n  not checked/);
  });

  it("reads only the target environment's section", () => {
    const badPreview = section("preview", { EXPO_PUBLIC_CLERK_ENVIRONMENT: { visibility: "WHATEVER" } });
    expect(planPublish(ready("family", { envList: { stdout: `${badPreview}${productionList}${section("development", {})}` } })).channel).toBe("family");
    const vars = parseEasEnvList(`${section("development", developmentVars)}${productionList}`, "production");
    expect(vars.get("EXPO_PUBLIC_CLERK_ENVIRONMENT").value).toBe("production");
    // The other sections define every key, but the target defines none of them.
    const elsewhere = `${section("preview", developmentVars)}${section("production", {})}${section("development", developmentVars)}`;
    expect(refusal(() => planPublish(ready("family", { envList: { stdout: elsewhere } })))).toMatch(/Missing: EXPO_PUBLIC_API_BASE_URL, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY, EXPO_PUBLIC_CLERK_ENVIRONMENT\./);
  });

  it("reads a variable shared by several environments", () => {
    const shared = productionWith({ EXPO_PUBLIC_API_BASE_URL: { value: "https://api.example.com", environments: "development, preview, production" } });
    expect(parseEasEnvList(shared, "production").get("EXPO_PUBLIC_API_BASE_URL").usable).toBe(true);
  });

  it("refuses when eas env:list couldn't run, without its output", () => {
    const message = refusal(() => planPublish(ready("family", { envList: { error: "eas env:list exited with status 1" } })));
    expect(message).toMatch(/The EAS production check couldn't run \(eas env:list exited with status 1\)/);
    expect(refusal(() => planPublish(ready("family", { envList: undefined })))).toMatch(/check couldn't run \(eas env:list gave no output\)/);
  });
});

describe("publish-update EAS server env preflight", () => {
  it("reports each required key by name only, never its value", () => {
    const plan = planPublish(ready("family"));
    expect(plan.serverReport).toEqual(REQUIRED_SERVER_KEYS.map((key) => `${key}: present (plain text, passes the production checks)`));
    expect(plan.serverReport.join("\n")).not.toMatch(/example|pk_live|https/);
  });

  it("accepts sensitive values, which eas update still loads, without checking them", () => {
    const stdout = productionWith({ EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: { visibility: "SENSITIVE" } });
    expect(planPublish(ready("family", { envList: { stdout } })).serverReport).toContain("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: present (sensitive, value not checked)");
  });

  it.each(["preview", "development"])("refuses %s until its EAS variables exist", (channel) => {
    expect(() => planPublish(ready(channel, { envList: { stdout: section(channel, {}) } }))).toThrow(
      new RegExp(`Configure the EAS ${channel} variables first. Missing: EXPO_PUBLIC_API_BASE_URL, EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY, EXPO_PUBLIC_CLERK_ENVIRONMENT`),
    );
  });

  it.each([
    ["a missing API base URL", { EXPO_PUBLIC_API_BASE_URL: undefined }, /Missing: EXPO_PUBLIC_API_BASE_URL\./],
    ["a missing publishable key", { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: undefined }, /Missing: EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY\./],
    ["a missing Clerk environment", { EXPO_PUBLIC_CLERK_ENVIRONMENT: undefined }, /Missing: EXPO_PUBLIC_CLERK_ENVIRONMENT\./],
    ["a secret publishable key", { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: { visibility: "SECRET" } }, /PUBLISHABLE_KEY is secret/],
    ["a file API base URL", { EXPO_PUBLIC_API_BASE_URL: { type: "file", value: "https://api.example.com" } }, /API_BASE_URL is a file variable/],
    ["a sensitive file API base URL", { EXPO_PUBLIC_API_BASE_URL: { type: "file", visibility: "SENSITIVE" } }, /API_BASE_URL is a file variable/],
    ["a bare ***** (empty) Clerk environment", { EXPO_PUBLIC_CLERK_ENVIRONMENT: "*****" }, /CLERK_ENVIRONMENT is empty/],
    ["a whitespace Clerk environment", { EXPO_PUBLIC_CLERK_ENVIRONMENT: "   " }, /CLERK_ENVIRONMENT is empty/],
    ["a development Clerk environment", { EXPO_PUBLIC_CLERK_ENVIRONMENT: "development" }, /CLERK_ENVIRONMENT isn't "production"/],
    ["a test publishable key", { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example" }, /isn't a live \(pk_live_\) key/],
    ["an http API base URL", { EXPO_PUBLIC_API_BASE_URL: "http://api.example.com" }, /API_BASE_URL isn't an https address/],
    ["a localhost API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://localhost:8000" }, /API_BASE_URL isn't an https address/],
    ["a trailing-dot localhost API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://localhost./" }, /API_BASE_URL isn't an https address/],
    ["a loopback API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://127.0.0.1" }, /API_BASE_URL isn't an https address/],
    ["an IPv4-mapped loopback API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://[::ffff:127.0.0.1]" }, /API_BASE_URL isn't an https address/],
    ["a LAN API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://192.168.1.20" }, /API_BASE_URL isn't an https address/],
    ["a .local API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://macbook.local" }, /API_BASE_URL isn't an https address/],
    ["a public IP API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://8.8.8.8" }, /API_BASE_URL isn't an https address/],
    ["a single-label API base URL", { EXPO_PUBLIC_API_BASE_URL: "https://backend:8000" }, /API_BASE_URL isn't an https address/],
    ["an API base URL with a stray space", { EXPO_PUBLIC_API_BASE_URL: " https://api.example.com" }, /API_BASE_URL isn't an https address/],
    ["a bare pk_live_ key", { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_" }, /isn't a live \(pk_live_\) key/],
    ["a live key with a stray space", { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example " }, /isn't a live \(pk_live_\) key/],
    ["an unparseable API base URL", { EXPO_PUBLIC_API_BASE_URL: "api.example.com" }, /API_BASE_URL isn't an https address/],
    ["a conflicting EAS audience", { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "public" }, /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, which would override/],
    ["a conflicting EAS app env", { EXPO_PUBLIC_APP_ENV: "preview" }, /defines EXPO_PUBLIC_APP_ENV, which would override/],
    ["a sensitive EAS audience", { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: { visibility: "SENSITIVE" } }, /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, which would override/],
    ["a secret EAS app env", { EXPO_PUBLIC_APP_ENV: { visibility: "SECRET" } }, /defines EXPO_PUBLIC_APP_ENV, which would override/],
    ["a file EAS audience with the same text", { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: { type: "file", value: "private-family" } }, /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, which would override/],
    ["an empty EAS app env", { EXPO_PUBLIC_APP_ENV: "" }, /defines EXPO_PUBLIC_APP_ENV, which would override/],
    ["a padded EAS audience", { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "private-family " }, /defines EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, which would override/],
  ])("refuses family with %s, even with --allow-unmerged", (_name, changes, reason) => {
    const stdout = productionWith(changes);
    expect(() => planPublish(ready("family", { envList: { stdout } }))).toThrow(reason);
    expect(() => planPublish(ready("family", { envList: { stdout }, onOriginMain: false, allowUnmerged: true }))).toThrow(reason);
  });

  it("refuses production with an empty key too, once the health gate is open", () => {
    const stdout = productionWith({ EXPO_PUBLIC_CLERK_ENVIRONMENT: " " });
    expect(() => planPublish(ready("production", { assertHealthRelease: approved, envList: { stdout } }))).toThrow(/CLERK_ENVIRONMENT is empty/);
  });

  it.each(["preview", "development"])("refuses %s with an empty, secret or file key", (channel) => {
    for (const [change, reason] of [
      [{ EXPO_PUBLIC_API_BASE_URL: "" }, /API_BASE_URL is empty/],
      [{ EXPO_PUBLIC_API_BASE_URL: " \t" }, /API_BASE_URL is empty/],
      [{ EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: { visibility: "SECRET" } }, /PUBLISHABLE_KEY is secret/],
      [{ EXPO_PUBLIC_CLERK_ENVIRONMENT: { type: "file", value: "development" } }, /CLERK_ENVIRONMENT is a file variable/],
    ]) {
      const stdout = section(channel, { ...developmentVars, ...change });
      expect(() => planPublish(ready(channel, { envList: { stdout } })), `${channel} ${JSON.stringify(change)}`).toThrow(reason);
      expect(() => planPublish(ready(channel, { envList: { stdout }, onOriginMain: false, allowUnmerged: true })), channel).toThrow(reason);
    }
  });

  it("refuses a key listed twice", () => {
    const stdout = productionList.replace("Variables for this project:\n", `Variables for this project:\n${block({ name: "EXPO_PUBLIC_CLERK_ENVIRONMENT", value: "production", environments: "production" })}\n———\n`);
    expect(() => planPublish(ready("family", { envList: { stdout } }))).toThrow(/CLERK_ENVIRONMENT is listed more than once/);
  });

  it("allows EAS to repeat a profile value exactly, in plain text", () => {
    expect(planPublish(ready("family", { envList: { stdout: productionWith({ EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "private-family" }) } })).serverReport).toContain(
      "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: also on EAS, same as eas.json",
    );
  });

  it("refuses through checkServerEnv on a bare ***** and fails closed on null", () => {
    const serverEnv = parseEasEnvList(productionWith({ EXPO_PUBLIC_API_BASE_URL: "*****" }), "production");
    const profile = profileEnv(easJson, "family");
    expect(checkServerEnv({ environment: "production", serverEnv, profile, required: REQUIRED_SERVER_KEYS }).refusals).toEqual([
      "EAS production's EXPO_PUBLIC_API_BASE_URL is empty, which eas update drops.",
    ]);
    expect(checkServerEnv({ environment: "production", serverEnv: null, profile, required: REQUIRED_SERVER_KEYS }).refusals).toEqual([
      expect.stringMatching(/^The EAS production check couldn't run/),
    ]);
  });

  it("applies the value checks only in production, but presence and visibility everywhere", () => {
    const serverEnv = parseEasEnvList(section("preview", developmentVars), "preview");
    expect(checkServerEnv({ environment: "preview", serverEnv, profile: profileEnv(easJson, "preview"), required: REQUIRED_SERVER_KEYS }).refusals).toEqual([]);
  });

  it("never puts a server value in a report, refusal or log line", () => {
    const cases = [
      { EXPO_PUBLIC_CLERK_ENVIRONMENT: SENTINEL },
      { EXPO_PUBLIC_API_BASE_URL: `http://127.0.0.1/${SENTINEL}` },
      { EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${SENTINEL}` },
      { EXPO_PUBLIC_APP_ENV: SENTINEL },
      { EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: SENTINEL },
      { EXPO_PUBLIC_CLERK_ENVIRONMENT: { value: SENTINEL, visibility: "MYSTERY" } },
      { EXPO_PUBLIC_CLERK_ENVIRONMENT: { value: SENTINEL, type: "file" } },
    ];
    for (const change of cases) {
      const stdout = productionWith(change);
      expect(stdout).toContain(SENTINEL);
      const message = refusal(() => planPublish(ready("family", { envList: { stdout } })));
      expect(message, JSON.stringify(change)).toMatch(/Refusing to publish to family/);
      expect(message, JSON.stringify(change)).not.toContain(SENTINEL);
      const serverEnv = parseEasEnvList(stdout, "production");
      const report = checkServerEnv({ environment: "production", serverEnv, profile: profileEnv(easJson, "family"), required: REQUIRED_SERVER_KEYS });
      expect(JSON.stringify(report)).not.toContain(SENTINEL);
    }
    // A passing plan's report (what main prints) has no value either.
    const passing = planPublish(ready("family", { envList: { stdout: productionWith({ EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${SENTINEL}` }) } }));
    expect(JSON.stringify({ report: passing.serverReport, keys: passing.profileKeys, args: passing.easArgs })).not.toContain(SENTINEL);
  });
});

describe("publish-update eas env:list call", () => {
  const spawned = [];
  const fakeSpawn = (result) => (cmd, args, options) => {
    spawned.push({ cmd, args, options });
    return result;
  };

  it("asks for the long format at project scope, read-only", () => {
    spawned.length = 0;
    expect(listServerEnv("eas", "production", { cwd: "/x", env: { A: "1" } }, fakeSpawn({ status: 0, stdout: "out" }))).toEqual({ stdout: "out" });
    expect(spawned[0]).toMatchObject({ cmd: "eas", args: ["env:list", "production", "--format", "long", "--scope", "project"], options: { cwd: "/x", env: { A: "1" }, encoding: "utf8" } });
  });

  it.each([
    [{ status: 1, stdout: `EXPO_PUBLIC_CLERK_ENVIRONMENT=${SENTINEL}`, stderr: `Error: ${SENTINEL}` }, /eas env:list exited with status 1; its output isn't shown/],
    [{ status: null, signal: "SIGTERM", stdout: SENTINEL, stderr: SENTINEL }, /eas env:list was stopped by SIGTERM/],
    [{ status: null, error: Object.assign(new Error(SENTINEL), { code: "ENOENT" }), stdout: SENTINEL }, /could not run eas \(ENOENT\)/],
  ])("reports a failure by status or signal only: %o", (result, reason) => {
    const { error } = listServerEnv("eas", "production", {}, fakeSpawn(result));
    expect(error).toMatch(reason);
    expect(error).not.toContain(SENTINEL);
    expect(refusal(() => planPublish(ready("family", { envList: { error } })))).not.toContain(SENTINEL);
  });
});

describe("publish-update local hosts", () => {
  it.each([
    "localhost",
    "localhost.",
    "api.localhost",
    "macbook.local",
    "macbook.local.",
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.20",
    "169.254.169.254",
    "[::1]",
    "[::]",
    "::",
    "[fe80::1]",
    "fe80::abcd",
    "::ffff:127.0.0.1",
    "[::ffff:7f00:1]",
    "[::ffff:c0a8:114]",
    "[0:0:0:0:0:ffff:7f00:1]",
  ])("treats %s as local", (host) => {
    expect(isLocalHost(host)).toBe(true);
  });

  it.each(["api.example.com", "hafa-baby-api.onrender.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]", "[::ffff:808:808]", "localhost.example.com"])("treats %s as public", (host) => {
    expect(isLocalHost(host)).toBe(false);
  });

  it("sees the host the URL parser sees", () => {
    for (const address of ["https://[::ffff:127.0.0.1]", "https://LOCALHOST./", "https://127.1", "https://[::]", "https://[fe80::1]"]) expect(isLocalHost(new URL(address).hostname), address).toBe(true);
  });
});

describe("the production API address", () => {
  it("is https on a public DNS name, and nothing else", () => {
    for (const ok of ["https://hafa-baby-api.onrender.com", "https://api.example.com/v1/", "https://api.example.com./"]) expect(isPublicHttpsUrl(ok), ok).toBe(true);
    for (const bad of ["http://api.example.com", "https://api", "https://backend:8000", "https://8.8.8.8", "https://[2606:4700::1111]", "https://100.64.0.1",
      "https://[fd00::1]", "https://[fc00::1]", "https://10.0.0.5", "https://[::ffff:127.0.0.1]", "https://localhost..", "https://api.internal", "https://box.lan",
      "https://db.localdomain", "https://box.home.arpa", "https://mac.local", "https://x.localhost", "", "not a url"]) expect(isPublicHttpsUrl(bad), bad).toBe(false);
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

  it("refuses --allow-unmerged with --yes, and allows it with --dry-run or the typed confirmation", () => {
    expect(checkArgs(parseArgs(["family", "-m", "Fix", "--allow-unmerged", "--yes"]))).toEqual([
      "--allow-unmerged can't be combined with --yes: publishing unmerged code needs the typed confirmation.",
    ]);
    expect(checkArgs(parseArgs(["family", "-m", "Fix", "--allow-unmerged", "--dry-run"]))).toEqual([]);
    expect(checkArgs(parseArgs(["family", "-m", "Fix", "--allow-unmerged"]))).toEqual([]);
    expect(checkArgs(parseArgs(["family", "-m", "Fix", "--yes"]))).toEqual([]);
    expect(() => planPublish(ready("family", { yes: true, allowUnmerged: true, onOriginMain: false }))).toThrow(/--allow-unmerged can't be combined with --yes/);
    expect(() => planPublish(ready("family", { yes: true, allowUnmerged: true, onOriginMain: true }))).toThrow(/--allow-unmerged can't be combined with --yes/);
    expect(planPublish(ready("family", { dryRun: true, allowUnmerged: true, onOriginMain: false })).channel).toBe("family");
  });

  it("checks the message and channel before anything else runs", () => {
    expect(checkArgs(parseArgs(["family"]))).toEqual(["Give --message describing the reviewed change."]);
    expect(checkArgs(parseArgs(["family", "--message= "]))).toEqual(["Give --message describing the reviewed change."]);
    expect(checkArgs(parseArgs(["beta", "--allow-unmerged", "--yes"]))).toEqual([
      expect.stringMatching(/Channel must be one of/),
      "Give --message describing the reviewed change.",
      "--allow-unmerged can't be combined with --yes: publishing unmerged code needs the typed confirmation.",
    ]);
  });

  it("validates the channel with an own-property lookup", () => {
    expect(channelTarget("family")).toEqual({ audience: "private-family", environment: "production" });
    for (const name of ["toString", "constructor", "hasOwnProperty", "__proto__", undefined]) expect(() => channelTarget(name)).toThrow(/Channel must be one of/);
  });
});
