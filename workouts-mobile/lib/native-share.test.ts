import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
const clearSession = vi.hoisted(() => vi.fn(async () => undefined));
const teardownSession = vi.hoisted(() => vi.fn(async () => undefined));
const bindAccount = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/modules/hafa-workouts-share/src", () => ({ clearSession, teardownSession, bindAccount }));
import { bindNativeShareAccount, clearNativeShareSession, revokeNativeSharing, serializeShare } from "./native-share-session";
const require = createRequire(import.meta.url);
const plugin = require("../plugins/with-workouts-share.cjs");
const native = (file: string) => readFileSync(new URL(`../modules/hafa-workouts-share/ios/${file}`, import.meta.url), "utf8");
const transform = (source: string) => plugin.transformController(source, native("CaptureConfirmation.swift"),
  native("HafaWorkoutsShareStore.swift"), native("CaptureProviderLoader.swift"));

describe("Workouts native share generation", () => {
  it("replaces upstream concurrent parsing and host-app redirects with ordered durable confirmation", () => {
    const stock = require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
      .getShareExtensionViewControllerContent("hafaworkouts", "group.com.shimizutechnology.hafaworkouts", true);
    const source = transform(stock);
    expect(source).toContain(String.raw`"hafaworkoutsShareKey.\(UUID().uuidString)"`);
    expect(source).toContain("private func handleText");
    expect(source).toContain("private func handleImages");
    expect(source).not.toContain("application.open(url)");
    expect(source).toContain('"api/v1/workouts/share/imports"');
    expect(source).toContain("completeRequest(returningItems: []");
    expect(source).not.toContain("recipeextractor");
    expect(source).not.toContain("api/share/imports");
    expect(source).toContain('capture["generation"]');
    expect(source).toContain('receipt["capture_id"] as? String == capture');
  });
  it("bounds dismissal after durable promotion without blocking the main actor on enqueue or privacy reads", () => {
    const confirmation = native("CaptureConfirmation.swift");
    const promotion = native("HafaWorkoutsShareStore.swift").split("static func promoteStage")[1].split("static func discardOwner")[0];
    expect(confirmation).toContain("writeCapture({ WorkoutsShareStore.promoteStage(key, payload: payload) })");
    expect(promotion).toContain('return capture["isPublic"] as? Bool ?? false');
    expect(confirmation).not.toContain("WorkoutsShareStore.locked");
    expect(confirmation).toContain("button.accessibilityTraits.remove(.notEnabled)");
    expect(confirmation).toContain("if !enabled { button.accessibilityTraits.insert(.notEnabled) }");
    expect(confirmation).toContain("WorkoutsShareStore.performCaptureWrite(operation) { [weak self] result in");
    expect(confirmation).toContain("DispatchQueue.main.asyncAfter(deadline: .now() + 8)");
    expect(confirmation.indexOf("DispatchQueue.global(qos: .utility).async")).toBeLessThan(confirmation.indexOf("WorkoutsShareStore.enqueue(key)"));
    expect(confirmation).toContain("guard !captureConfirmationFinished else { return }");
    expect(confirmation).toContain("finished: true)");
  });
  it("fails closed if the pinned upstream redirect template changes", () => {
    expect(() => transform("new upstream implementation")).toThrow(/verified/);
  });
  it("refuses generation when the upstream attachment region changes", () => {
    const stock = require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
      .getShareExtensionViewControllerContent("hafaworkouts", "group.com.shimizutechnology.hafaworkouts", true);
    expect(() => transform(stock.replace("  private func handleViewLoad() {", "  private func changedLoader() {")))
      .toThrow(/attachment template/);
  });
  it("publishes once after sequential provider completion, and rolls back canceled or failed copies", () => {
    const stock = require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
      .getShareExtensionViewControllerContent("hafaworkouts", "group.com.shimizutechnology.hafaworkouts", true);
    const source = transform(stock);
    expect(source).not.toContain("Task.detached");
    expect(source).not.toContain("if index ==");
    expect(source).not.toContain("try! await attachment.loadItem");
    expect(source.indexOf("beginStage(sharedKey)")).toBeLessThan(source.indexOf("try await loadCaptureAttachment(attachment)"));
    expect(source.indexOf("try await loadCaptureAttachment(attachment)")).toBeLessThan(source.indexOf("redirectToHostApp(type: .media)"));
    expect(source).toContain("captureLoadingTask?.cancel()");
    expect(source).toContain("try Task.checkCancellation()");
    expect(source).toContain("WorkoutsShareStore.abortStage(sharedKey)");
    expect(source).toContain("WorkoutsShareStore.copyStagedFile(sharedKey, source: source, destination: destination)");
    expect(source).toContain("throw captureError(\"Could not save the shared file.");
    expect(source).toContain("guard !sharedMedia.isEmpty || !sharedWebUrl.isEmpty");
  });
  it("binds original account and privacy before provider awaits without reading a replacement session at promotion", () => {
    const loader = native("CaptureProviderLoader.swift");
    const confirmation = native("CaptureConfirmation.swift");
    const store = native("HafaWorkoutsShareStore.swift");
    const beginning = store.slice(store.indexOf("static func beginStage"), store.indexOf("static func copyStagedFile"));
    const promotion = store.slice(store.indexOf("static func promoteStage"), store.indexOf("static func discardOwner"));
    expect(loader.indexOf("beginStage(sharedKey)")).toBeLessThan(loader.indexOf("try await loadCaptureAttachment"));
    expect(beginning).toContain('stage["ownerId"] = owner.account?["ownerId"]');
    expect(beginning).toContain('"isPublic": owner.session?["isPublic"] as? Bool ?? false');
    expect(confirmation).not.toContain("sessionKey");
    expect(promotion).not.toContain("sessionKey");
    expect(promotion).toContain('capture["ownerId"] = stage["ownerId"]');
    expect(promotion).toContain('capture["accountScopeId"] = stage["accountScopeId"]');
    // A saved Discover default never preselects Discover on the card; only a tap there sends it.
    expect(confirmation).toContain("controller.captureIsPublic = false");
    expect(confirmation).not.toContain("captureClassPage ? false : isPublic");
    const onVisibilityTap = confirmation.slice(confirmation.indexOf("func visibilityChanged"), confirmation.indexOf("func beginImport"));
    const onBeginImport = confirmation.slice(confirmation.indexOf("func beginImport"), confirmation.indexOf("func enqueueCapture"));
    expect(onVisibilityTap).toContain("chooseVisibility(key, isPublic: requested, tapped: true)");
    expect(onBeginImport).toContain("chooseVisibility(key, isPublic: requested, confirmed: true)");
    expect(onBeginImport).not.toContain("tapped: true");
    expect(promotion).toContain('capture["isPublic"] = false; capture["discoverTapped"] = false');
  });
  it("flushes exact file receipts before copy and preserves completed sources across interrupted promotion", () => {
    const store = native("HafaWorkoutsShareStore.swift");
    const copying = store.slice(store.indexOf("static func copyStagedFile"), store.indexOf("static func promoteStage"));
    const promotion = store.slice(store.indexOf("static func promoteStage"), store.indexOf("static func discardOwner"));
    const cleanup = store.slice(store.indexOf("static func abortStage"), store.indexOf("static func beginStage"));
    expect(copying).toContain("guard try locked");
    expect(copying.indexOf('d.set(stage, forKey: key + ".stage")')).toBeLessThan(copying.indexOf("guard d.synchronize()"));
    expect(copying.indexOf("guard d.synchronize()")).toBeLessThan(copying.indexOf("try FileManager.default.copyItem"));
    expect(promotion.indexOf('d.set(capture, forKey: key + ".capture")')).toBeLessThan(promotion.indexOf("guard d.synchronize()"));
    expect(promotion.indexOf("guard d.synchronize()")).toBeLessThan(promotion.indexOf('d.removeObject(forKey: key + ".stage")'));
    expect(cleanup.indexOf('if let capture = d.dictionary(forKey: key + ".capture")')).toBeLessThan(cleanup.indexOf("else if !removeFiles(paths)"));
    expect(cleanup).toContain("Set(capturedPaths) == Set(paths)");
    expect(cleanup).toContain("24 * 60 * 60");
    expect(store).not.toContain("contentsOfDirectory");
    expect(native("HafaWorkoutsShareModule.swift")).toContain("WorkoutsShareStore.discardOwner(owner)");
    expect(native("HafaWorkoutsShareModule.swift")).toContain("WorkoutsShareStore.reconcileStages(d)");
  });
  it("stages image and PDF data temporarily and prefers a URL over its preview", () => {
    const source = native("CaptureProviderLoader.swift");
    expect(source).not.toContain("saveScreenshot");
    expect(source.match(/temporaryDirectory/g)).toHaveLength(2);
    expect(source.match(/defer \{ try\? FileManager.default.removeItem\(at: staging\) \}/g)).toHaveLength(2);
    expect(source.indexOf("hasItemConformingToTypeIdentifier(urlContentType)")).toBeLessThan(source.indexOf("} else if attachment.hasItemConformingToTypeIdentifier(imageContentType)"));
    expect(source).toContain("!attachment.hasItemConformingToTypeIdentifier(fileURLType)");
    expect(source.indexOf("hasItemConformingToTypeIdentifier(pdfContentType)")).toBeLessThan(source.indexOf("hasItemConformingToTypeIdentifier(propertyListType)"));
    expect(source).toContain('extensionOverride: identifier == pdfContentType ? "pdf" : nil');
    expect(source).toContain("if url.isFileURL { try copyCaptureFile");
  });
  it("declares matching extension Keychain entitlements before prebuild/signing", () => {
    const config = plugin({ name: "Workouts", slug: "workouts", ios: { bundleIdentifier: "com.shimizutechnology.hafaworkouts" },
      extra: { eas: { build: { experimental: { ios: { appExtensions: [{ targetName: "ShareExtension" }] } } } } } });
    expect(config.extra.eas.build.experimental.ios.appExtensions[0].entitlements["keychain-access-groups"])
      .toEqual(["$(AppIdentifierPrefix)com.shimizutechnology.hafaworkouts.share"]);
  });
  it("keeps App Group and Keychain entries unique across repeated prebuilds", async () => {
    const group = "group.com.shimizutechnology.hafaworkouts";
    const keychain = "$(AppIdentifierPrefix)com.shimizutechnology.hafaworkouts.share";
    const upstream = require("expo-share-intent/plugin/build/ios/withIosAppEntitlements.js").withAppEntitlements;
    const config = plugin(upstream({ name: "Workouts", slug: "workouts", ios: { bundleIdentifier: "com.shimizutechnology.hafaworkouts" } },
      { iosAppGroupIdentifier: group }));
    const result = await config.mods.ios.entitlements({ ...config, modResults: {
      "com.apple.security.application-groups": [group, group],
      "keychain-access-groups": [keychain, keychain],
    }, modRequest: {} });
    expect(result.modResults["com.apple.security.application-groups"]).toEqual([group]);
    expect(result.modResults["keychain-access-groups"]).toEqual([keychain]);
    const repeated = await config.mods.ios.entitlements({ ...result, modRequest: {} });
    expect(repeated.modResults["com.apple.security.application-groups"]).toEqual([group]);
    expect(repeated.modResults["keychain-access-groups"]).toEqual([keychain]);
  });
  it("waits for the stock Xcode mod to create extension files before transforming them", async () => {
    const directory = mkdtempSync(join(tmpdir(), "hafa-share-mod-"));
    const extension = join(directory, "ShareExtension");
    const stock = require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
      .getShareExtensionViewControllerContent("hafaworkouts", "group.com.shimizutechnology.hafaworkouts", true);
    const plist = require("@expo/plist").default;
    const legacyFonts = ["DMSans_400Regular.ttf", "DMSans_600SemiBold.ttf", "Fraunces_600SemiBold.ttf"];
    const predecessor = async (config: unknown) => {
      mkdirSync(extension);
      writeFileSync(join(extension, "ShareViewController.swift"), stock);
      writeFileSync(join(extension, "ShareExtension.entitlements"), plist.build({}));
      writeFileSync(join(extension, "ShareExtension-Info.plist"), plist.build({ UIAppFonts: legacyFonts }));
      for (const font of legacyFonts) writeFileSync(join(extension, font), "legacy font fixture");
      return config;
    };
    const removeResourceFile = vi.fn();
    try {
      const config = plugin({ name: "Workouts", slug: "workouts", mods: { ios: { xcodeproj: predecessor } } });
      expect(existsSync(extension)).toBe(false);
      await config.mods.ios.xcodeproj({ ...config, modResults: { findTargetKey: (name: string) => name === '"ShareExtension"' ? "extension-target" : null, findPBXGroupKey: () => "extension-group", removeResourceFile }, modRequest: {
        platformProjectRoot: directory, projectRoot: new URL("..", import.meta.url).pathname,
      } });
      expect(readFileSync(join(extension, "ShareViewController.swift"), "utf8")).toContain("completeRequest(returningItems: []");
      const info = plist.parse(readFileSync(join(extension, "ShareExtension-Info.plist"), "utf8"));
      expect(info.UIAppFonts).toBeUndefined();
      expect(readFileSync(join(extension, "ShareExtensionPreprocessor.js"), "utf8")).toContain("document.body.innerText");
      for (const font of legacyFonts) expect(existsSync(join(extension, font))).toBe(false);
      expect(removeResourceFile.mock.calls).toEqual(legacyFonts.map(font => [font, { target: "extension-target" }, "extension-group"]));
      const controller = readFileSync(join(extension, "ShareViewController.swift"), "utf8");
      expect(controller).toContain(".systemFont(ofSize: size, weight: weight)");
      expect(controller).not.toContain("UIFont(name:");
      expect(plist.parse(readFileSync(join(extension, "ShareExtension.entitlements"), "utf8"))["keychain-access-groups"])
        .toEqual(["$(AppIdentifierPrefix)com.shimizutechnology.hafaworkouts.share"]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
describe("native account changes", () => {
  it("serializes revocation after an outstanding configuration and before a new account write", async () => {
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const beginning = new Promise<void>(resolve => { started = resolve; });
    const events: string[] = [];
    clearSession.mockImplementationOnce(async () => { events.push("revoke"); });
    const first = serializeShare(async () => { events.push("old"); started(); await waiting; });
    const revoke = revokeNativeSharing();
    const second = serializeShare(async () => { events.push("new"); });
    await beginning; expect(events).toEqual(["old"]);
    release(); await Promise.all([first, revoke, second]);
    expect(events).toEqual(["old", "revoke", "new"]);
  });
  it("continues cleanup after an earlier native operation failed", async () => {
    await expect(serializeShare(async () => { throw Error("native failure"); })).rejects.toThrow("native failure");
    await revokeNativeSharing(); expect(clearSession).toHaveBeenCalled();
  });
  it("runs atomic teardown and unbind without waiting on an earlier clearSession's remote DELETE", async () => {
    let finishDelete!: () => void;
    let remoteDone = false;
    const remoteDelete = new Promise<void>(resolve => { finishDelete = () => { remoteDone = true; resolve(); }; });
    const events: string[] = [];
    clearSession.mockImplementationOnce(async () => { events.push("clear-local"); void remoteDelete; });
    teardownSession.mockImplementationOnce(async () => { events.push("teardown"); });
    bindAccount.mockImplementationOnce(async () => { events.push("unbind"); });
    await Promise.all([revokeNativeSharing(), clearNativeShareSession(), bindNativeShareAccount(null)]);
    expect(remoteDone).toBe(false);
    expect(events).toEqual(["clear-local", "teardown", "unbind"]);
    expect(bindAccount).toHaveBeenCalledWith(null, undefined);
    finishDelete();
  });
  it("keeps native clearSession and teardownSession non-blocking on remote DELETE while clearing receipts under one lock", () => {
    const module = native("HafaWorkoutsShareModule.swift");
    const store = native("HafaWorkoutsShareStore.swift");
    expect(module).toContain('AsyncFunction("clearSession")');
    expect(module).toContain("WorkoutsShareStore.clearSession(unbindAccount: false)");
    expect(module).toContain('AsyncFunction("teardownSession")');
    expect(module).toContain("WorkoutsShareStore.clearSession(unbindAccount: true)");
    expect(module).not.toContain("session.data(for:");
    const clearBody = store.slice(store.indexOf("static func clearSession(defaults:"));
    expect(clearBody.indexOf("clearLocalSession(d, unbindAccount: unbindAccount)"))
      .toBeLessThan(clearBody.indexOf("revoke(request)"));
    expect(clearBody).not.toContain("await ");
  });
});

// Extend the existing native share tests; Linux CI skips the Apple compiler.
it.skipIf(process.platform !== "darwin")("executes durable journal migration, recovery and failure fixtures", () => {
  const directory = mkdtempSync(join(tmpdir(), "hafa-workouts-journal-"));
  try {
    writeFileSync(join(directory, "main.swift"), String.raw`import Foundation
// Reproduce the pre-provider failure with a preference flush that reports
// failure. The journal must commit the receipt before reporting success,
// independently of cfprefsd's cache, and survive a separate reader/restart.
final class FailedFlushDefaults: UserDefaults {
    override func synchronize() -> Bool { false }
}
let workoutSuite = "hafa-workout-journal-tests.\(UUID().uuidString)"
let failedFlush = FailedFlushDefaults(suiteName: workoutSuite)!
let container = FileManager.default.temporaryDirectory.appendingPathComponent(workoutSuite)
try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
defer {
    failedFlush.removePersistentDomain(forName: workoutSuite)
    try? FileManager.default.removeItem(at: container)
}
let workoutA = "hafaworkoutsShareKey.\(UUID().uuidString)"
let workoutB = "hafaworkoutsShareKey.\(UUID().uuidString)"
let malformed = "hafaworkoutsShareKey.\(UUID().uuidString)"
let expired = "hafaworkoutsShareKey.\(UUID().uuidString)"
let sessionA: [String: Any] = ["ownerId": "owner-a", "generation": 2,
    "accountScopeId": "scope-a", "isPublic": false]
let captureA: [String: Any] = ["captureId": "capture-a", "url": "https://example.com/a",
    "ownerId": "owner-a", "generation": 2, "isPublic": false, "files": [[String: Any]]()]
failedFlush.set([workoutA], forKey: WorkoutsShareStore.pending)
failedFlush.set(captureA, forKey: workoutA + ".capture")
failedFlush.set(sessionA, forKey: WorkoutsShareStore.sessionKey)
failedFlush.set("original-installation", forKey: WorkoutsShareStore.installationKey)
failedFlush.set([malformed, expired], forKey: WorkoutsShareStore.staging)
failedFlush.set(["paths": ["file:///unrelated/must-remain"], "ownerId": "owner-a"], forKey: malformed + ".stage")
failedFlush.set(["createdAt": 0.0, "paths": ["file:///unrelated/must-remain"], "ownerId": "owner-a"], forKey: expired + ".stage")
failedFlush.set("never-migrate-a-token", forKey: "unrelated-secret")
assert(failedFlush.synchronize() == false) // build 11's beginStage returned this.
let journal = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(WorkoutsShareStore.beginStage(workoutB, journal))
let reopened = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(reopened.dictionary(forKey: workoutA + ".capture")?["captureId"] as? String == "capture-a")
assert(reopened.stringArray(forKey: WorkoutsShareStore.pending) == [workoutA])
assert(reopened.string(forKey: WorkoutsShareStore.installationKey) == "original-installation")
assert(reopened.dictionary(forKey: workoutB + ".stage")?["ownerId"] as? String == "owner-a")
assert(reopened.dictionary(forKey: workoutB + ".stage")?["generation"] as? Int == 2)
assert(reopened.dictionary(forKey: workoutB + ".stage")?["isPublic"] as? Bool == false)
assert(reopened.dictionary(forKey: malformed + ".stage") != nil)
assert(reopened.dictionary(forKey: expired + ".stage") != nil)
assert(failedFlush.dictionary(forKey: workoutA + ".capture") != nil) // migration preserves originals
let journalURL = container.appendingPathComponent(WorkoutsShareDefaults.journalName)
let persisted = try Data(contentsOf: journalURL)
let plist = try PropertyListSerialization.propertyList(from: persisted, format: nil) as! [String: Any]
assert((plist["receipts"] as! [String: Any])["unrelated-secret"] == nil)
let journalAttributes = try FileManager.default.attributesOfItem(atPath: journalURL.path)
assert(journalAttributes[.posixPermissions] as? Int == 0o600)
// Account B affects only later captures; A's receipt/privacy never changes.
reopened.set(["ownerId": "owner-b", "generation": 4, "accountScopeId": "scope-b", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(reopened.synchronize())
let workoutC = "hafaworkoutsShareKey.\(UUID().uuidString)"
assert(WorkoutsShareStore.beginStage(workoutC, reopened))
let rotated = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(rotated.dictionary(forKey: workoutB + ".stage")?["ownerId"] as? String == "owner-a")
assert(rotated.dictionary(forKey: workoutC + ".stage")?["ownerId"] as? String == "owner-b")
// Exercise the same journal operation boundary used under the native flock.
// A rejected operation must never publish dirty scope or receipt state.
enum Rejected: Error { case operation }
do {
    _ = try WorkoutsShareStore.withJournal(failedFlush, container) { state -> Bool in
        state.set(["ownerId": "rejected-owner"], forKey: WorkoutsShareStore.sessionKey)
        throw Rejected.operation
    }
    assertionFailure("The rejected operation must throw")
} catch Rejected.operation {}
let rejectedKey = "hafaworkoutsShareKey.\(UUID().uuidString)"
assert(WorkoutsShareStore.withJournal(failedFlush, container) { state in
    state.set(["paths": [String]()], forKey: rejectedKey + ".stage")
    return false
} == false)
let afterRejection = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(afterRejection.dictionary(forKey: WorkoutsShareStore.sessionKey)?["ownerId"] as? String == "owner-b")
assert(afterRejection.dictionary(forKey: rejectedKey + ".stage") == nil)
assert(WorkoutsShareStore.acknowledge(workoutA, rotated))
let acknowledged = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(acknowledged.dictionary(forKey: workoutA + ".capture") == nil)
assert(acknowledged.dictionary(forKey: workoutB + ".stage") != nil)
assert(acknowledged.dictionary(forKey: workoutC + ".stage") != nil)
// A failed actual file commit must never become a "saved" confirmation.
let savedURL = container.appendingPathComponent("saved.plist")
try FileManager.default.moveItem(at: journalURL, to: savedURL)
try FileManager.default.createDirectory(at: journalURL, withIntermediateDirectories: false)
let refused = "hafaworkoutsShareKey.\(UUID().uuidString)"
assert(!WorkoutsShareStore.beginStage(refused, acknowledged))
let savedBeforeFailure = try Data(contentsOf: savedURL)
assert(savedBeforeFailure != persisted) // contains the exact acknowledgement/account rotation
try FileManager.default.removeItem(at: journalURL)
try FileManager.default.moveItem(at: savedURL, to: journalURL)
let retry = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(retry.dictionary(forKey: refused + ".stage") == nil)
assert(WorkoutsShareStore.beginStage(refused, retry))
// Per-item visibility survives journal reopen, never updates the preference,
// and cannot change after the host takes ownership or import starts.
let visibilityKey = "hafaworkoutsShareKey.visibility"
retry.set(["captureId": "visibility", "files": [[String: Any]](), "visibilityPending": true,
    "isPublic": true, "ownerId": "owner-b", "generation": 4], forKey: visibilityKey + ".capture")
retry.set([visibilityKey], forKey: WorkoutsShareStore.pending)
assert(retry.synchronize())
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: false, confirmed: false, tapped: true, retry))
let privacyReopen = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
assert(privacyReopen.dictionary(forKey: visibilityKey + ".capture")?["isPublic"] as? Bool == false)
assert(privacyReopen.dictionary(forKey: visibilityKey + ".capture")?["discoverTapped"] as? Bool == false)
assert(privacyReopen.dictionary(forKey: WorkoutsShareStore.sessionKey)?["isPublic"] as? Bool == true)
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: true, confirmed: false, tapped: true, privacyReopen))
let tappedReady = WorkoutsShareStore.readyCaptures(privacyReopen)?.first
assert(tappedReady?["isPublic"] as? Bool == true && tappedReady?["discoverTapped"] as? Bool == true)
assert(!WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: false, confirmed: true, privacyReopen))
privacyReopen.set(["captureId": "untouched", "files": [[String: Any]](), "visibilityPending": true,
    "isPublic": true], forKey: visibilityKey + ".capture")
assert(privacyReopen.synchronize())
assert(WorkoutsShareStore.readyCaptures(privacyReopen)?.first?["isPublic"] as? Bool == false)
// Import tap without a prior Discover tap cannot confirm Discover.
privacyReopen.set(["captureId": "import-only", "files": [[String: Any]](), "visibilityPending": true], forKey: visibilityKey + ".capture")
assert(privacyReopen.synchronize())
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: true, confirmed: true, privacyReopen))
assert(!WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: false, confirmed: true, privacyReopen))
let importOnlyReady = WorkoutsShareStore.readyCaptures(privacyReopen)?.first
assert(importOnlyReady?["isPublic"] as? Bool == false && importOnlyReady?["discoverTapped"] as? Bool != true)
// Tapping Discover then tapping Import preserves discoverTapped; tapping Private clears it.
privacyReopen.set(["captureId": "confirmed", "files": [[String: Any]](), "visibilityPending": true], forKey: visibilityKey + ".capture")
assert(privacyReopen.synchronize())
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: true, confirmed: false, tapped: true, privacyReopen))
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: false, confirmed: false, tapped: true, privacyReopen))
assert(privacyReopen.dictionary(forKey: visibilityKey + ".capture")?["discoverTapped"] as? Bool == false)
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: true, confirmed: false, tapped: true, privacyReopen))
assert(WorkoutsShareStore.chooseVisibility(visibilityKey, isPublic: true, confirmed: true, privacyReopen))
let confirmedReady = WorkoutsShareStore.readyCaptures(privacyReopen)?.first
assert(confirmedReady?["isPublic"] as? Bool == true && confirmedReady?["discoverTapped"] as? Bool == true)
// Older build capture with isPublic + visibilityChosen (no discoverTapped) recovers privately.
privacyReopen.set(["captureId": "old-card", "files": [[String: Any]](), "visibilityPending": false,
    "visibilityChosen": true, "isPublic": true], forKey: visibilityKey + ".capture")
assert(privacyReopen.synchronize())
let oldCardReady = WorkoutsShareStore.readyCaptures(privacyReopen)?.first
assert(oldCardReady?["isPublic"] as? Bool == false && oldCardReady?["discoverTapped"] as? Bool != true)
// Discover tapped on the card is sent as confirmed; a saved default, old visibilityChosen, or Private is not.
let tappedBody = WorkoutsShareStore.importBody(["isPublic": true, "discoverTapped": true], capture: "c", url: "https://example.com/w")
assert(tappedBody["is_public"] as? Bool == true && tappedBody["public_confirmed"] as? Bool == true)
assert(WorkoutsShareStore.importBody(["isPublic": true, "visibilityChosen": true], capture: "c", url: "https://example.com/w")["public_confirmed"] == nil)
assert(WorkoutsShareStore.importBody(["isPublic": true], capture: "c", url: "https://example.com/w")["public_confirmed"] == nil)
assert(WorkoutsShareStore.importBody(["isPublic": false, "discoverTapped": true], capture: "c", url: "https://example.com/w")["public_confirmed"] == nil)
// Existing unreadable/corrupt journals fail closed instead of overwriting
// queued sources with stale preferences or a new account.
let beforeCorruption = try Data(contentsOf: journalURL)
try Data("corrupt".utf8).write(to: journalURL)
do {
    _ = try WorkoutsShareDefaults(defaults: failedFlush, container: container)
    assertionFailure("A corrupt journal must not be replaced")
} catch {}
let corruptData = try Data(contentsOf: journalURL)
assert(corruptData == Data("corrupt".utf8))
try beforeCorruption.write(to: journalURL)
print("Workouts native journal fixtures passed: failed preference flush, migration, recovery, account isolation, exact ack and failed write")
`);
    const binary = join(directory, "test");
    execFileSync("xcrun", ["swiftc", new URL("../modules/hafa-workouts-share/ios/HafaWorkoutsShareStore.swift", import.meta.url).pathname, join(directory, "main.swift"), "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, { encoding: "utf8", timeout: 10000 })).toContain("Workouts native journal fixtures passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);

// #843: the class card carries exactly one privacy sentence in every state.
it("shows a single privacy line on the class share sheet", () => {
  const confirmation = native("CaptureConfirmation.swift");
  const approved = "This class stays private. Open Håfa Workouts to confirm its date and review the parts before importing.";
  expect(confirmation.split(approved)).toHaveLength(2);
  expect(confirmation).not.toContain("Class programming stays private");
  const setter = confirmation.slice(confirmation.indexOf("private func setCaptureDetail"), confirmation.indexOf("private func refreshCaptureControls"));
  expect(setter).toContain('capturePrivacy?.text = "This class stays private."');
  expect(setter).toContain('capturePrivacy?.isHidden = text.contains("stays private")');
  // Every detail change goes through the setter, so no state shows two lines or none.
  expect(confirmation).not.toMatch(/captureDetail\?\.text = (?!text)/);
});
// #841: a signed-in share belongs to that account even without an import capability.
it.skipIf(process.platform !== "darwin")("binds shares to the signed-in account without an import capability", () => {
  const directory = mkdtempSync(join(tmpdir(), "hafa-workouts-account-"));
  try {
    writeFileSync(join(directory, "main.swift"), String.raw`import Foundation
let suite = "hafa-workout-account-tests.\(UUID().uuidString)"
let defaults = UserDefaults(suiteName: suite)!
let container = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: container) }
func journal() -> WorkoutsShareDefaults { try! WorkoutsShareDefaults(defaults: defaults, container: container) }
// promoteStage copies these stage fields onto the capture the app recovers.
func share(_ d: WorkoutsShareDefaults) -> [String: Any] {
    let key = "hafaworkoutsShareKey.\(UUID().uuidString)"
    assert(WorkoutsShareStore.beginStage(key, d))
    var stage = journal().dictionary(forKey: key + ".stage")!; stage["key"] = key
    return stage
}
// Legacy fallback: a pre-#845 journal with no accountKey still stamps from sessionKey.
let legacy = journal()
legacy.set(["ownerId": "legacy-owner", "generation": 2, "accountScopeId": "legacy-scope", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(legacy.synchronize())
let legacyShare = share(journal())
assert(legacyShare["ownerId"] as? String == "legacy-owner" && legacyShare["generation"] as? Int == 2)
assert(legacyShare["accountScopeId"] as? String == "legacy-scope" && legacyShare["isPublic"] as? Bool == true)
let resetLegacy = journal()
resetLegacy.removeObject(forKey: WorkoutsShareStore.sessionKey); assert(resetLegacy.synchronize())
// Signed out: no account, no capability. The capture stays accountless and the app asks.
let signedOut = share(journal())
assert(signedOut["ownerId"] == nil && signedOut["generation"] == nil && signedOut["isPublic"] as? Bool == false)
// Signed in to A without AI consent: no capability, but the capture is A's.
assert(WorkoutsShareStore.bindAccount("owner-a", generation: 3, journal()))
let signedIn = share(journal())
assert(signedIn["ownerId"] as? String == "owner-a" && signedIn["generation"] as? Int == 3)
assert(signedIn["accountScopeId"] == nil && signedIn["isPublic"] as? Bool == false)
// A capability left from another account never lends its scope or visibility to A's share.
let stale = journal()
stale.set(["ownerId": "owner-b", "generation": 5, "accountScopeId": "scope-b", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(stale.synchronize())
let mismatched = share(journal())
assert(mismatched["ownerId"] as? String == "owner-a" && mismatched["accountScopeId"] == nil && mismatched["isPublic"] as? Bool == false)
// Same owner with an older generation never lends its scope or visibility either.
let staleGen = journal()
staleGen.set(["ownerId": "owner-a", "generation": 2, "accountScopeId": "scope-old", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(staleGen.synchronize())
let mismatchedGen = share(journal())
assert(mismatchedGen["ownerId"] as? String == "owner-a" && mismatchedGen["generation"] as? Int == 3)
assert(mismatchedGen["accountScopeId"] == nil && mismatchedGen["isPublic"] as? Bool == false)
// A's own capability still adds its scope for the extension's direct import.
let own = journal()
own.set(["ownerId": "owner-a", "generation": 3, "accountScopeId": "scope-a", "isPublic": false], forKey: WorkoutsShareStore.sessionKey)
assert(own.synchronize())
assert(share(journal())["accountScopeId"] as? String == "scope-a")
// Switching to B binds later shares to B; A's capture keeps its owner.
assert(WorkoutsShareStore.bindAccount("owner-b", generation: 5, journal()))
assert(share(journal())["ownerId"] as? String == "owner-b")
assert(journal().dictionary(forKey: (signedIn["key"] as! String) + ".stage")?["ownerId"] as? String == "owner-a")
// Signing out writes an explicit signed-out marker so a lingering capability never stamps a share.
let lingering = journal()
lingering.set(["ownerId": "owner-b", "generation": 5, "accountScopeId": "scope-b", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(lingering.synchronize())
assert(WorkoutsShareStore.bindAccount(nil, generation: 0, journal()))
assert(journal().dictionary(forKey: WorkoutsShareStore.accountKey) != nil)
let afterSignOut = share(journal())
assert(afterSignOut["ownerId"] == nil && afterSignOut["generation"] == nil)
assert(afterSignOut["accountScopeId"] == nil && afterSignOut["isPublic"] as? Bool == false)
// Malformed receipts without valid owner/generation never match via nil == nil.
let malformedSession = journal()
malformedSession.set(["accountScopeId": "scope-malformed", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(malformedSession.synchronize())
let afterMalformed = share(journal())
assert(afterMalformed["ownerId"] == nil && afterMalformed["accountScopeId"] == nil && afterMalformed["isPublic"] as? Bool == false)
// The journal file is excluded from iCloud backup.
let journalURL = container.appendingPathComponent(WorkoutsShareDefaults.journalName)
let excluded = try journalURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
assert(excluded == true)
print("Workouts share account binding passed")
`);
    const binary = join(directory, "test");
    execFileSync("xcrun", ["swiftc", new URL("../modules/hafa-workouts-share/ios/HafaWorkoutsShareStore.swift", import.meta.url).pathname, join(directory, "main.swift"), "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, { encoding: "utf8", timeout: 10000 })).toContain("Workouts share account binding passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);
// #841: teardown atomically clears both receipts in one locked write and never waits behind a remote DELETE.
it.skipIf(process.platform !== "darwin")("tears down both receipts in one locked write and never blocks behind a pending remote DELETE", () => {
  const directory = mkdtempSync(join(tmpdir(), "hafa-workouts-teardown-"));
  try {
    writeFileSync(join(directory, "main.swift"), String.raw`import Foundation
final class CountingDefaults: UserDefaults {
    var syncCount = 0
    override func synchronize() -> Bool {
        syncCount += 1
        return super.synchronize()
    }
}
final class BlockingDeleteProtocol: URLProtocol {
    static let lock = NSLock()
    static var startedCount = 0
    static var capturedAuth: [String] = []
    static var capturedMethods: [String] = []
    static var capturedPaths: [String] = []
    static let started = DispatchSemaphore(value: 0)
    static let release = DispatchSemaphore(value: 0)
    static let finished = DispatchSemaphore(value: 0)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.lock()
        Self.startedCount += 1
        Self.capturedMethods.append(request.httpMethod ?? "")
        Self.capturedPaths.append(request.url?.path ?? "")
        Self.capturedAuth.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
        Self.lock.unlock()
        Self.started.signal()
        DispatchQueue.global().async {
            _ = Self.release.wait(timeout: .now() + 5)
            let response = HTTPURLResponse(url: self.request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocolDidFinishLoading(self)
            Self.finished.signal()
        }
    }
    override func stopLoading() {}
}
func blockingSession() -> URLSession {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [BlockingDeleteProtocol.self]
    return URLSession(configuration: config)
}
let suite = "hafa-workout-teardown-tests.\(UUID().uuidString)"
let defaults = CountingDefaults(suiteName: suite)!
let container = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: container) }
func journal() -> WorkoutsShareDefaults { try! WorkoutsShareDefaults(defaults: defaults, container: container) }
func share() -> [String: Any] {
    let key = "hafaworkoutsShareKey.\(UUID().uuidString)"
    let staged = WorkoutsShareStore.withFileLock(container) {
        WorkoutsShareStore.withJournal(defaults, container) { WorkoutsShareStore.beginStage(key, $0) } ?? false
    } ?? false
    assert(staged)
    return journal().dictionary(forKey: key + ".stage")!
}
var storedToken: String? = "hfws_v1.token-a"
assert(WorkoutsShareStore.bindAccount("owner-a", generation: 3, journal()))
let seedA = journal()
seedA.set(["apiBaseURL": "https://example.test", "ownerId": "owner-a", "generation": 3,
    "accountScopeId": "scope-a", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(seedA.synchronize())

// (a) Consent-only revocation starts a remote DELETE that stays blocked, clears only the capability,
// and returns immediately while preserving owner-a's account binding.
let consentStart = ProcessInfo.processInfo.systemUptime
try WorkoutsShareStore.clearSession(defaults: defaults, container: container, unbindAccount: false,
    readToken: { storedToken }, clearToken: { storedToken = nil },
    revoke: { WorkoutsShareStore.revokeRemoteSession($0, session: blockingSession()) })
assert(ProcessInfo.processInfo.systemUptime - consentStart < 1.0)
assert(BlockingDeleteProtocol.started.wait(timeout: .now() + 2) == .success)
assert(storedToken == nil)
assert(journal().dictionary(forKey: WorkoutsShareStore.sessionKey) == nil)
let unconsentedShare = share()
assert(unconsentedShare["ownerId"] as? String == "owner-a" && unconsentedShare["generation"] as? Int == 3)
assert(unconsentedShare["accountScopeId"] == nil && unconsentedShare["isPublic"] as? Bool == false)

// Still while owner-a's remote DELETE is pending (BlockingDeleteProtocol.release NOT signaled):
// sign-out teardown runs immediately and a staged share is NOT stamped with owner-a.
let teardownDuringDeleteStart = ProcessInfo.processInfo.systemUptime
try WorkoutsShareStore.clearSession(defaults: defaults, container: container, unbindAccount: true,
    readToken: { storedToken }, clearToken: { storedToken = nil },
    revoke: { WorkoutsShareStore.revokeRemoteSession($0, session: blockingSession()) })
assert(ProcessInfo.processInfo.systemUptime - teardownDuringDeleteStart < 1.0)
let afterSignOutDuringDelete = share()
assert(afterSignOutDuringDelete["ownerId"] == nil && afterSignOutDuringDelete["generation"] == nil)
assert(afterSignOutDuringDelete["accountScopeId"] == nil && afterSignOutDuringDelete["isPublic"] as? Bool == false)

// Still while owner-a's remote DELETE is pending: switching to owner-b stamps owner-b, never owner-a.
assert(WorkoutsShareStore.bindAccount("owner-b", generation: 5, journal()))
let switchedDuringDelete = share()
assert(switchedDuringDelete["ownerId"] as? String == "owner-b" && switchedDuringDelete["generation"] as? Int == 5)

// (b) Teardown clears both receipts (accountKey and sessionKey) atomically in one locked write.
storedToken = "hfws_v1.token-b"
let seedB = journal()
seedB.set(["apiBaseURL": "https://example.test", "ownerId": "owner-b", "generation": 5,
    "accountScopeId": "scope-b", "isPublic": true], forKey: WorkoutsShareStore.sessionKey)
assert(seedB.synchronize())

// Failure atomicity: if the journal commit fails, token is revoked and neither receipt is half-cleared on disk.
let journalURL = container.appendingPathComponent(WorkoutsShareDefaults.journalName)
let savedURL = container.appendingPathComponent("saved.plist")
try FileManager.default.moveItem(at: journalURL, to: savedURL)
try FileManager.default.createDirectory(at: journalURL, withIntermediateDirectories: false)
var threw = false
do {
    try WorkoutsShareStore.clearSession(defaults: defaults, container: container, unbindAccount: true,
        readToken: { storedToken }, clearToken: { storedToken = nil },
        revoke: { WorkoutsShareStore.revokeRemoteSession($0, session: blockingSession()) })
} catch { threw = true }
assert(threw && storedToken == nil)
try FileManager.default.removeItem(at: journalURL)
try FileManager.default.moveItem(at: savedURL, to: journalURL)
let intact = journal()
assert(intact.dictionary(forKey: WorkoutsShareStore.accountKey)?["ownerId"] as? String == "owner-b")
assert(intact.dictionary(forKey: WorkoutsShareStore.sessionKey)?["ownerId"] as? String == "owner-b")

// Single locked commit: syncCount increases by 2 (1 defaults sync on lock entry + 1 atomic journal commit for both receipts).
storedToken = "hfws_v1.token-b"
defaults.syncCount = 0
try WorkoutsShareStore.clearSession(defaults: defaults, container: container, unbindAccount: true,
    readToken: { storedToken }, clearToken: { storedToken = nil },
    revoke: { WorkoutsShareStore.revokeRemoteSession($0, session: blockingSession()) })
assert(defaults.syncCount == 2)
assert(storedToken == nil)
assert(BlockingDeleteProtocol.started.wait(timeout: .now() + 2) == .success)
let afterAtomicTeardown = journal()
assert(afterAtomicTeardown.dictionary(forKey: WorkoutsShareStore.sessionKey) == nil)
let marker = afterAtomicTeardown.dictionary(forKey: WorkoutsShareStore.accountKey)
assert(marker != nil && marker?["ownerId"] == nil)
let stagedAfterTeardown = share()
assert(stagedAfterTeardown["ownerId"] == nil && stagedAfterTeardown["generation"] == nil)
assert(stagedAfterTeardown["accountScopeId"] == nil && stagedAfterTeardown["isPublic"] as? Bool == false)

BlockingDeleteProtocol.lock.lock()
assert(BlockingDeleteProtocol.capturedMethods == ["DELETE", "DELETE"])
assert(BlockingDeleteProtocol.capturedPaths == ["/api/v1/workouts/share/session", "/api/v1/workouts/share/session"])
assert(BlockingDeleteProtocol.capturedAuth == ["Bearer hfws_v1.token-a", "Bearer hfws_v1.token-b"])
BlockingDeleteProtocol.lock.unlock()
BlockingDeleteProtocol.release.signal()
BlockingDeleteProtocol.release.signal()
assert(BlockingDeleteProtocol.finished.wait(timeout: .now() + 2) == .success)
assert(BlockingDeleteProtocol.finished.wait(timeout: .now() + 2) == .success)
print("Workouts share atomic teardown and non-blocking DELETE passed")
`);
    const binary = join(directory, "test");
    execFileSync("xcrun", ["swiftc", new URL("../modules/hafa-workouts-share/ios/HafaWorkoutsShareStore.swift", import.meta.url).pathname, join(directory, "main.swift"), "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, { encoding: "utf8", timeout: 15000 })).toContain("Workouts share atomic teardown and non-blocking DELETE passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);
it("refreshes multiline privacy rows for Dynamic Type without retaining the controller in configuration blocks", () => {
  const confirmation = native("CaptureConfirmation.swift");
  expect(confirmation).not.toContain("UISegmentedControl");
  expect(confirmation).toContain("choices.axis = .vertical");
  expect(confirmation).toContain("style.titleLineBreakMode = .byWordWrapping");
  expect(confirmation).toContain("brand.numberOfLines = 0");
  expect(confirmation).toContain("override func traitCollectionDidChange");
  expect(confirmation).toContain("preferredContentSizeCategory != traitCollection.preferredContentSizeCategory");
  const transformer = confirmation.split("UIConfigurationTextAttributesTransformer { attributes in")[1].split("button.configuration = style")[0];
  expect(transformer).toContain("updated.font = font");
  expect(transformer).not.toMatch(/\bself\b/);
  expect(confirmation).toContain('close.addTarget(self, action: #selector(finishConfirmation)');
  expect(confirmation).toContain("guard !captureWriting else { return }");
  expect(confirmation).toContain("controller.captureIsPublic = requested");
});

it.skipIf(process.platform !== "darwin")("bounds a contended capture lock off-main, preserves the journal, and serializes retry before confirmation", () => {
  const directory = mkdtempSync(join(tmpdir(), "hafa-workouts-lock-"));
  try {
    writeFileSync(join(directory, "main.swift"), String.raw`import Foundation
import Darwin
if CommandLine.arguments.count > 1 {
  let fd = open(CommandLine.arguments[1], O_CREAT | O_RDWR, mode_t(0o600))
  precondition(fd >= 0 && flock(fd, LOCK_EX) == 0)
  FileHandle.standardOutput.write(Data("locked\n".utf8))
  Thread.sleep(forTimeInterval: 2)
  flock(fd, LOCK_UN); close(fd)
  exit(0)
}
let container = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
let suite = "hafa-lock-test.\(UUID().uuidString)", key = "capture-test", legacy = "legacy-test"
let defaults = UserDefaults(suiteName: suite)!
defer { defaults.removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: container) }
let initial = try WorkoutsShareDefaults(defaults: defaults, container: container)
initial.set([key, legacy], forKey: WorkoutsShareStore.pending)
initial.set(["captureId": "capture", "ownerId": "owner", "generation": 1, "isPublic": false,
  "visibilityPending": true, "files": [[String: Any]]()], forKey: key + ".capture")
initial.set(["captureId": "legacy", "isPublic": true, "files": [[String: Any]]()], forKey: legacy + ".capture")
assert(initial.synchronize())
let journalURL = container.appendingPathComponent(WorkoutsShareDefaults.journalName)
let before = try Data(contentsOf: journalURL)
let child = Process(), pipe = Pipe()
child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
child.arguments = [container.appendingPathComponent("workouts-share.lock").path]; child.standardOutput = pipe
try child.run()
assert(pipe.fileHandleForReading.readData(ofLength: 7) == Data("locked\n".utf8))
var heartbeat = false, completed = false
let start = ProcessInfo.processInfo.systemUptime
DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { heartbeat = true }
WorkoutsShareStore.performCaptureWrite({
  assert(!Thread.isMainThread)
  return WorkoutsShareStore.withFileLock(container) {
    WorkoutsShareStore.withJournal(defaults, container) { state in
      WorkoutsShareStore.chooseVisibility(key, isPublic: true, confirmed: true, state)
    } ?? false
  } ?? false
}) { saved in
  assert(Thread.isMainThread && !saved && heartbeat)
  assert(ProcessInfo.processInfo.systemUptime - start < 0.9)
  completed = true
}
while !completed && ProcessInfo.processInfo.systemUptime - start < 1 {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
}
assert(completed && heartbeat)
let afterTimeout = try Data(contentsOf: journalURL)
assert(afterTimeout == before) // Timeout never mutates or deletes the capture.
child.waitUntilExit(); assert(child.terminationStatus == 0)
var order = [Int]()
for confirmed in [false, true] {
  WorkoutsShareStore.performCaptureWrite({
    assert(!Thread.isMainThread)
    return WorkoutsShareStore.withFileLock(container) {
      WorkoutsShareStore.withJournal(defaults, container) { state in
        WorkoutsShareStore.chooseVisibility(key, isPublic: true, confirmed: confirmed, tapped: !confirmed, state)
      } ?? false
    } ?? false
  }) { saved in assert(saved && Thread.isMainThread); order.append(confirmed ? 2 : 1) }
}
let retryStart = ProcessInfo.processInfo.systemUptime
while order.count < 2 && ProcessInfo.processInfo.systemUptime - retryStart < 2 {
  RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.01))
}
assert(order == [1, 2])
let reopened = try WorkoutsShareDefaults(defaults: defaults, container: container)
assert(reopened.dictionary(forKey: key + ".capture")?["isPublic"] as? Bool == true)
assert(reopened.dictionary(forKey: key + ".capture")?["discoverTapped"] as? Bool == true)
assert(reopened.dictionary(forKey: key + ".capture")?["visibilityPending"] as? Bool == false)
assert(reopened.dictionary(forKey: key + ".capture")?["ownerId"] as? String == "owner")
let readyLegacy = WorkoutsShareStore.readyCaptures(reopened)?.last
assert(readyLegacy?["captureId"] as? String == "legacy" && readyLegacy?["isPublic"] as? Bool == false) // Older receipts stay readable, privately.
print("Bounded off-main capture contention and ordered retry passed")
`);
    const binary = join(directory, "test");
    execFileSync("xcrun", ["swiftc", new URL("../modules/hafa-workouts-share/ios/HafaWorkoutsShareStore.swift", import.meta.url).pathname,
      join(directory, "main.swift"), "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, { encoding: "utf8", timeout: 10000 })).toContain("Bounded off-main capture contention and ordered retry passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);
it.skipIf(process.platform !== "darwin")("generated native captures receive distinct interpolated UUID keys", () => {
  const stock = require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
    .getShareExtensionViewControllerContent("hafaworkouts", "group.com.shimizutechnology.hafaworkouts", true);
  const declaration = transform(stock).split("\n").find((line: string) => line.includes("let sharedKey:"));
  const directory = mkdtempSync(join(tmpdir(), "hafa-share-keys-"));
  try {
    const main = join(directory, "main.swift"), binary = join(directory, "test");
    writeFileSync(main, `import Foundation\nstruct Capture { ${declaration} }\nlet a = Capture(), b = Capture()\nassert(a.sharedKey != b.sharedKey)\nprint("Distinct capture keys passed")`);
    execFileSync("xcrun", ["swiftc", main, "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, { encoding: "utf8" })).toContain("Distinct capture keys passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);

it.skipIf(process.platform !== "darwin")("accepts Safari PDF and webpage providers while refusing five shared photos", () => {
  const config = require("@expo/config").getConfig(new URL("..", import.meta.url).pathname).exp;
  const share = config.plugins.find((entry: unknown) => Array.isArray(entry) && entry[0] === "expo-share-intent");
  const info = require("@expo/plist").default.parse(require("expo-share-intent/plugin/build/ios/writeIosShareExtensionFiles.js")
    .getShareExtensionInfoContent("Workouts", "com.example.workouts", share[1]));
  expect(info.NSExtension.NSExtensionAttributes.NSExtensionJavaScriptPreprocessingFile).toBe("ShareExtensionPreprocessor");
  const rule = info.NSExtension.NSExtensionAttributes.NSExtensionActivationRule;
  expect(typeof rule).toBe("string");
  expect(rule).not.toContain("TRUEPREDICATE");
  const directory = mkdtempSync(join(tmpdir(), "workouts-share-activation-"));
  try {
    writeFileSync(join(directory, "rule.txt"), rule);
    writeFileSync(join(directory, "main.swift"), `import Foundation
let rule = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
let predicate = NSPredicate(format: rule)
func payload(_ providers: [[String]], items: Int = 1) -> [String: Any] {
  ["extensionItems": Array(repeating: ["attachments": providers.map {
    ["registeredTypeIdentifiers": $0]
  }], count: items)]
}
func items(_ providers: [[[String]]]) -> [String: Any] {
  ["extensionItems": providers.map { ["attachments": $0.map { ["registeredTypeIdentifiers": $0] }] }]
}
let image = ["public.heic", "public.file-url"]
let cases: [([String: Any], Bool)] = [
  (items([[["com.adobe.pdf"]], [["public.url"]]]), true),
  (items([[["public.url"]], [["com.adobe.pdf", "public.file-url"]]]), true),
  (items([[["com.adobe.pdf"]], [["com.adobe.pdf"]]]), false),
  (items([[["com.adobe.pdf"]], [image]]), false),
  (items([[["com.adobe.pdf"]], [["public.url"]], [["public.url"]]]), false),
  (payload([["com.adobe.pdf", "public.file-url"]]), true),
  (payload([["com.apple.property-list"]]), true),
  (payload([["public.url", "public.plain-text"]]), true),
  (payload([["public.plain-text"]]), true),
  (payload(Array(repeating: image, count: 4)), true),
  (payload(Array(repeating: image, count: 5)), false),
  (payload([image, ["com.adobe.pdf"]]), false),
  (payload([["com.adobe.pdf"], ["com.adobe.pdf"]]), false),
  (payload([["public.data"]]), false),
  (payload([["public.movie"]]), false),
  (payload([image], items: 2), false),
  (payload([]), false),
]
for (input, expected) in cases { precondition(predicate.evaluate(with: input) == expected) }
print("Bounded PDF, webpage and four-photo activation passed")
`);
    const binary = join(directory, "test");
    execFileSync("xcrun", ["swiftc", join(directory, "main.swift"), "-o", binary], { timeout: 60000 });
    expect(execFileSync(binary, [join(directory, "rule.txt")], { encoding: "utf8" }))
      .toContain("Bounded PDF, webpage and four-photo activation passed");
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90000);
it("rejects a preprocessed PDF before saving a URL-only capture, but keeps delivered PDF bytes", () => {
  const loader = native("CaptureProviderLoader.swift");
  expect(loader).toContain('if results["contentType"] as? String == "application/pdf"');
  expect(loader.indexOf('sharedPDFPage = true')).toBeLessThan(loader.indexOf('let source = results["baseURI"]'));
  expect(loader).toContain('sharedPDFPage && !sharedMedia.contains(where: { $0.mimeType == "application/pdf" })');
  expect(loader).toContain("Save this PDF to Files, then share or pick it in Håfa Workouts.");
  expect(loader.indexOf('if sharedPDFPage &&')).toBeLessThan(loader.indexOf('try redirectToHostApp(type: .media)'));
});
