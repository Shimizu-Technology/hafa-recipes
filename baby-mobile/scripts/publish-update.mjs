#!/usr/bin/env node
// The one way to publish a Baby over-the-air update. It refuses unless the tree is clean, HEAD is on origin/main, the
// health release gate passes, and the bundle's whole configuration is known: the channel's eas.json build env plus the
// EAS server variables `eas update --environment` will load. It publishes once and never retries. --allow-unmerged
// can't be combined with --yes.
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
import { isIP } from "node:net";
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

// ===== EAS environment preflight =======================================================================================
// Self-contained (no imports, no module state); it follows the same rules as workouts-mobile's preflightEnv block.
// Facts it relies on (eas-cli 19.1 and 28.5):
// - `eas update --environment <env>` loads the project's variables for <env> with Plain text (PUBLIC) and Sensitive
//   values, drops Secret ones and empty values, never loads file contents, and merges them OVER the env this script
//   passes in (the eas.json profile env).
// - `eas env:list <env> --format long --scope project` prints an `Environment: <env>` header, then either "No variables
//   found for this environment." or "Variables for this project:" and one block per variable (ID, Name, Value, Scope,
//   Visibility, Environments, type, Created at, Updated at; labels padded to one column) split by a `———` line.
//   Plain text values are shown as is and an empty one as `*****`; Sensitive, Secret and file values are masked.
// The output holds plain-text values. It is parsed in memory and never printed, and no value goes into a report line or
// an error message.

const ENV_LIST_FIELDS = ["ID", "Name", "Value", "Scope", "Visibility", "Environments", "type", "Created at", "Updated at"];
const ENV_LIST_REQUIRED_FIELDS = ["Name", "Value", "Visibility", "Environments", "type"];
const ENV_VISIBILITIES = ["PUBLIC", "SENSITIVE", "SECRET"];
const ENV_TYPES = ["string", "file"];
const VISIBILITY_LABEL = { PUBLIC: "plain text", SENSITIVE: "sensitive", SECRET: "secret" };

/** One `--format long` block as { Name, Value, ... }, or null if any line isn't a known field or a required one is missing. */
function parseEnvListBlock(lines) {
  const labels = lines.map((line) => ENV_LIST_FIELDS.find((label) => line.startsWith(`${label}  `) || line.trimEnd() === label));
  if (!lines.length || labels.some((label) => !label)) return null;
  const width = Math.max(...labels.map((label) => label.length)) + 2;
  const fields = {};
  for (const [i, line] of lines.entries()) {
    const padded = line.padEnd(width);
    if (padded.slice(labels[i].length, width).trim() !== "" || Object.hasOwn(fields, labels[i])) return null;
    fields[labels[i]] = padded.slice(width);
  }
  return ENV_LIST_REQUIRED_FIELDS.every((label) => Object.hasOwn(fields, label)) ? fields : null;
}

/**
 * Parses `eas env:list <environment> --format long --scope project`, reading only the `Environment: <environment>`
 * section. Returns a Map of name to { usable, visibility, type, reason?, value? }; `value` is kept, in memory only, for
 * usable plain-text variables so their values can be checked. Returns null when the output can't be read with
 * certainty (no or repeated target header, an unknown line, an unknown visibility or type, a block for another
 * environment): the caller must treat that as "the check couldn't run". The only empty state is the explicit
 * "No variables found for this environment."
 */
export function parseEasEnvList(output, environment) {
  const lines = String(output ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
  const headers = lines.flatMap((line, i) => (line.startsWith("Environment: ") ? [i] : []));
  const own = headers.filter((i) => lines[i].trimEnd() === `Environment: ${environment}`);
  if (own.length !== 1) return null;
  const end = headers.find((i) => i > own[0]) ?? lines.length;
  const body = lines.slice(own[0] + 1, end).filter((line) => line.trim() !== "");
  if (body.length === 1 && body[0].trimEnd() === "No variables found for this environment.") return new Map();
  if (body.length < 2 || body[0].trimEnd() !== "Variables for this project:") return null;
  const blocks = [[]];
  for (const line of body.slice(1)) {
    if (/^—+$/.test(line.trim())) blocks.push([]);
    else blocks[blocks.length - 1].push(line);
  }
  const vars = new Map();
  for (const block of blocks) {
    const fields = parseEnvListBlock(block);
    if (!fields || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fields.Name)) return null;
    if (!ENV_VISIBILITIES.includes(fields.Visibility) || !ENV_TYPES.includes(fields.type)) return null;
    if (!fields.Environments.split(",").map((name) => name.trim()).includes(environment)) return null;
    if (vars.has(fields.Name)) vars.set(fields.Name, { usable: false, visibility: fields.Visibility, type: fields.type, reason: "is listed more than once" });
    else vars.set(fields.Name, classifyEnvVariable(fields));
  }
  return vars;
}

