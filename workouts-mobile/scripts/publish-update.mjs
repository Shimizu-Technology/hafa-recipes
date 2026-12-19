#!/usr/bin/env node
// Guarded EAS Update publish for Håfa Workouts. One run publishes at most once:
// no loops, no retries. See "Over-the-air updates" in docs/hafa-workouts/ROADMAP.md.
//   npm run publish:update -- --channel preview --message "Fix rest timer label"
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
// EAS server variables for --environment are loaded by eas itself and override these.
export function publishEnv(parentEnv, profileEnv) {
  const env = {};
  for (const [key, value] of Object.entries(parentEnv)) if (!key.startsWith("EXPO_PUBLIC_")) env[key] = value;
  return { ...env, ...profileEnv };
}

const SECRET_MARKER = "This is a secret env variable";

// Parses `eas env:list --environment <e> --format short` output into variable names.
// Values are never returned. Secret variables are listed apart: eas update can't read them.
// Returns null when the output isn't recognizable, so the caller treats the check as not run.
export function parseEnvList(output, environment) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
  if (!lines.some(line => line.trim() === `Environment: ${environment}`)) return null;
  const available = [];
  const secret = [];
  for (const line of lines) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    (match[2].includes(SECRET_MARKER) ? secret : available).push(match[1]);
  }
  return { available, secret };
}

// Returns key names only: required present/missing, and which optional keys are absent.
export function envCheck(listed, required = REQUIRED_SERVER_KEYS, optional = OPTIONAL_SERVER_KEYS) {
  const present = [...required, ...optional].filter(key => listed.available.includes(key));
  const missing = required.filter(key => !present.includes(key));
  const absent = optional.filter(key => !present.includes(key));
  return { present, missing, absent, secret: [...missing, ...absent].filter(key => listed.secret.includes(key)) };
}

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

// Read-only. Output is captured and parsed here, never printed: plain-text values are in it.
function listServerEnv(environment, env) {
  const result = spawnSync("eas", ["env:list", "--environment", environment, "--format", "short"], { cwd: appRoot, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.error) return { error: `could not run eas (${result.error.code ?? result.error.message})` };
  if (result.status !== 0) return { error: `eas env:list exited with status ${result.status}` };
  const listed = parseEnvList(result.stdout, environment);
  return listed ? { listed } : { error: "eas env:list output was not recognized" };
}

function preflight(options, profile, env) {
  const { listed, error } = listServerEnv(options.environment, env);
  if (error) {
    if (!options.skipEnvCheck) {
      throw new Error(`Refusing to publish: the EAS environment check could not run (${error}). Check eas login and network, or pass --skip-env-check after confirming ${REQUIRED_SERVER_KEYS.join(", ")} on EAS by hand.`);
    }
    console.log(`Env check:   NOT RUN (${error}); continuing because of --skip-env-check.`);
    return;
  }
  const { present, missing, absent, secret } = envCheck(listed);
  console.log(`Env check:   EAS environment "${options.environment}" (names only)`);
  for (const key of present) console.log(`  present  ${key}`);
  const why = key => (secret.includes(key) ? " (Secret visibility: eas update can't read it; make it Plain text or Sensitive)" : "");
  for (const key of missing) console.log(`  MISSING  ${key}${why(key)}`);
  for (const key of absent) console.log(`  absent   ${key} (optional: the app falls back without it)${why(key)}`);
  const overridden = Object.keys(profile.env).filter(key => listed.available.includes(key));
  for (const key of overridden) console.log(`  note     ${key} is also set on EAS, and the EAS value wins over eas.json "${profile.name}".`);
  if (missing.length) throw new Error(`Refusing to publish: the "${options.environment}" EAS environment is missing ${missing.join(", ")}. Add them with eas env:create first.`);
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
  preflight(options, profile, env);
  console.log(`Commit:      ${head}`);
  console.log(`Message:     ${message}`);
  for (const platform of platforms) console.log(`Fingerprint: ${platform} ${fingerprint(platform, env)}`);
  console.log("Only installed builds with the same fingerprint will receive this update.");
  const args = easUpdateArgs({ ...options, message });
  console.log(`Command:     eas ${args.join(" ")}`);
  if (options.dryRun) return console.log("Dry run: nothing was published.");

  if (!options.yes) {
    if (!process.stdin.isTTY) throw new Error("No terminal to confirm in. Pass --yes to publish without a prompt.");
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
