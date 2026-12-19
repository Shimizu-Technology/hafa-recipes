#!/usr/bin/env node
// Guarded EAS Update publish for Håfa Workouts. One run publishes at most once:
// no loops, no retries. See "Over-the-air updates" in docs/hafa-workouts/ROADMAP.md.
//   npm run publish:update -- --channel preview --message "Fix rest timer label"
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// Channels match the eas.json build profiles, and each uses the EAS environment of the same name.
export const CHANNELS = ["development", "preview", "production"];
const PLATFORMS = ["ios", "android", "all"];
const USAGE = "Usage: publish-update --channel <development|preview|production> [--message <text>] [--platform ios|android|all] [--yes] [--allow-off-main] [--skip-env-check] [--dry-run]";

// Public keys lib/config.ts reads; EXPO_PUBLIC_APP_ENV comes from the eas.json profile instead.
export const REQUIRED_SERVER_KEYS = [
  "EXPO_PUBLIC_API_BASE_URL",
  "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "EXPO_PUBLIC_CLERK_ENVIRONMENT",
];
// Read elsewhere with a fallback, so they're reported but never block a publish:
// without the website URL, share links stay hafaworkouts:// links (app/share.tsx,
// app/sharing-links.tsx, app/+native-intent.tsx); unset playback mode means embedded.
export const OPTIONAL_SERVER_KEYS = ["EXPO_PUBLIC_WORKOUTS_WEBSITE_URL", "EXPO_PUBLIC_SOURCE_PLAYBACK_MODE"];