function classifyEnvVariable({ Value: value, Visibility: visibility, type }) {
  const entry = { usable: false, visibility, type };
  if (type !== "string") return { ...entry, reason: "is a file variable, which eas update never loads" };
  if (visibility === "SECRET") return { ...entry, reason: "is secret, which eas update can't read. Make it plain text or sensitive" };
  if (visibility === "SENSITIVE") return { ...entry, usable: true };
  // A plain-text value is shown as is; an empty one is shown as *****, and eas update drops it.
  if (value.trim() === "" || value.trim() === "*****") return { ...entry, reason: "is empty, which eas update drops" };
  return { ...entry, usable: true, value };
}

/** True for loopback, unspecified, private, link-local and .local hosts, IPv4-mapped IPv6 included. */
export function isLocalHost(hostname) {
  let host = String(hostname).replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  const mapped = /^(?:0{0,4}:)+ffff:(.+)$/.exec(host);
  if (mapped) {
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped[1]);
    host = hex ? [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join(".") : mapped[1];
  }
  if (host === "" || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::" || host === "::1" || /^fe[89ab][0-9a-f]?:/.test(host)) return true;
  return /^(0|10|127)\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/**
 * True for an https: URL on a public DNS name. Any IP literal is refused outright, as are single-label hosts and
 * local-only suffixes (and anything `isLocalHost` calls local). The production API is always a DNS name.
 */
export function isPublicHttpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (url.protocol !== "https:" || host === "" || isIP(host) || !host.includes(".") || isLocalHost(url.hostname)) return false;
  return !["localhost", "local", "localdomain", "internal", "lan", "home.arpa"].some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/** The production value rules, checked in memory on plain-text values only. Sensitive values are masked, so not checked. */
export const PRODUCTION_VALUE_CHECKS = Object.freeze({
  EXPO_PUBLIC_CLERK_ENVIRONMENT: { passes: (value) => value === "production", refusal: 'isn\'t "production"' },
  // The raw value reaches the bundle as is, so a stray space fails rather than being trimmed away.
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: { passes: (value) => /^pk_live_\S+$/.test(value), refusal: "isn't a live (pk_live_) key" },
  EXPO_PUBLIC_API_BASE_URL: {
    passes: (value) => value === value.trim() && isPublicHttpsUrl(value),
    refusal: "isn't an https address on a public DNS name",
  },
});

/**
 * Checks the EAS server variables `eas update --environment <environment>` will load over the child env. `serverEnv`
 * is `parseEasEnvList` output, or null when the list couldn't be run or read (`unreadable` says why, without values).
 * Returns the refusals and a by-name report; neither ever contains a value.
 */
export function checkServerEnv({ environment, serverEnv, profile, required, unreadable }) {
  if (!(serverEnv instanceof Map)) {
    const why = unreadable ?? "eas env:list output wasn't recognized";
    return {
      refusals: [`The EAS ${environment} check couldn't run (${why}). Check eas login, the network and eas-cli 19.1 or newer, then run it again. Nothing was published.`],
      report: ["not checked"],
    };
  }
  const refusals = [];
  const report = [];
  const missing = [];
  const checks = environment === "production" ? PRODUCTION_VALUE_CHECKS : {};
  for (const key of required) {
    const entry = serverEnv.get(key);
    if (!entry) {
      missing.push(key);
      report.push(`${key}: missing`);
      continue;
    }
    const label = VISIBILITY_LABEL[entry.visibility];
    if (!entry.usable) {
      report.push(`${key}: not usable (${entry.reason})`);
      refusals.push(`EAS ${environment}'s ${key} ${entry.reason}.`);
    } else if (!Object.hasOwn(checks, key)) {
      report.push(`${key}: present (${label})`);
    } else if (entry.visibility !== "PUBLIC") {
      report.push(`${key}: present (${label}, value not checked)`);
    } else {
      let passes = false;
      try {
        passes = checks[key].passes(entry.value) === true;
      } catch {
        passes = false;
      }
      report.push(`${key}: present (${label}, ${passes ? `passes the ${environment} checks` : `fails the ${environment} checks`})`);
      if (!passes) refusals.push(`EAS ${environment}'s ${key} ${checks[key].refusal}.`);
    }
  }
  if (missing.length) refusals.push(`Configure the EAS ${environment} variables first. Missing: ${missing.join(", ")}.`);
  // EAS server values override the child env during eas update, so a profile key EAS also defines must be a plain-text
  // string with exactly the profile's value. Anything else can't be confirmed and refuses.
  for (const [key, expected] of Object.entries(profile)) {
    const entry = serverEnv.get(key);
    if (entry === undefined) continue;
    const same = entry.usable && entry.type === "string" && entry.visibility === "PUBLIC" && entry.value === String(expected);
    report.push(`${key}: also on EAS, ${same ? "same as eas.json" : "can't be confirmed to match eas.json"}`);
    if (!same) refusals.push(`EAS ${environment} defines ${key}, which would override eas.json's ${key}, and it isn't a plain-text value equal to eas.json's. Delete it from EAS or make it match.`);
  }
  return { refusals, report };
}
// ===== end EAS environment preflight ===================================================================================

/**
 * The argument checks that need nothing else, run before any git or eas call. `--allow-unmerged` publishes code nobody
 * merged, so it always needs the typed confirmation: it can't be combined with --yes (with --dry-run it can).
 */
export function checkArgs({ channel, message, yes = false, allowUnmerged = false }) {
  const refusals = [];
  try {
    channelTarget(channel);
  } catch (error) {
    refusals.push(error.message);
  }
  if (!message?.trim()) refusals.push("Give --message describing the reviewed change.");
  if (allowUnmerged && yes) refusals.push("--allow-unmerged can't be combined with --yes: publishing unmerged code needs the typed confirmation.");
  return refusals;
}

/**
 * Decides whether a publish may go ahead. Every refusal is collected, so one run names them all.
 * `dirty` is `git status --porcelain`; `envList` is what the read-only `eas env:list <environment> --format long
 * --scope project` gave: `{ stdout }`, or `{ error }` (value-free) when it couldn't run.
 */
export function planPublish({ channel, message, yes = false, allowUnmerged = false, dirty, onOriginMain, processEnv, easJson, envList, assertHealthRelease }) {
  const { audience, environment } = channelTarget(channel);
  const profile = profileEnv(easJson, channel);
  const localAudience = processEnv[AUDIENCE];
  const refusals = checkArgs({ channel, message, yes, allowUnmerged });
  if (dirty.trim()) refusals.push("The working tree has uncommitted changes. Publish only committed, reviewed code.");
  if (!onOriginMain && !allowUnmerged) refusals.push("HEAD is not on origin/main. Merge first, or pass --allow-unmerged deliberately.");
  if (localAudience !== undefined && localAudience !== audience) refusals.push(`${AUDIENCE}=${localAudience} is set here, but the ${channel} channel needs ${audience}.`);
  if (profile[AUDIENCE] !== audience) refusals.push(`eas.json's ${channel} profile bundles ${AUDIENCE}=${profile[AUDIENCE]}, but the ${channel} channel needs ${audience}.`);
  if (typeof profile[APP_ENV] !== "string" || !profile[APP_ENV].trim()) refusals.push(`eas.json's ${channel} profile doesn't set ${APP_ENV}.`);
  const unreadable = envList?.error ?? (typeof envList?.stdout === "string" ? undefined : "eas env:list gave no output");
  const serverEnv = unreadable === undefined ? parseEasEnvList(envList.stdout, environment) : null;
  const server = checkServerEnv({ environment, serverEnv, profile, required: REQUIRED_SERVER_KEYS, unreadable });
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

/**
 * Runs the read-only `eas env:list <environment> --format long --scope project`. Its output holds plain-text values,
 * so it's returned for parsing and never printed: a failure reports only the exit status or signal.
 */
export function listServerEnv(eas, environment, options, spawn = spawnSync) {
  const r = spawn(eas, ["env:list", environment, "--format", "long", "--scope", "project"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
  const note = "its output isn't shown because it can hold values; run it by hand to see why";
  if (r.error) return { error: `could not run eas (${r.error.code ?? "unknown error"}); ${note}` };
  if (r.status !== 0) return { error: `eas env:list ${r.status === null ? `was stopped by ${r.signal ?? "a signal"}` : `exited with status ${r.status}`}; ${note}` };
  return { stdout: r.stdout };
}

// For git and npx only. Stdout is never put in an error.
function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error?.message}):\n${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout;
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const eas = process.env.EAS_BIN || "eas";
  const args = parseArgs(process.argv.slice(2));
  const argRefusals = checkArgs(args);
  if (argRefusals.length) throw new Error(`Refusing to publish:\n- ${argRefusals.join("\n- ")}`);
  const target = channelTarget(args.channel);
  const { assertHealthRelease } = createRequire(import.meta.url)("../lib/health-release.cjs");
  // Before any eas call: app.config.ts runs the same gate, and production stays closed until both records exist.
  assertHealthRelease(target.audience);
  const easJson = JSON.parse(readFileSync(resolve(root, "eas.json"), "utf8"));
  run("git", ["fetch", "--quiet", "origin", "main"], { cwd: root });
  const onOriginMain = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: root }).status === 0;
  // Read-only, and evaluated with the channel's own env so app.config.ts gets the right audience. If it fails, nothing is published.
  const listEnv = childEnv(process.env, profileEnv(easJson, args.channel));
  const envList = listServerEnv(eas, target.environment, { cwd: root, env: listEnv });
  const plan = planPublish({
    ...args,
    dirty: run("git", ["status", "--porcelain"], { cwd: root }),
    onOriginMain,
    processEnv: process.env,
    easJson,
    envList,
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
    // Typed by a person at a terminal: piped input never stands in for the confirmation.
    if (!process.stdin.isTTY) {
      throw new Error(args.allowUnmerged
        ? "No terminal to confirm in. A publish with --allow-unmerged always needs the channel name typed at a terminal."
        : "No terminal to confirm in. Run it at a terminal, or pass --yes for merged code.");
    }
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
