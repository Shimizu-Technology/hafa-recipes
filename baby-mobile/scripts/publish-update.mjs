#!/usr/bin/env node
// The one way to publish a Baby over-the-air update. It refuses unless the tree is clean, HEAD is on origin/main, the
// health release gate passes, and the bundle's whole configuration is known: the channel's eas.json build env plus the
// EAS server variables `eas update --environment` will load. It publishes once and never retries.
//
//   node scripts/publish-update.mjs <family|production|preview|development> --message "<what changed>" [--yes] [--allow-unmerged] [--dry-run]
//
// Why so strict: a bundle with the wrong sign-in or API configuration doesn't crash. app/_layout.tsx shows a notice
// screen instead, so expo-updates never rolls it back, and the phone is locked out of its offline logs and Help until a
// fixed update arrives. `eas update` doesn't read eas.json's build env, and it inherits this shell's env, so this script
// builds the child env itself: this shell minus every EXPO_PUBLIC_* key, plus exactly the channel's eas.json profile env.
//
// The audience is also part of the runtime fingerprint (app.config.ts puts it in `extra`), so an update bundled for one
// audience never matches a binary built for the other, whichever channel it lands on.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const AUDIENCE = "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE";
const APP_ENV = "EXPO_PUBLIC_APP_ENV";
/** The bundle can't sign in or reach the API without these, and only the EAS server environment provides them. */
export const REQUIRED_SERVER_KEYS = Object.freeze(["EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", "EXPO_PUBLIC_CLERK_ENVIRONMENT"]);

/** Each channel takes updates only for the builds that listen to it (eas.json), so it fixes the audience and EAS environment. */
export const CHANNELS = Object.freeze({
  family: { audience: "private-family", environment: "production" },
  production: { audience: "public", environment: "production" },
  preview: { audience: "private-family", environment: "preview" },
  development: { audience: "private-family", environment: "development" },
});

/** The channel's target, or a refusal. `Object.hasOwn` keeps names like `toString` from resolving to the prototype. */
export function channelTarget(channel) {
  if (typeof channel === "string" && Object.hasOwn(CHANNELS, channel)) return CHANNELS[channel];
  throw new Error(`Channel must be one of ${Object.keys(CHANNELS).join(", ")}; got ${channel ?? "nothing"}.`);
}

export function parseArgs(argv) {
  const out = { channel: undefined, message: undefined, yes: false, allowUnmerged: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes") out.yes = true;
    else if (a === "--allow-unmerged") out.allowUnmerged = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--message" || a === "-m") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) throw new Error(`${a} needs a value. Use --message="<what changed>".`);
      out.message = value;
    } else if (a.startsWith("--message=")) out.message = a.slice("--message=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown option ${a}.`);
    else if (out.channel === undefined) out.channel = a;
    else throw new Error(`Unexpected argument ${a}.`);
  }
  return out;
}

/** The build profile's `env` with `extends` resolved, parent first, so `family` gets production's values plus its own. */
export function profileEnv(easJson, profile, seen = new Set()) {
  if (!easJson.build || !Object.hasOwn(easJson.build, profile)) throw new Error(`eas.json has no build profile ${profile}.`);
  if (seen.has(profile)) throw new Error(`eas.json build profile ${profile} extends itself.`);
  seen.add(profile);
  const build = easJson.build[profile];
  const parent = build.extends === undefined ? {} : profileEnv(easJson, build.extends, seen);
  return { ...parent, ...build.env };
}

/** This shell's env without any EXPO_PUBLIC_* key, then exactly the profile env: nothing local can leak into the bundle. */
export function childEnv(processEnv, profile) {
  const base = Object.fromEntries(Object.entries(processEnv).filter(([key]) => !key.startsWith("EXPO_PUBLIC_")));
  // eas update sets this too when it loads the server env; the fingerprint and config here must see what it sees.
  return { ...base, EXPO_NO_DOTENV: "1", ...profile };
}

/**
 * Parses `eas env:list <env> --format short`. Values are kept only to check them and are never printed. Hidden values
 * come back as asterisks with a note that names their visibility: sensitive values still load into `eas update`;
 * secret and file values don't.
 */
