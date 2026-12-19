#!/usr/bin/env node
// The one way to publish a Baby over-the-air update. It refuses unless the tree is clean, HEAD is on origin/main, the
// health audience the update will be bundled with matches the channel's builds, and the health release gate passes.
// It publishes once and never retries: a failed publish is investigated, then run again by a person.
//
//   node scripts/publish-update.mjs <family|production|preview|development> --message "<what changed>" [--yes] [--allow-unmerged]
//
// The audience is also part of the runtime fingerprint (app.config.ts puts it in `extra`), so an update bundled for one
// audience never matches a binary built for the other, whichever channel it lands on. This guard keeps it off the wrong
// channel in the first place.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const AUDIENCE = "EXPO_PUBLIC_BABY_RELEASE_AUDIENCE";

/** Each channel takes updates only for the builds that listen to it (eas.json), so it fixes the audience and EAS environment. */
export const CHANNELS = Object.freeze({
  family: { audience: "private-family", environment: "production" },
  production: { audience: "public", environment: "production" },
  preview: { audience: "private-family", environment: "preview" },
  development: { audience: "private-family", environment: "development" },
});

export function parseArgs(argv) {
  const out = { channel: undefined, message: undefined, yes: false, allowUnmerged: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes") out.yes = true;
    else if (a === "--allow-unmerged") out.allowUnmerged = true;
    else if (a === "--message" || a === "-m") out.message = argv[++i];
    else if (a.startsWith("--message=")) out.message = a.slice("--message=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown option ${a}.`);
    else if (out.channel === undefined) out.channel = a;
    else throw new Error(`Unexpected argument ${a}.`);
  }
  return out;
}

/**
 * Decides whether a publish may go ahead. Every refusal is collected, so one run names them all.
 * `dirty` is `git status --porcelain`; `easAudience` is the audience the EAS environment defines (it overrides the local
 * value during `eas update`), or null when it defines none.
 */
export function planPublish({ channel, message, allowUnmerged = false, dirty, onOriginMain, localAudience, easAudience, assertHealthRelease }) {
  const target = Object.hasOwn(CHANNELS, channel ?? "") ? CHANNELS[channel] : undefined;
  if (!target) throw new Error(`Channel must be one of ${Object.keys(CHANNELS).join(", ")}; got ${channel ?? "nothing"}.`);
  const { audience, environment } = target;
  const refusals = [];
  if (!message?.trim()) refusals.push("Give --message describing the reviewed change.");
  if (dirty.trim()) refusals.push("The working tree has uncommitted changes. Publish only committed, reviewed code.");
  if (!onOriginMain && !allowUnmerged) refusals.push("HEAD is not on origin/main. Merge first, or pass --allow-unmerged deliberately.");
  if (localAudience && localAudience !== audience) refusals.push(`${AUDIENCE}=${localAudience} is set here, but the ${channel} channel needs ${audience}.`);
  if (easAudience && easAudience !== audience) refusals.push(`The EAS ${environment} environment sets ${AUDIENCE}=${easAudience}, which would override ${audience} for ${channel}.`);
  try {
    assertHealthRelease(audience);
  } catch (error) {
    refusals.push(error.message);
  }
  if (refusals.length) throw new Error(`Refusing to publish to ${channel}:\n- ${refusals.join("\n- ")}`);
  return {
    channel,
    audience,
    environment,
    env: { [AUDIENCE]: audience },
    // iOS is the only platform Baby ships. One invocation, never looped.
    easArgs: ["update", "--channel", channel, "--environment", environment, "--platform", "ios", "--message", message.trim(), "--non-interactive"],
  };
}

/**
 * Reads `eas env:list` short output (`NAME=value` lines) for the audience the EAS environment would inject. A hidden
 * (sensitive or secret) value comes back as asterisks, which matches no audience, so it refuses too.
 */
export function audienceFromEasEnv(output) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim());
  const line = lines.find((l) => l.startsWith(`${AUDIENCE}=`));
  return line ? line.slice(AUDIENCE.length + 1) : null;
}

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed:\n${(r.stderr || r.stdout || r.error?.message || "").trim()}`);
  return r.stdout;
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const eas = process.env.EAS_BIN || "eas";
  const args = parseArgs(process.argv.slice(2));
  const target = CHANNELS[args.channel];
  run("git", ["fetch", "--quiet", "origin", "main"], { cwd: root });
  const onOriginMain = spawnSync("git", ["merge-base", "--is-ancestor", "HEAD", "origin/main"], { cwd: root }).status === 0;
  const plan = planPublish({
    ...args,
    dirty: run("git", ["status", "--porcelain"], { cwd: root }),
    onOriginMain,
    localAudience: process.env[AUDIENCE],
    // Read-only. If this lookup fails, nothing is published.
    easAudience: target ? audienceFromEasEnv(run(eas, ["env:list", target.environment, "--format", "short"], { cwd: root })) : null,
    assertHealthRelease: createRequire(import.meta.url)("../lib/health-release.cjs").assertHealthRelease,
  });
  const env = { ...process.env, ...plan.env };
  const fingerprint = JSON.parse(run("npx", ["expo-updates", "fingerprint:generate", "--platform", "ios"], { cwd: root, env })).hash;
  const head = run("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).trim();
  console.log(`Channel ${plan.channel} · audience ${plan.audience} · EAS environment ${plan.environment}\nCommit ${head} · runtime fingerprint ${fingerprint}\nOnly ${plan.channel} builds with this exact fingerprint will take the update.`);
  if (!args.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Type "${plan.channel}" to publish once: `);
    rl.close();
    if (answer.trim() !== plan.channel) throw new Error("Not confirmed. Nothing was published.");
  }
  const r = spawnSync(eas, plan.easArgs, { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`eas update exited ${r.status ?? r.error?.message}. Not retried: check the EAS dashboard before running again.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
