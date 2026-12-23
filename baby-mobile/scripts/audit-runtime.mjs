import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Exact reviewed dependency tree: any lock change requires renewed reachability
// assessment. These are temporary documented exceptions, not security fixes.
const reviewedLock = "a7a55fca2d2a66333aea2654e787c13a0a849319fe61bf565c8426cae5ec72bf";
// Expo CLI/config/fingerprint, Metro file matching, unused Clerk wallet SDK (viem -> ws), and react-native-svg's unused CSS entry; absent from native bundles.
const reviewed = new Set(["decode-uri-component:1147955", "decode-uri-component:1243857", "minimatch:1244623", "minimatch:1251034", "ws:1251030",
  // react-native-svg 15.15.4 -> css-select 5.2.2 -> css-what 6.2.2, only behind the unused `react-native-svg/css` entry; absent from native bundles.
  "css-what:1252497", "css-what:1252498", "css-what:1252499",
  // Same path: css-select 5.2.2 -> domutils 3.2.2, only behind the unused `react-native-svg/css` entry; absent from native bundles.
  "domutils:1254456", "domutils:1254457", "domutils:1254458", "domutils:1254459", "domutils:1254460", "domutils:1254538",
  // xcode (Expo prebuild config plugins) -> simple-plist 1.3.1 -> plist 3.x; parses our own build plists only, absent from native bundles.
  "plist:1253785"]);
const lock = readFileSync(new URL("../package-lock.json", import.meta.url));
const now = Date.now();
if (createHash("sha256").update(lock).digest("hex") !== reviewedLock || now < Date.parse("2026-10-24T00:00:00Z") || now >= Date.parse("2027-01-15T00:00:00Z")) {
  throw new Error("Baby dependency review changed or expired; renew baby-mobile/README.md before accepting inherited findings.");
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
console.log(`Baby audit: ${report.metadata.vulnerabilities.total} inherited findings; ${reviewed.size} reviewed advisories;0 unexpected. Temporary reachability exceptions expire 2027-01-15.`);
