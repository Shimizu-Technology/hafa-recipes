#!/usr/bin/env node
// Guarded EAS Update publish for Håfa Workouts. One run publishes at most once:
// no loops, no retries. See "Over-the-air updates" in docs/hafa-workouts/ROADMAP.md.
//   npm run publish:update -- --channel preview --message "Fix rest timer label"
import { execFileSync, spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

// Channels match the eas.json build profiles, and each uses the EAS environment of the same name.
export const CHANNELS = ["development", "preview", "production"];
const PLATFORMS = ["ios", "android", "all"];
const USAGE = "Usage: publish-update --channel <development|preview|production> [--message <text>] [--platform ios|android|all] [--yes] [--allow-off-main] [--dry-run]";

export function parseArgs(argv) {
  const options = { channel: undefined, message: undefined, platform: "all", yes: false, allowOffMain: false, dryRun: false };
  const flags = { "--yes": "yes", "--allow-off-main": "allowOffMain", "--dry-run": "dryRun" };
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

export function easUpdateArgs({ channel, environment, message, platform }) {
  return ["update", "--channel", channel, "--environment", environment, "--message", message, "--platform", platform, "--non-interactive"];
}

// Requires the confirmation answer to repeat the channel name, so a stray Enter never publishes.
export function confirmed(answer, channel) {
  return answer.trim() === channel;
}

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: appRoot, encoding: "utf8" }).trim();

function fingerprint(platform) {
  const out = execFileSync("npx", ["expo-updates", "fingerprint:generate", "--platform", platform], { cwd: appRoot, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  return JSON.parse(out).hash;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  git("fetch", "origin", "main", "--quiet");
  const head = git("rev-parse", "HEAD");
  const problems = guardProblems({ porcelain: git("status", "--porcelain"), head, originMain: git("rev-parse", "origin/main"), allowOffMain: options.allowOffMain });
  if (problems.length) throw new Error(`Refusing to publish:\n- ${problems.join("\n- ")}`);

  const message = options.message ?? `${git("log", "-1", "--format=%s")} (${head.slice(0, 9)})`;
  const platforms = options.platform === "all" ? ["ios", "android"] : [options.platform];
  console.log(`Channel:     ${options.channel} (EAS environment ${options.environment})`);
  console.log(`Commit:      ${head}`);
  console.log(`Message:     ${message}`);
  for (const platform of platforms) console.log(`Fingerprint: ${platform} ${fingerprint(platform)}`);
  console.log("Only installed builds with the same fingerprint will receive this update.");
  const args = easUpdateArgs({ ...options, message });
  console.log(`Command:     eas ${args.join(" ")}`);
  if (options.dryRun) return console.log("Dry run: nothing was published.");

  if (!options.yes) {
    if (!process.stdin.isTTY) throw new Error("No terminal to confirm in. Pass --yes to publish without a prompt.");
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(`Type "${options.channel}" to publish this update: `);
    prompt.close();
    if (!confirmed(answer, options.channel)) return console.log("Not confirmed. Nothing was published.");
  }
  // A single attempt. If it fails, read the error and decide before running the script again.
  const result = spawnSync("eas", args, { cwd: appRoot, stdio: "inherit" });
  if (result.error) throw new Error(`Could not run eas: ${result.error.message}. Install it with npm install -g eas-cli.`);
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