export function parseEasEnvList(output) {
  const vars = new Map();
  for (const raw of output.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    const line = raw.trim();
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const [, name, rest] = match;
    let visibility = "plaintext";
    if (rest.startsWith("*****")) {
      if (/This is a sensitive env variable/.test(rest)) visibility = "sensitive";
      else if (/This is a secret env variable/.test(rest)) visibility = "secret";
      else if (/This is a file env variable/.test(rest)) visibility = "file";
      else visibility = "hidden";
    }
    vars.set(name, visibility === "plaintext" ? { visibility, value: rest } : { visibility, value: null });
  }
  return vars;
}

function isLocalHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0" || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/**
 * Checks the EAS server variables `eas update --environment <environment>` will load over the child env. Returns the
 * refusals and a by-name report; neither ever contains a value.
 */
export function checkServerEnv({ environment, serverEnv, profile }) {
  const refusals = [];
  const report = [];
  const missing = [];
  for (const key of REQUIRED_SERVER_KEYS) {
    const entry = serverEnv.get(key);
    if (!entry) {
      missing.push(key);
      report.push(`${key}: missing`);
    } else if (entry.visibility === "plaintext" || entry.visibility === "sensitive") {
      report.push(`${key}: present (${entry.visibility})`);
    } else {
      report.push(`${key}: present but not loadable (${entry.visibility})`);
      refusals.push(`EAS ${environment} has ${key} with ${entry.visibility} visibility, which eas update can't load. Make it plain text or sensitive.`);
    }
  }
  if (missing.length) refusals.push(`Configure the EAS ${environment} variables first. Missing: ${missing.join(", ")}.`);
  if (environment === "production") {
    const clerkEnv = serverEnv.get("EXPO_PUBLIC_CLERK_ENVIRONMENT");
    if (clerkEnv?.visibility === "plaintext" && clerkEnv.value !== "production") refusals.push(`EAS production's EXPO_PUBLIC_CLERK_ENVIRONMENT isn't "production".`);
    const clerkKey = serverEnv.get("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY");
    if (clerkKey?.visibility === "plaintext" && !clerkKey.value.startsWith("pk_live_")) refusals.push("EAS production's EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY isn't a live (pk_live_) key.");
    const apiBase = serverEnv.get("EXPO_PUBLIC_API_BASE_URL");
    if (apiBase?.visibility === "plaintext") {
      let url = null;
      try {
        url = new URL(apiBase.value);
      } catch {
        // Refused below.
      }
      if (url?.protocol !== "https:" || isLocalHost(url.hostname)) refusals.push("EAS production's EXPO_PUBLIC_API_BASE_URL isn't an https address on a public host.");
    }
  }
  // EAS server values override the child env during eas update, so a profile key EAS also defines must agree with it.
  for (const [key, expected] of Object.entries(profile)) {
    const entry = serverEnv.get(key);
    if (entry === undefined) continue;
    if (entry.visibility !== "plaintext") refusals.push(`EAS ${environment} defines ${key} (${entry.visibility}), which would override eas.json's ${key} and can't be compared. Delete it from EAS.`);
    else if (entry.value !== expected) refusals.push(`EAS ${environment} defines ${key} with a value that differs from eas.json's, and EAS would win. Delete it from EAS.`);
  }
  return { refusals, report };
}

/**
 * Decides whether a publish may go ahead. Every refusal is collected, so one run names them all.
 * `dirty` is `git status --porcelain`; `serverEnv` is `parseEasEnvList` of the target EAS environment.
 */
