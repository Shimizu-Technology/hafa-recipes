const { withBaseMod, withInfoPlist } = require("@expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");
const plist = require("@expo/plist").default;
const { createHash } = require("node:crypto");
const lockSource = fs.readFileSync(path.join(__dirname, "../modules/hafa-baby-care/ios/BabyAppGroupLock.swift"), "utf8").trim();
const storeSource = fs
  .readFileSync(path.join(__dirname, "../modules/hafa-baby-share/ios/BabyShareStore.swift"), "utf8")
  .trim();
const payloadSource = fs.readFileSync(path.join(__dirname, "../modules/hafa-baby-share/ios/BabySharePayload.swift"), "utf8").trim();
const sessionSource = fs.readFileSync(path.join(__dirname, "../modules/hafa-baby-share/ios/BabyShareSession.swift"), "utf8").trim();
const sheetSource = ["HafaShareContent.swift", "HafaShareKit.swift", "BabyShareSheetState.swift", "BabyShareWords.swift", "BabyShareTheme.swift"]
  .map((file) => fs.readFileSync(path.join(__dirname, file), "utf8").trim())
  .join("\n");
// The extension can't read the app's bundle. These and the card's mark are its only assets, about 235 KB.
const shareFonts = [
  "@expo-google-fonts/newsreader/500Medium/Newsreader_500Medium.ttf",
  "@expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.ttf",
  "@expo-google-fonts/dm-sans/600SemiBold/DMSans_600SemiBold.ttf",
];
const keychain = "$(AppIdentifierPrefix)com.shimizutechnology.hafababy.share";
const storeMarker = "// HAFA BABY SHARED STORE v1 SHA256 ";
const helper = fs.readFileSync(path.join(__dirname, "BabySharePreprocessing.swift"), "utf8").trim();
const helperStart = "// BEGIN HAFA BABY SAFARI DECODER v1";
const helperEnd = "// END HAFA BABY SAFARI DECODER v1";
const lifecycleStart = "  // BEGIN HAFA BABY PRESENTED SHARE v1";
const lifecycleEnd = "  // END HAFA BABY PRESENTED SHARE v1";
const upstreamLifecycle = `  override func viewDidLoad() {
    super.viewDidLoad()
    if hideView {
      view.backgroundColor = .clear
      view.isOpaque = false
      handleViewLoad()
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if !hideView {
      handleViewLoad()
    }
  }

`;
const presentedLifecycle = `${lifecycleStart}
  private var babyShareStarted = false
  private var babyStaged = false
  private var babySheetClosed = false
  // A compact card over the app she shared from, not a full-height page.
  override func awakeFromNib() {
    super.awakeFromNib()
    modalPresentationStyle = .overFullScreen
  }
  override func viewDidLoad() {
    super.viewDidLoad()
    // Painted before anything else can take time, so no share ever sits on a blank card.
    showBabySheet(.saving)
    // Acquire the privacy epoch before presentation or any provider work.
    _ = prepareBabyShare()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    // Completion must wait for the source app's share presentation to finish.
    // A failed early preparation must never retry with a newer privacy epoch.
    guard !babyShareStarted, babyProducer != nil else { return }
    babyShareStarted = true
    babyWatchProvider()
    handleViewLoad()
  }
  // A provider that never answers gets nowhere else, since everything after it waits for publication.
  private func babyWatchProvider() {
    DispatchQueue.main.asyncAfter(deadline: .now() + BabyShareSheetState.stillWorkingAfter) { [weak self] in
      guard let self, !self.babyStaged, !self.captureConfirmationFinished, !self.babySheetClosed else { return }
      self.showBabySheet(.stillWorking)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + BabyShareSheetState.giveUpAfter) { [weak self] in
      guard let self, !self.babyStaged, !self.captureConfirmationFinished, !self.babySheetClosed else { return }
      self.captureConfirmationFinished = true
      self.abortBabyShare()
      self.showBabySheet(.failed)
    }
  }
  // Every way of closing the card. Only Cancel before Save deletes what was staged: a provider answering late then finds its
  // capture retired. Once Save has started nothing here deletes, and while its write is under way closing waits.
  private func finishConfirmation() {
    guard !babySheetClosed, !babyPublishing else { return }
    babySheetClosed = true
    captureConfirmationFinished = true
    if !babySaveStarted { abortBabyShare() }
    closeBabyCard { [weak self] in self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil) }
  }
  private var babySaveStarted = false
  // Her explicit choice after a failed Save: the one way, other than Cancel, that deletes what was staged. Decided under the
  // store lock, so if the app finished it first she's told so instead of the card closing as if it had gone.
  private func discardBabyShare() {
    guard !babySheetClosed, !babyPublishing, !babyPublishInFlight, let producer = babyProducer else { return }
    // A removal that fails keeps the card open: closing now would leave the marked Save for the app to finish.
    switch try? producer.storage.discard(producer.capture) {
    case .alreadySaved?: babyAlreadySaved()
    case .discarded?, .gone?: finishConfirmation()
    case nil: babyDiscardFailed()
    }
  }
  // Closing waits while true. False again at the write's first answer, or once it's been slow for too long.
  private var babyPublishing = false
  // The write itself, until it really returns: there's never a second one while the first may still land.
  private var babyPublishInFlight = false
  // Save is marked on the phone. Only then can anything promise the app will finish it.
  private var babyIntentDurable = false
  // Save in two steps, off the main thread: mark it, then publish it. \`report\` is called on the main thread with the first
  // answer (kept, failed, notKept, gone, slow or slowUnmarked), and after a slow one again only to correct what it said: slow
  // becomes a promise once the mark is down, and a mark that failed late says so. A late publish answer isn't reported.
  @discardableResult
  private func publishBabyCapture(collection: String?, then report: @escaping (BabyShareSheetState.Publication) -> Void) -> Bool {
    guard let producer = babyProducer, let payload = babyPayload, !babyPublishing, !babyPublishInFlight, !babySheetClosed else { return false }
    babySaveStarted = true
    babyPublishing = true
    babyPublishInFlight = true
    babyIntentDurable = false
    var answered = false
    let answer = { [weak self] (result: BabyShareSheetState.Publication) in
      answered = true
      self?.babyPublishing = false
      report(result)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + BabyShareSheetState.publishTimeout) { [weak self] in
      guard let self, !answered else { return }
      answer(self.babyIntentDurable ? .slow : .slowUnmarked)
    }
    babyPublishOffMain({
      do { try producer.storage.intendPublish(payload, capture: producer.capture, collection: collection); return .kept }
      catch BabyShareStore.Failure.stale { return .gone }
      catch { return .notKept }
    }) { [weak self] marked in
      guard let self else { return }
      guard marked == .kept else {
        self.babyPublishInFlight = false
        return answered ? report(marked) : answer(marked)
      }
      self.babyIntentDurable = true
      if answered { report(.slow) }
      self.babyPublishOffMain({
        do { try producer.storage.publish(payload, capture: producer.capture, collection: collection); return .kept }
        catch BabyShareStore.Failure.stale { return .gone }
        catch { return .failed }
      }) { [weak self] result in
        self?.babyPublishInFlight = false
        if !answered { answer(result) }
      }
    }
    return true
  }
${lifecycleEnd}

`;
const handler = `  private func handlePrepocessing(content: NSExtensionItem, attachment: NSItemProvider, index: Int)
    async
  {
    // HAFA BABY VALIDATED SAFARI PREPROCESSING v1
    do {
      let item = try await attachment.loadItem(forTypeIdentifier: self.propertyListType, options: nil)
      let page = try BabySharePreprocessing.decode(item, resultsKey: NSExtensionJavaScriptPreprocessingResultsKey)
      guard let attachments = content.attachments, attachments.indices.contains(index)
      else { throw BabySharePreprocessing.InvalidPage.invalid }
      self.sharedWebUrl.append(WebUrl(url: page.url, meta: page.metadata))
      if index == attachments.count - 1 {
        let encoded = try JSONEncoder().encode(self.sharedWebUrl)
        try stageBabyPayload(encoded)
        self.redirectToHostApp(type: .weburl)
      }
    } catch {
      // Provider failures and malformed input must never log private page data.
      self.abortBabyShare()
      self.dismissWithError(message: "Could not read this shared page. Try sharing its link again.")
    }
  }

`;

