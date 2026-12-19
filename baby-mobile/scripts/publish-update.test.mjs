import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { audienceFromEasEnv, CHANNELS, parseArgs, planPublish } from "./publish-update.mjs";

const { assertHealthRelease } = createRequire(import.meta.url)("../lib/health-release.cjs");
const eas = JSON.parse(createRequire(import.meta.url)("node:fs").readFileSync(new URL("../eas.json", import.meta.url), "utf8"));
const ready = { message: "Fix the feed timer label", dirty: "", onOriginMain: true, localAudience: undefined, easAudience: null, assertHealthRelease };

describe("publish-update channel mapping", () => {
  it("maps each channel to the audience and environment of the builds that listen to it", () => {
    for (const [profile, build] of Object.entries(eas.build)) {
      const merged = build.extends ? { ...eas.build[build.extends], ...build, env: { ...eas.build[build.extends].env, ...build.env } } : build;
      expect(merged.channel, profile).toBe(profile);
      expect(CHANNELS[profile], profile).toEqual({ audience: merged.env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE, environment: merged.environment });
    }
    expect(Object.keys(CHANNELS).sort()).toEqual(Object.keys(eas.build).sort());
  });

  it("publishes family once, bundled as private-family, to the family channel only", () => {
    const plan = planPublish({ ...ready, channel: "family" });
    expect(plan.env).toEqual({ EXPO_PUBLIC_BABY_RELEASE_AUDIENCE: "private-family" });
    expect(plan.easArgs).toEqual(["update", "--channel", "family", "--environment", "production", "--platform", "ios", "--message", "Fix the feed timer label", "--non-interactive"]);
  });

  it.each(["preview", "development"])("bundles %s as private-family", (channel) => {
    expect(planPublish({ ...ready, channel }).env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE).toBe("private-family");
  });
});

describe("publish-update refusals", () => {
  it("keeps production closed while clinician review and WHO permission are missing", () => {
    expect(() => planPublish({ ...ready, channel: "production" })).toThrow(/clinician review AND WHO chart permission/);
  });

  it("bundles production as public once both records exist", () => {
    const approved = (audience) => assertHealthRelease(audience, { clinicianReview: "dated", whoChartPermission: "dated" });
    expect(planPublish({ ...ready, channel: "production", assertHealthRelease: approved }).env.EXPO_PUBLIC_BABY_RELEASE_AUDIENCE).toBe("public");
  });

  it.each([
    [{ channel: "beta" }, /Channel must be one of family, production, preview, development/],
    [{ channel: undefined }, /got nothing/],
    [{ channel: "toString" }, /Channel must be one of/],
    [{ channel: "family", message: " " }, /Give --message/],
    [{ channel: "family", dirty: " M app/settings.tsx\n" }, /uncommitted changes/],
    [{ channel: "family", onOriginMain: false }, /not on origin\/main/],
    [{ channel: "family", localAudience: "public" }, /EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=public is set here, but the family channel needs private-family/],
    [{ channel: "family", easAudience: "public" }, /EAS production environment sets EXPO_PUBLIC_BABY_RELEASE_AUDIENCE=public/],
    [{ channel: "production", localAudience: "private-family" }, /production channel needs public/],
    [{ channel: "family", easAudience: "***** (This is a sensitive env variable." }, /would override private-family/],
  ])("refuses %o", (overrides, reason) => {
    expect(() => planPublish({ ...ready, ...overrides })).toThrow(reason);
  });

  it("names every refusal at once", () => {
    const run = () => planPublish({ ...ready, channel: "production", dirty: "?? x", onOriginMain: false });
    expect(run).toThrow(/uncommitted[\s\S]*origin\/main[\s\S]*clinician review/);
  });

  it("allows an unmerged commit only when asked, and still checks everything else", () => {
    expect(planPublish({ ...ready, channel: "family", onOriginMain: false, allowUnmerged: true }).channel).toBe("family");
    expect(() => planPublish({ ...ready, channel: "family", onOriginMain: false, allowUnmerged: true, dirty: " M x" })).toThrow(/uncommitted/);
  });
});

describe("publish-update arguments and EAS environment", () => {
  it("parses the channel and flags", () => {
    expect(parseArgs(["family", "--message", "Fix", "--yes"])).toEqual({ channel: "family", message: "Fix", yes: true, allowUnmerged: false });
    expect(parseArgs(["preview", "--message=Fix", "--allow-unmerged"])).toMatchObject({ channel: "preview", message: "Fix", allowUnmerged: true, yes: false });
    expect(() => parseArgs(["family", "--rollout-percentage", "10"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["family", "production"])).toThrow(/Unexpected argument/);
  });

  it("reads the audience the EAS environment would inject", () => {
    expect(audienceFromEasEnv("EXPO_PUBLIC_APP_ENV=production\nEXPO_PUBLIC_API_URL=https://x\n")).toBeNull();
    expect(audienceFromEasEnv("\x1b[1mEXPO_PUBLIC_BABY_RELEASE_AUDIENCE\x1b[22m=public\n")).toBe("public");
  });
});