export function planPublish({ channel, message, allowUnmerged = false, dirty, onOriginMain, processEnv, easJson, serverEnv, assertHealthRelease }) {
  const { audience, environment } = channelTarget(channel);
  const profile = profileEnv(easJson, channel);
  const localAudience = processEnv[AUDIENCE];
  const refusals = [];
  if (!message?.trim()) refusals.push("Give --message describing the reviewed change.");
  if (dirty.trim()) refusals.push("The working tree has uncommitted changes. Publish only committed, reviewed code.");
  if (!onOriginMain && !allowUnmerged) refusals.push("HEAD is not on origin/main. Merge first, or pass --allow-unmerged deliberately.");
  if (localAudience !== undefined && localAudience !== audience) refusals.push(`${AUDIENCE}=${localAudience} is set here, but the ${channel} channel needs ${audience}.`);
  if (profile[AUDIENCE] !== audience) refusals.push(`eas.json's ${channel} profile bundles ${AUDIENCE}=${profile[AUDIENCE]}, but the ${channel} channel needs ${audience}.`);
  if (profile[APP_ENV] === undefined) refusals.push(`eas.json's ${channel} profile doesn't set ${APP_ENV}.`);
  const server = checkServerEnv({ environment, serverEnv, profile });
  refusals.push(...server.refusals);
  try {
    assertHealthRelease(audience);
  } catch (error) {
    refusals.push(error.message);
  }
  if (refusals.length) throw new Error(`Refusing to publish to ${channel}:\n- ${refusals.join("\n- ")}\nEAS ${environment} keys:\n  ${server.report.join("\n  ")}`);
  return {
    channel,
    audience,
    environment,
    profileKeys: Object.keys(profile),
    serverReport: server.report,
    env: childEnv(processEnv, profile),
    // iOS is the only platform Baby ships. One invocation, never looped. The message is one argument, so it can't be read as a flag.
    easArgs: ["update", "--channel", channel, "--environment", environment, "--platform", "ios", `--message=${message.trim()}`, "--non-interactive"],
  };
}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error?.message}):\n${(r.stderr || r.stdout || r.error?.message || "").trim()}`);
  return r.stdout;
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const eas = process.env.EAS_BIN || "eas";
  const args = parseArgs(process.argv.slice(2));
  const target = channelTarget(args.channel);
  const { assertHealthRelease } = createRequire(import.meta.url)("../lib/health-release.cjs");
  // Before any eas call: app.config.ts runs the same gate, and production stays closed until both records exist.
  assertHealthRelease(target.audience);
  const easJson = JSON.parse(readFileSync(resolve(root, "eas.json"), "utf8"));
  run("git", ["fetch", "--quiet", "origin", "main"], { cwd: root });
  const onOriginMain = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: root }).status === 0;
  // Read-only, and evaluated with the channel's own env so app.config.ts gets the right audience. If it fails, nothing is published.
  const listEnv = childEnv(process.env, profileEnv(easJson, args.channel));
  const listed = run(eas, ["env:list", target.environment, "--format", "short"], { cwd: root, env: listEnv });
  const plan = planPublish({
    ...args,
    dirty: run("git", ["status", "--porcelain"], { cwd: root }),
    onOriginMain,
    processEnv: process.env,
    easJson,
    serverEnv: parseEasEnvList(listed),
    assertHealthRelease,
  });
  const fingerprint = JSON.parse(run("npx", ["expo-updates", "fingerprint:generate", "--platform", "ios"], { cwd: root, env: plan.env })).hash;
  const head = run("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).trim();
  console.log(
    [
      `Channel ${plan.channel} · audience ${plan.audience} · EAS environment ${plan.environment}`,
      `Commit ${head} · runtime fingerprint ${fingerprint}`,
      `From eas.json ${plan.channel}: ${plan.profileKeys.join(", ")}`,
      `From EAS ${plan.environment}:\n  ${plan.serverReport.join("\n  ")}`,
      `Only ${plan.channel} builds with this exact fingerprint will take the update.`,
    ].join("\n"),
  );
  if (args.dryRun) {
    console.log("Dry run: nothing was published.");
    return;
  }
  if (!args.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try {
      answer = await rl.question(`Type "${plan.channel}" to publish once: `);
    } finally {
      rl.close();
    }
    if (answer.trim() !== plan.channel) throw new Error("Not confirmed. Nothing was published.");
  }
  const r = spawnSync(eas, plan.easArgs, { cwd: root, env: plan.env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`eas update exited ${r.status ?? r.signal ?? r.error?.message}. Not retried: check the EAS dashboard before running again.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