const imageHelper = fs.readFileSync(path.join(__dirname, "BabyShareImageBatch.swift"), "utf8").trim();
const imageHandler =
  "  " + fs.readFileSync(path.join(__dirname, "BabyShareImageHandler.swift"), "utf8").trim() + "\n\n";
const imageBatchGuard = `      // HAFA BABY HOMOGENEOUS SHARE INPUTS v1
      guard !attachments.isEmpty,
        attachments.count == 1 || (attachments.count <= 4 && attachments.allSatisfy({
          $0.hasItemConformingToTypeIdentifier(self.imageContentType)
        }))
      else {
        showBabyProblem(attachments.allSatisfy({ $0.hasItemConformingToTypeIdentifier(self.imageContentType) }) ? .tooManyPhotos : .oneAtATime)
        return
      }
`;
function normalizedMethod(text) {
  return text
    .replace(/^[ \t]*userDefaults\?\.set\(self\.babyCaptureId, forKey: "babyCaptureId"\)\r?\n/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
function replaceKnownMethod(text, start, end, expectedHash, replacement) {
  if (text.split(start).length !== 2 || text.split(end).length !== 2)
    throw Error("Håfa Baby image share method shape changed; refusing unsafe generation.");
  const first = text.indexOf(start),
    last = text.indexOf(end);
  if (last <= first) throw Error("Håfa Baby image share method order changed.");
  const original = text.slice(first, last);
  if (original === replacement) return text;
  if (
    ![
      expectedHash,
      "2f317a71ac29d14b5bba4c0b63f26f69c10021ffa0d290d4d61c983d76085a58",
      "789420d21f7eacd5f083ca79a291d8e75474ba2746c7f76854cacc252650c3ff",
    ].includes(createHash("sha256").update(normalizedMethod(original)).digest("hex"))
  )
    throw Error("Håfa Baby image share method changed; refusing unsafe generation.");
  return text.slice(0, first) + replacement + text.slice(last);
}
function patchImageSharing(text) {
  const start = "  private func handleViewLoad()",
    end = "  private func handleVCard(";
  if (text.split(start).length !== 2 || text.split(end).length !== 2)
    throw Error("Håfa Baby image share entry changed; refusing unsafe generation.");
  const first = text.indexOf(start),
    last = text.indexOf(end);
  if (last <= first) throw Error("Håfa Baby image share entry order changed.");
  const loop = text.slice(first, last),
    call = "          await handleImages(content: content, attachment: attachment, index: index)\n";
  const original = loop.replace(imageBatchGuard, "").replace(call + "          return\n", call);
  if (
    createHash("sha256").update(normalizedMethod(original)).digest("hex") !==
    "749ec09c2ac24ba82e2c4c642414fa2f22de591d86089bcdb91ff9e6a8fded9b"
  )
    throw Error("Håfa Baby image share entry changed; refusing unsafe generation.");
  const joined = original
    .replace("      for (index, attachment)", imageBatchGuard + "      for (index, attachment)")
    .replace(call, call + "          return\n");
  text = text.slice(0, first) + joined + text.slice(last);
  text = replaceKnownMethod(
    text,
    "  private func handleImages(",
    "  private func documentDirectoryPath(",
    "545ae0b66e71370b74d3dcad46e728b357c577e5ff76ec2f649491f0bbcc0f8d",
    imageHandler
  );
  const begin = "// BEGIN HAFA BABY IMAGE BATCH v1",
    finish = "// END HAFA BABY IMAGE BATCH v1";
  const block = `${begin}\n${imageHelper}\n${finish}`;
  if (text.includes(begin) || text.includes(finish)) {
    if (text.split(begin).length !== 2 || text.split(finish).length !== 2 || !text.includes(block))
      throw Error("Håfa Baby image share helper changed; refusing partial generation.");
  } else text = text.trimEnd() + "\n\n" + block + "\n";
  const normalization = fs.readFileSync(path.join(__dirname, "BabyShareImageNormalization.swift"), "utf8").trim();
  const normalizationStart = "// BEGIN HAFA BABY IMAGE NORMALIZATION v1";
  const normalizationEnd = "// END HAFA BABY IMAGE NORMALIZATION v1";
  const normalizationBlock = `${normalizationStart}\n${normalization}\n${normalizationEnd}`;
  if (text.includes(normalizationStart) || text.includes(normalizationEnd)) {
    if (
      text.split(normalizationStart).length !== 2 ||
      text.split(normalizationEnd).length !== 2 ||
      !text.includes(normalizationBlock)
    )
      throw Error("Håfa Baby image normalization changed; refusing partial generation.");
  } else text = text.trimEnd() + "\n\n" + normalizationBlock + "\n";
  for (const dependency of ["ImageIO", "UniformTypeIdentifiers"])
    if (!text.includes(`import ${dependency}\n`))
      text = text.replace("import MobileCoreServices\n", `import MobileCoreServices\nimport ${dependency}\n`);
  return text;
}

function patchNonImageStaging(text) {
  let destinations = 0;
  text = text.replace(
    /let newPath = FileManager\.default\s+\.containerURL\(\s+forSecurityApplicationGroupIdentifier: self\.hostAppGroupIdentifier\)!\s+\.appendingPathComponent\(newName\)/g,
    () => {
      destinations++;
      return `guard let directory = self.babyProducer?.capture.directory else {
      self.dismissWithError(message: "Could not prepare this share. Try sharing it again.")
      return
    }
    let newPath = directory.appendingPathComponent(newName)`;
    }
  );
  if (destinations !== 2) throw Error("Håfa Baby nonimage staging changed; refusing unsafe generation.");
  const thumbnail = `let path = FileManager.default
      .containerURL(forSecurityApplicationGroupIdentifier: self.hostAppGroupIdentifier)!
      .appendingPathComponent("\\(fileName).jpg")`;
  if (text.split(thumbnail).length !== 2)
    throw Error("Håfa Baby thumbnail staging changed; refusing unsafe generation.");
  text = text.replace(
    thumbnail,
    `let path = url.deletingLastPathComponent().appendingPathComponent("\\(fileName).jpg")`
  );
  const screenshot =
    "guard let containerURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: self.hostAppGroupIdentifier) else {";
  if (text.split(screenshot).length !== 2)
    throw Error("Håfa Baby screenshot staging changed; refusing unsafe generation.");
  text = text.replace(screenshot, "guard let containerURL = self.babyProducer?.capture.directory else {");
  const copy = "let copied = Self.copyFile(at: url, to: newPath)";
  if (text.split(copy).length !== 3) throw Error("Håfa Baby nonimage copy changed; refusing unsafe generation.");
  // Under the API's own name, since Apple's resolver answers audio/x-m4a for .m4a and audio/vnd.wave for .wav, which it refuses.
  const resolved = "let mimeType = url.mimeType(ext: fileExtension)";
  if (text.split(resolved).length !== 3) throw Error("Håfa Baby file type changed; refusing unsafe generation.");
  text = text.replaceAll(
    resolved,
    `let resolvedMime = url.mimeType(ext: fileExtension)
    let mimeType = BabyShareSheetState.canonicalMime(resolvedMime, name: fileName) ?? resolvedMime`
  );
  // Refused before copying where the size is known, and after where it wasn't.
  text = text.replaceAll(
    copy,
    `guard self.babyFileFits(name: fileName, mimeType: mimeType, size: fileSize) else { return }
    ${copy}
    guard copied else {
      self.abortBabyShare()
      self.dismissWithError(message: "Could not read this shared file. Try sharing it again.")
      return
    }
    guard self.babyFileFits(name: fileName, mimeType: mimeType, size: self.getFileSize(from: newPath)) else { return }`
  );
  const metadata = `            else {
              return
            }
            self.sharedMedia.append(sharedFile)`;
  if (text.split(metadata).length !== 2) throw Error("Håfa Baby video metadata changed; refusing unsafe generation.");
  text = text.replace(
    metadata,
    `            else {
              self.abortBabyShare()
              self.dismissWithError(message: "Could not read this shared video. Try sharing it again.")
              return
            }
            self.sharedMedia.append(sharedFile)`
  );
  const privateLog = '      NSLog("Cannot copy item at \\(srcURL) to \\(dstURL): \\(error)")';
  if (text.split(privateLog).length !== 2) throw Error("Håfa Baby copy failure changed; refusing unsafe generation.");
  return text.replace(privateLog, "      // Failed and cancelled shares must not log private provider paths.");
}

function patchShareController(text) {
  if (text.includes(storeMarker)) {
    const parts = text.split(storeMarker);
    if (
      parts.length !== 2 ||
      parts[1].trim() !== createHash("sha256").update(parts[0]).digest("hex") ||
      !parts[0].includes(storeSource) || !parts[0].includes(lockSource)
    )
      throw Error("Håfa Baby shared store changed; refusing partial generation.");
    if (!parts[0].includes(presentedLifecycle))
      throw Error("Håfa Baby share lifecycle changed; run a clean prebuild before generating.");
    if (!parts[0].includes(sheetSource)) throw Error("Håfa Baby share sheet changed; run a clean prebuild before generating.");
    return text;
  }
  const lifecycleFirst = text.indexOf("  override func viewDidLoad()"),
    lifecycleLast = text.indexOf("  private func handleViewLoad()");
  if (
    text.split("  override func viewDidLoad()").length !== 2 ||
    text.split("  override func viewDidAppear(").length !== 2 ||
    lifecycleLast <= lifecycleFirst ||
    normalizedMethod(text.slice(lifecycleFirst, lifecycleLast)) !== normalizedMethod(upstreamLifecycle)
  )
    throw Error("Håfa Baby share lifecycle changed; refusing unsafe generation.");
  text = text.slice(0, lifecycleFirst) + presentedLifecycle + text.slice(lifecycleLast);
  const start = "  private func handlePrepocessing(";
  const end = "  private func handlePkPass(";
  if (text.split(start).length !== 2 || text.split(end).length !== 2)
    throw Error("Håfa Baby Safari share handler shape changed; review expo-share-intent before generating.");
  const first = text.indexOf(start),
    last = text.indexOf(end);
  if (last <= first) throw Error("Håfa Baby Safari share handler order changed.");
  const original = text.slice(first, last);
  if (original !== handler) {
    // Ignore our older capture-receipt insertion and whitespace, but pin all
    // actual upstream statements so an SDK change cannot silently skip this fix.
    const hash = createHash("sha256").update(normalizedMethod(original)).digest("hex");
    if (
      ![
        "fedc89cfcec83c0ad18164e90bb89aa8f44db773721f32221fad88ebf9f1715e",
        "2aeac55424ac669475901370b9b35d560d233f1dc4c917c6a76299fa842e6e05",
      ].includes(hash)
    )
      throw Error("Håfa Baby Safari share handler changed; refusing unsafe generation.");
    text = text.slice(0, first) + handler + text.slice(last);
  }
  const block = `${helperStart}\n${helper}\n${helperEnd}`;
  if (text.includes(helperStart) || text.includes(helperEnd)) {
    if (text.split(helperStart).length !== 2 || text.split(helperEnd).length !== 2 || !text.includes(block))
      throw Error("Håfa Baby Safari decoder changed; refusing partial generation.");
  } else text = text.trimEnd() + "\n\n" + block + "\n";

  const receipt = "  private let babyCaptureId = UUID().uuidString";
  if (!text.includes(receipt)) {
    const key = 'let sharedKey: String = "hafababyShareKey"';
    if (text.split(key).length !== 2) throw Error("Håfa Baby share key changed.");
    text = text.replace(key, key + "\n" + receipt);
  }
  text = text.replace(
    /(?:[ \t]*userDefaults\?\.set\(self\.babyCaptureId, forKey: "babyCaptureId"\)\n)?([ \t]*)userDefaults\?\.synchronize\(\)/g,
    (_, indent) =>
      `${indent}userDefaults?.set(self.babyCaptureId, forKey: "babyCaptureId")\n${indent}userDefaults?.synchronize()`
  );
  const protection =
    "try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: dstURL.path)";
  if (!text.includes(protection))
    text = text.replace(
      "try FileManager.default.copyItem(at: srcURL, to: dstURL)",
      "try FileManager.default.copyItem(at: srcURL, to: dstURL)\n      " + protection
    );
  text = patchImageSharing(text);
  // Every remaining upstream publisher participates in the same transaction.
  let publishers = 0;
  text = text.replace(
    /let userDefaults = UserDefaults\(suiteName: self\.hostAppGroupIdentifier\)\s+userDefaults\?\.set\(([^\n]+), forKey: self\.sharedKey\)\s+userDefaults\?\.set\(self\.babyCaptureId, forKey: "babyCaptureId"\)\s+userDefaults\?\.synchronize\(\)/g,
    (_, payload) => {
      publishers++;
      return `guard self.stageBabyShare(${payload}) else { return }`;
    }
  );
  if (publishers !== 4 || /userDefaults\??\.set\([^\n]+forKey: self\.sharedKey\)/.test(text))
    throw Error("Håfa Baby share publication changed; refusing unsafe generation.");
  const methods = `
  private var babyProducer: (storage: BabyShareStore, capture: BabyShareStore.Capture)?
  private func prepareBabyShare() -> Bool {
    if babyProducer != nil { return true }
    do {
      let storage = try babyShareStore()
      babyProducer = (storage, try storage.begin(id: self.babyCaptureId))
      return true
    } catch {
      self.dismissWithError(message: "Could not prepare this share. Try sharing it again.")
      return false
    }
  }
  private func abortBabyShare() {
    if let producer = babyProducer { try? producer.storage.abort(producer.capture) }
  }
  // Held until she saves. Its files are already in the capture's own folder, which closing without Save removes.
  private func stageBabyPayload(_ raw: Any) throws {
    guard babyProducer != nil else { throw BabyShareStore.Failure.stale }
    let caption = (self.extensionContext?.inputItems.first as? NSExtensionItem)?.attributedContentText?.string ?? ""
    babyPayload = try BabySharePayload.merging(raw, caption: caption)
  }
  private func babyShareStore() throws -> BabyShareStore {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: self.hostAppGroupIdentifier),
      let defaults = UserDefaults(suiteName: self.hostAppGroupIdentifier) else { throw BabyShareStore.Failure.unavailable }
    return BabyShareStore(container: container, defaults: defaults, sharedKey: self.sharedKey)
  }
  private func stageBabyShare(_ raw: Any?) -> Bool {
    do {
      guard let raw else { throw BabyShareStore.Failure.invalid }
      try stageBabyPayload(raw)
      return true
    } catch {
      self.abortBabyShare()
      self.dismissWithError(message: "Could not save this share. Try sharing it again.")
      return false
    }
  }
`;
  const linkHandler = fs.readFileSync(path.join(__dirname, "BabyShareLinkHandler.swift"), "utf8");
  text = text.replace(receipt, receipt + methods + "\n" + linkHandler);
  const entry = "  private func handleViewLoad() {\n";
  if (text.split(entry).length !== 2) throw Error("Håfa Baby producer entry changed; refusing unsafe generation.");
  text = text.replace(entry, entry + "    guard prepareBabyShare() else { return }\n");
  text = patchNonImageStaging(text);
  const linkEntry = `      if attachments.allSatisfy({ $0.hasItemConformingToTypeIdentifier(self.urlContentType) ||
        $0.hasItemConformingToTypeIdentifier(self.textContentType) }) {
        await self.handleBabyLinks(attachments, content: content)
        return
      }
`;
  text = text.replace(imageBatchGuard, linkEntry + imageBatchGuard);
  const redirectFirst = text.indexOf("  private func dismissWithError("),
    redirectLast = text.indexOf("  enum RedirectType", redirectFirst);
  if (redirectFirst < 0 || redirectLast < 0) throw Error("Baby share redirect changed; refusing host-app launch.");
  // Pinned, because this is where a raw "Error" alert and the private text it carried used to come from.
  const redirectAt = text.indexOf("  private func redirectToHostApp(type: RedirectType) {");
  if (createHash("sha256").update(normalizedMethod(text.slice(redirectFirst, redirectAt))).digest("hex") !== "05810e7520c1effcdb5934cc1116cbc7c7e8fd0413d412ed43f99b54769b771a")
    throw Error("Håfa Baby share alert changed; refusing unsafe generation.");
  const confirmation = fs.readFileSync(path.join(__dirname, "BabyCaptureConfirmation.swift"), "utf8");
  text = text.slice(0, redirectFirst) + confirmation + "\n" + text.slice(redirectLast);
  const unhandled = 'dismissWithError(message: "content type not handle \\(String(describing: content)))")';
  if (text.split(unhandled).length !== 2) throw Error("Håfa Baby share entry changed; refusing unsafe generation.");
  text = text.replace(unhandled, "showBabyProblem(.unsupported)");
  // What people share is private. Nothing here writes it, or a path to it, to the system log.
  text = text.replace(/^[ \t]*NSLog\(.*\)[ \t]*\n/gm, "");
  if (text.includes("NSLog(")) throw Error("Håfa Baby share logging changed; refusing unsafe generation.");
  text = text.trimEnd() + "\n\n" + lockSource + "\n" + storeSource + "\n" + payloadSource + "\n" + sessionSource + "\n" + sheetSource + "\n";
  return text + storeMarker + createHash("sha256").update(text).digest("hex") + "\n";
}
const shareMark = path.join(__dirname, "HafaMark.png");
/** The share row reads the extension's own name, and the card needs its fonts listed. */
function shareInfo(values) {
  return { ...values, CFBundleDisplayName: "Håfa Baby", UIAppFonts: shareFonts.map((font) => path.basename(font)) };
}
function addShareFonts(project, root) {
  // The project keeps some of these names in quotes and some not, depending on who wrote them.
  const named = (rows, name) => Object.keys(rows).find((key) => !key.endsWith("_comment") && String(rows[key]?.name).replace(/"/g, "") === name);
  const objects = project.hash.project.objects,
    target = named(objects.PBXNativeTarget, "ShareExtension"), group = named(objects.PBXGroup, "ShareExtension");
  if (!target || !group) throw Error("Håfa Baby share extension target changed; refusing unsafe generation.");
  for (const font of shareFonts) {
    const name = path.basename(font);
    fs.copyFileSync(require.resolve(font), path.join(root, "ShareExtension", name));
    project.addResourceFile(name, { target, lastKnownFileType: "file" }, group);
  }
  fs.copyFileSync(shareMark, path.join(root, "ShareExtension", "HafaMark.png"));
  project.addResourceFile("HafaMark.png", { target, lastKnownFileType: "image.png" }, group);
}
/** The extension runs BabyShareStore too: App Group defaults, and the made date of each waiting share's folder. */
function sharePrivacy(values) {
  return { ...values, NSPrivacyAccessedAPITypes: [
    { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults", NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"] },
    { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp", NSPrivacyAccessedAPITypeReasons: ["C617.1"] },
  ] };
}
module.exports = (config) => {
  for (const extension of config.extra?.eas?.build?.experimental?.ios?.appExtensions ?? [])
    if (extension.targetName === "ShareExtension")
      extension.entitlements = {
        ...extension.entitlements,
        "com.apple.developer.default-data-protection": "NSFileProtectionComplete",
        "keychain-access-groups": [keychain],
      };
  config = withInfoPlist(config, (mod) => { mod.modResults.BabyShareKeychainGroup = keychain; return mod; });
  config = withBaseMod(config, { platform: "ios", mod: "entitlements", isProvider: false, isIntrospective: true,
    action: async (mod) => {
      mod = await mod.modRequest.nextMod(mod);
      mod.modResults["keychain-access-groups"] = [...new Set([...(mod.modResults["keychain-access-groups"] ?? []), keychain])];
      return mod;
    } });
  return withBaseMod(config, {
    platform: "ios",
    mod: "xcodeproj",
    isProvider: false,
    action: async (mod) => {
      mod = await mod.modRequest.nextMod(mod);
      const root = mod.modRequest.platformProjectRoot;
      const source = path.join(root, "ShareExtension", "ShareViewController.swift");
      if (!fs.existsSync(source))
        throw Error("Håfa Baby share extension was not generated. Keep this plugin after expo-share-intent.");
      const text = patchShareController(fs.readFileSync(source, "utf8"));
      fs.writeFileSync(source, text);
      const entitlements = path.join(root, "ShareExtension", "ShareExtension.entitlements");
      const values = plist.parse(fs.readFileSync(entitlements, "utf8"));
      values["com.apple.developer.default-data-protection"] = "NSFileProtectionComplete";
      values["keychain-access-groups"] = [keychain];
      const info = path.join(root, "ShareExtension", "ShareExtension-Info.plist");
      const infoValues = shareInfo(plist.parse(fs.readFileSync(info, "utf8")));
      infoValues.BabyShareKeychainGroup = keychain;
      fs.writeFileSync(info, plist.build(infoValues));
      const privacy = path.join(root, "ShareExtension", "PrivacyInfo.xcprivacy");
      fs.writeFileSync(privacy, plist.build(sharePrivacy(plist.parse(fs.readFileSync(privacy, "utf8")))));
      addShareFonts(mod.modResults, root);
      fs.writeFileSync(entitlements, plist.build(values));
      return mod;
    },
  });
};

module.exports.patchShareController = patchShareController;
module.exports.shareInfo = shareInfo;
module.exports.sharePrivacy = sharePrivacy;
module.exports.shareFonts = shareFonts;