export function parseArgs(argv) {
  const options = { channel: undefined, message: undefined, platform: "all", yes: false, allowOffMain: false, skipEnvCheck: false, dryRun: false };
  const flags = { "--yes": "yes", "--allow-off-main": "allowOffMain", "--skip-env-check": "skipEnvCheck", "--dry-run": "dryRun" };
  const values = { "--channel": "channel", "--message": "message", "--platform": "platform" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (flags[arg]) options[flags[arg]] = true;
    else if (values[arg]) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value. ${USAGE}`);
      options[values[arg]] = value;
      i += 1;
    } else throw new Error(`Unknown argument "${arg}". ${USAGE}`);
  }
  if (!CHANNELS.includes(options.channel)) throw new Error(`--channel must be one of ${CHANNELS.join(", ")}. ${USAGE}`);
  if (!PLATFORMS.includes(options.platform)) throw new Error(`--platform must be one of ${PLATFORMS.join(", ")}.`);
  if (options.message !== undefined && !options.message.trim()) throw new Error("--message cannot be empty.");
  // A skipped env check must always be confirmed by typing the channel name.
  if (options.skipEnvCheck && options.yes) throw new Error("--skip-env-check can't be combined with --yes: a publish without the env check needs the typed confirmation.");
  return { ...options, environment: options.channel };
}

// Returns the reasons to refuse; an empty list means the publish may proceed.
export function guardProblems({ porcelain, head, originMain, allowOffMain }) {
  const problems = [];
  if (porcelain.trim()) problems.push("The working tree has uncommitted or untracked changes. Commit or remove them first.");
  if (!allowOffMain && head !== originMain) {
    problems.push(`HEAD (${head.slice(0, 9)}) is not origin/main (${originMain.slice(0, 9)}). Publish only merged, reviewed code, or pass --allow-off-main.`);
  }
  return problems;
}

// `eas update` never reads build.<profile>.env from eas.json, so the script supplies it.
// Exactly one build profile may use the channel, and its EAS environment must match.
export function profileForChannel(easJson, channel) {
  const matches = Object.entries(easJson?.build ?? {}).filter(([, profile]) => profile?.channel === channel);
  if (matches.length !== 1) {
    const found = matches.length ? `${matches.length} build profiles (${matches.map(([name]) => name).join(", ")})` : "no build profile";
    throw new Error(`Refusing to publish: ${found} in eas.json use channel "${channel}". Exactly one must.`);
  }
  const [name, profile] = matches[0];
  if (profile.extends) throw new Error(`Refusing to publish: build profile "${name}" uses "extends", which this script does not resolve.`);
  if (profile.environment !== channel) {
    throw new Error(`Refusing to publish: build profile "${name}" uses EAS environment "${profile.environment}", not "${channel}".`);
  }
  return { name, env: { ...(profile.env ?? {}) } };
}

// The env for the eas child: the operator's shell minus every EXPO_PUBLIC_* key (a stray
// export must never reach a published bundle), plus exactly the profile's eas.json env.
// EAS server variables for --environment are loaded by eas itself and override these, so
// preflightEnv refuses when one of the profile's keys is also set on EAS with another value.
export function publishEnv(parentEnv, profileEnv) {
  const env = {};
  for (const [key, value] of Object.entries(parentEnv)) if (!key.startsWith("EXPO_PUBLIC_")) env[key] = value;
  return { ...env, ...profileEnv };
}

// Value rules per EAS environment, checked in memory on Plain text values only (Sensitive
// values are masked in eas env:list, so they are reported as not checked). Never logged.
export const VALUE_CHECKS = {
  production: {
    EXPO_PUBLIC_CLERK_ENVIRONMENT: value => value === "production",
    // The raw value reaches the bundle as is, so a stray space fails rather than being trimmed away.
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: value => /^pk_live_\S+$/.test(value),
    EXPO_PUBLIC_API_BASE_URL: value => value === value.trim() && isPublicHttpsUrl(value),
  },
};

// ===== EAS environment preflight =====================================================
// Self-contained (no imports, no module state) so baby-mobile can copy this block as is.
// Facts it relies on, from eas-cli 28.5:
// - `eas update --environment <e>` loads the project's variables for <e> with Plain text
//   (PUBLIC) and Sensitive values, drops Secret ones and empty values, never loads file
//   contents, and merges them OVER the env this script passes in (eas.json profile env).
// - `eas env:list --environment <e> --format long` prints one block per variable with
//   Name, Value, Scope, Visibility, Environments and type fields. Plain text values are
//   shown; Sensitive, Secret and file values are masked; an empty value shows as *****.
// The output holds plain-text values: it is parsed in memory and never printed, and no
// value ever goes into a log line or an error message.

const ENV_LIST_FIELDS = ["ID", "Name", "Value", "Scope", "Visibility", "Environments", "type", "Created at", "Updated at"];
const ENV_LIST_REQUIRED_FIELDS = ["Name", "Value", "Visibility", "Environments", "type"];
const VISIBILITY_LABEL = { PUBLIC: "Plain text", SENSITIVE: "Sensitive", SECRET: "Secret" };

// True for an https: URL on a public DNS name. Any IP literal is refused outright (loopback,
// unspecified, IPv4-mapped, link-local and private ranges all hide in IP forms), as are
// single-label hosts and local-only suffixes. The production API is always a DNS name.
export function isPublicHttpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (url.protocol !== "https:" || host === "" || isIP(host) || !host.includes(".")) return false;
  return !["localhost", "local", "localdomain", "internal", "lan", "home.arpa"].some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

// One `--format long` block -> { Name, Value, ... }, or null if any line is not a known field.
function parseEnvListBlock(lines) {
  const labels = lines.map(line => ENV_LIST_FIELDS.find(label => line.startsWith(`${label}  `) || line === label));
  if (labels.some(label => !label)) return null;
  const width = Math.max(...labels.map(label => label.length)) + 2;
  const fields = Object.create(null);
  for (const [i, line] of lines.entries()) {
    const padded = line.padEnd(width);
    if (padded.slice(labels[i].length, width).trim() !== "" || labels[i] in fields) return null;
    fields[labels[i]] = padded.slice(width);
  }
  return ENV_LIST_REQUIRED_FIELDS.every(label => label in fields) ? fields : null;
}

// Parses `eas env:list --environment <e> --format long` output, reading only the section for
// <e>. Returns { NAME: { usable, visibility, type, reason?, value? } }, where value is kept
// (in memory only) for usable Plain text variables. Returns null when the output can't be
// parsed confidently, which the caller must treat as "the check did not run".
export function parseEnvList(output, environment) {
  // Values keep their trailing spaces; only header lines are trimmed.
  const lines = String(output).replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
  const headers = lines.flatMap((line, i) => (line.startsWith("Environment: ") ? [i] : []));
  const own = headers.filter(i => lines[i].trimEnd() === `Environment: ${environment}`);
  if (own.length !== 1) return null;
  const end = headers.find(i => i > own[0]) ?? lines.length;
  const body = lines.slice(own[0] + 1, end).filter(line => line.trim() !== "");
  if (body.length === 1 && body[0].trimEnd() === "No variables found for this environment.") return {};
  if (body.length < 2 || body[0].trimEnd() !== "Variables for this project:") return null;

  const blocks = [[]];
  for (const line of body.slice(1)) {
    if (/^—+$/.test(line.trim())) blocks.push([]);
    else blocks[blocks.length - 1].push(line);
  }
  const variables = Object.create(null);
  for (const block of blocks) {
    const fields = parseEnvListBlock(block);
    if (!fields || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fields.Name)) return null;
    if (!fields.Environments.split(",").map(name => name.trim()).includes(environment)) return null;
    const name = fields.Name;
    if (name in variables) {
      variables[name] = { usable: false, visibility: "?", type: "?", reason: "is listed more than once" };
      continue;
    }
    variables[name] = classifyEnvVariable(fields);
  }
  return variables;
}

function classifyEnvVariable({ Value: value, Visibility: visibility, type }) {
  const entry = { usable: false, visibility, type };
  if (type === "file") return { ...entry, reason: "is a file variable (eas update never loads file contents)" };
  if (type !== "string") return { ...entry, reason: "has an unknown type" };
  if (visibility === "SECRET") return { ...entry, reason: "is Secret (eas update can't read it; make it Plain text or Sensitive)" };
  if (visibility === "SENSITIVE") return { ...entry, usable: true };
  if (visibility !== "PUBLIC") return { ...entry, reason: "has an unknown visibility" };
  // A Plain text value is shown as is; an empty one is shown as *****, and eas update drops it.
  if (value.trim() === "" || value.startsWith("*****")) return { ...entry, reason: "is empty (eas update drops empty values)" };
  return { ...entry, usable: true, value };
}

// Decides whether a publish may go ahead. `listEnv(environment)` runs the read-only
// `eas env:list --environment <e> --format long` and returns { stdout } or { error }
// (error text must not contain values). Throws with key names only, or returns { ran }.
// - If the list fails or can't be parsed: refuse, unless skipEnvCheck (then nothing is checked).
// - If it parsed: every required key must be usable, each Plain text value must pass the
//   environment's checks, and every key the eas.json profile sets must be absent from EAS
//   or equal in Plain text (an EAS value would override it). skipEnvCheck never overrides these.
export function preflightEnv({ environment, profileName, profileEnv, skipEnvCheck, required, optional = [], valueChecks = {} }, listEnv, log = console.log) {
  let result;
  try {
    result = listEnv(environment) ?? {};
  } catch {
    result = { error: "eas env:list could not run" };
  }
  const variables = result.error ? null : parseEnvList(result.stdout ?? "", environment);
  if (!variables) {
    const why = result.error ?? "eas env:list output was not recognized";
    if (!skipEnvCheck) {
      throw new Error(`Refusing to publish: the EAS environment check could not run (${why}). Check eas login and network, or pass --skip-env-check after confirming ${required.join(", ")} on EAS by hand.`);
    }
    log(`Env check:   NOT RUN (${why}); continuing because of --skip-env-check.`);
    return { ran: false };
  }

  const problems = [];
  const checks = valueChecks[environment] ?? {};
  const describe = key => {
    const entry = variables[key];
    const label = VISIBILITY_LABEL[entry.visibility] ?? entry.visibility;
    if (!entry.usable) return { ok: false, text: `${key} ${entry.reason}` };
    if (!checks[key]) return { ok: true, text: `${key} (${label})` };
    if (entry.visibility !== "PUBLIC") return { ok: true, text: `${key} (${label}: value not checked)` };
    let passes = false;
    try {
      passes = checks[key](entry.value) === true;
    } catch {
      passes = false;
    }
    return passes ? { ok: true, text: `${key} (${label}: value passes ${environment} checks)` } : { ok: false, text: `${key} has a value that fails the ${environment} checks` };
  };

  log(`Env check:   EAS environment "${environment}" (names only)`);
  for (const key of required) {
    if (!(key in variables)) {
      log(`  MISSING  ${key}`);
      problems.push(`${key} is missing`);
      continue;
    }
    const { ok, text } = describe(key);
    log(`  ${ok ? "ok      " : "REFUSED "} ${text}`);
    if (!ok) problems.push(text);
  }
  for (const key of optional) {
    if (!(key in variables)) {
      log(`  absent   ${key} (optional: the app falls back without it)`);
      continue;
    }
    const { ok, text } = describe(key);
    log(`  ${ok ? "ok      " : "unused  "} ${text}${ok ? "" : " (optional: the app falls back without it)"}`);
  }
  for (const [key, expected] of Object.entries(profileEnv ?? {})) {
    if (!(key in variables)) continue;
    const entry = variables[key];
    const same = entry.usable && entry.visibility === "PUBLIC" && entry.value === String(expected);
    log(`  ${same ? "ok      " : "REFUSED "} ${key} is also set on EAS ${same ? `and matches eas.json "${profileName}"` : `and can't be confirmed to match eas.json "${profileName}"`}`);
    if (!same) problems.push(`${key} is also set on EAS "${environment}" and would override eas.json "${profileName}", but it isn't a Plain text variable with the same value. Delete it on EAS or make it match`);
  }
  if (problems.length) throw new Error(`Refusing to publish: the "${environment}" EAS environment is not ready:\n- ${problems.join("\n- ")}`);
  return { ran: true };
}
// ===== end EAS environment preflight ==================================================

