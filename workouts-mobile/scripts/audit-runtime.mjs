import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Exact reviewed dependency tree: any lock change requires renewed reachability
// assessment. These are temporary documented exceptions, not security fixes.
const reviewedLock = "0f1f3fe79e90e5719ce01403c9f5d3dae5b834c1c00a80237a8e04ba38eb4fc3";
// Expo CLI/config/fingerprint and Metro file matching; absent from native bundles.
const reviewed = new Set([
  "css-what:1252497",
  "css-what:1252498",
  "css-what:1252499",
  // Same path: css-select 5.2.2 -> domutils 3.2.2, only behind the unused `react-native-svg/css` entry.
  "domutils:1254456",
  "domutils:1254457",
  "domutils:1254458",
  "domutils:1254459",
  "domutils:1254460",
  "domutils:1254538",
  "decode-uri-component:1147955",
  "decode-uri-component:1243857",
  "glob:1244013",
  "glob:1250742",
  "glob:1250818",
  "glob:1251594",
  "minimatch:1244623",
  "minimatch:1251034",
  "picomatch:1247710",
  // xcode (Expo prebuild config plugins) -> simple-plist 1.3.1 -> plist 3.x; parses our own build plists only, absent from native bundles.
  "plist:1253785",
  "stream-json:1164823",
  "stream-json:1241262",
  "stream-json:1241263",
]);
const lock = readFileSync(new URL("../package-lock.json", import.meta.url));
const now = Date.now();
if (createHash("sha256").update(lock).digest("hex") !== reviewedLock || now < Date.parse("2026-10-24T00:00:00Z") || now >= Date.parse("2027-01-15T00:00:00Z")) {
  throw new Error("Workouts dependency review changed or expired; renew NATIVE_DEPENDENCY_REACHABILITY.md before accepting inherited findings.");
}
const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", maxBuffer: 20*1024*1024 });
if (result.error || ![0,1].includes(result.status)) throw new Error("Dependency audit did not complete");
const report = JSON.parse(result.stdout);
if (report.error || !report.metadata?.vulnerabilities || !report.vulnerabilities) throw new Error("Dependency audit returned no valid report");
const unexpected = [];
for (const [name, finding] of Object.entries(report.vulnerabilities)) {
  for (const via of finding.via ?? []) {
    if (typeof via === "object" && !reviewed.has(`${name}:${via.source}`)) unexpected.push(`${name}:${via.source} ${via.severity} ${via.title}`);
  }
}
if (report.metadata.vulnerabilities.critical || unexpected.length) throw new Error(`Unexpected dependency advisories: ${unexpected.join("; ")}`);
console.log(`Workouts audit: ${report.metadata.vulnerabilities.total} inherited findings; ${reviewed.size} reviewed advisories;0 unexpected. Temporary reachability exceptions expire 2027-01-15.`);