export function easUpdateArgs({ channel, environment, message, platform }) {
  // --message=<text> is one argument, so a message that starts with "-" can't be read as a flag.
  return ["update", "--channel", channel, "--environment", environment, `--message=${message}`, "--platform", platform, "--non-interactive"];
}

// Requires the confirmation answer to repeat the channel name, so a stray Enter never publishes.
export function confirmed(answer, channel) {
  return answer.trim() === channel;
}

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: appRoot, encoding: "utf8" }).trim();

function fingerprint(platform, env) {
  const out = execFileSync("npx", ["expo-updates", "fingerprint:generate", "--platform", platform], { cwd: appRoot, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out).hash;
}

// Read-only. Output is captured and parsed, never printed: plain-text values are in it.
function listServerEnv(environment, env) {
  const result = spawnSync("eas", ["env:list", "--environment", environment, "--format", "long"], { cwd: appRoot, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error) return { error: `could not run eas (${result.error.code ?? "unknown error"})` };
  if (result.status !== 0) return { error: result.signal ? `eas env:list was stopped by ${result.signal}` : `eas env:list exited with status ${result.status}` };
  return { stdout: result.stdout };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  git("fetch", "origin", "main", "--quiet");
  const head = git("rev-parse", "HEAD");
  const problems = guardProblems({ porcelain: git("status", "--porcelain"), head, originMain: git("rev-parse", "origin/main"), allowOffMain: options.allowOffMain });
  if (problems.length) throw new Error(`Refusing to publish:\n- ${problems.join("\n- ")}`);

  const profile = profileForChannel(JSON.parse(readFileSync(new URL("../eas.json", import.meta.url), "utf8")), options.channel);
  const env = publishEnv(process.env, profile.env);
  const message = options.message ?? `${git("log", "-1", "--format=%s")} (${head.slice(0, 9)})`;
  const platforms = options.platform === "all" ? ["ios", "android"] : [options.platform];
  console.log(`Channel:     ${options.channel} (EAS environment ${options.environment})`);
  console.log(`Profile env: eas.json "${profile.name}" sets ${Object.keys(profile.env).join(", ") || "nothing"}; shell EXPO_PUBLIC_* keys are dropped`);
  preflightEnv({
    environment: options.environment,
    profileName: profile.name,
    profileEnv: profile.env,
    skipEnvCheck: options.skipEnvCheck,
    required: REQUIRED_SERVER_KEYS,
    optional: OPTIONAL_SERVER_KEYS,
    valueChecks: VALUE_CHECKS,
  }, environment => listServerEnv(environment, env));
  console.log(`Commit:      ${head}`);
  console.log(`Message:     ${message}`);
  for (const platform of platforms) console.log(`Fingerprint: ${platform} ${fingerprint(platform, env)}`);
  console.log("Only installed builds with the same fingerprint will receive this update.");
  const args = easUpdateArgs({ ...options, message });
  console.log(`Command:     eas ${args.join(" ")}`);
  if (options.dryRun) return console.log("Dry run: nothing was published.");

  if (!options.yes) {
    if (!process.stdin.isTTY) {
      throw new Error(options.skipEnvCheck
        ? "No terminal to confirm in. A publish with --skip-env-check always needs the typed channel name."
        : "No terminal to confirm in. Pass --yes to publish without a prompt.");
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try {
      answer = await prompt.question(`Type "${options.channel}" to publish this update: `);
    } finally {
      prompt.close();
    }
    if (!confirmed(answer, options.channel)) return console.log("Not confirmed. Nothing was published.");
  }
  // A single attempt. If it fails, read the error and decide before running the script again.
  const result = spawnSync("eas", args, { cwd: appRoot, env, stdio: "inherit" });
  if (result.error) throw new Error(`Could not run eas: ${result.error.message}. Install it with npm install -g eas-cli.`);
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
