import PhotosUI
import ImageIO
import UniformTypeIdentifiers

// The system owns the originals. Retain only item providers until the editor
// asks for each image. Nothing enters the share extension or its app group.
final class BabyPhotoSelection: NSObject, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  private weak var active: PHPickerViewController?
  private static var staging: URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("ImageManipulator/BabyPhotoSelection", isDirectory: true)
  }
  private var selection: [PHPickerResult] = []
  private var token: String?
  private var finish: (([String]) -> Void)?

  func open(from host: UIViewController?, token: String, finish: @escaping ([String]) -> Void) -> Bool {
    guard let host, host.viewIfLoaded?.window != nil, host.presentedViewController == nil,
          self.token == nil else { return false }
    self.token = token
    self.finish = finish
    var config = PHPickerConfiguration(photoLibrary: .shared())
    config.filter = .images
    config.selection = .ordered
    config.selectionLimit = 0
    config.preferredAssetRepresentationMode = .current
    let picker = PHPickerViewController(configuration: config)
    active = picker
    picker.delegate = self
    picker.presentationController?.delegate = self
    host.present(picker, animated: true)
    return true
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard active === picker else { return }
    let done = { [weak self] in
      guard let self, self.active === picker else { return }
      self.active = nil
      self.selection = results
      let callback = self.finish
      self.finish = nil
      if results.isEmpty { self.token = nil }
      callback?(results.map { $0.assetIdentifier ?? "" })
    }
    if picker.presentingViewController == nil { done() }
    else { picker.dismiss(animated: true, completion: done) }
  }

  func presentationControllerDidDismiss(_ controller: UIPresentationController) {
    if controller.presentedViewController === active { reset() }
  }

  func reset() {
    let callback = finish, picker = active
    active = nil
    selection.removeAll()
    finish = nil
    token = nil
    if picker?.presentingViewController != nil { picker?.dismiss(animated: false) }
    try? FileManager.default.removeItem(at: Self.staging)
    callback?([])
  }

  func close(_ token: String) {
    if self.token == token { reset() }
  }

  func export(_ token: String, index: Int, finish: @escaping (String?) -> Void) {
    guard self.token == token, selection.indices.contains(index) else { return finish(nil) }
    let provider = selection[index].itemProvider
    provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
      // The provider's URL is valid only inside this callback.
      guard let url else { return finish(nil) }
      let jpeg = autoreleasepool { Self.thumbnail(url) }
      DispatchQueue.main.async {
        guard self.token == token, let jpeg else { return finish(nil) }
        do {
          try FileManager.default.createDirectory(at: Self.staging, withIntermediateDirectories: true)
          let file = Self.staging.appendingPathComponent(UUID().uuidString + ".jpg")
          try jpeg.write(to: file, options: [.atomic, .completeFileProtection])
          finish(file.absoluteString)
        } catch { finish(nil) }
      }
    }
  }

  private static func thumbnail(_ url: URL) -> Data? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 2000
    ]
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    return CGImageDestinationFinalize(dest) ? data as Data : nil
  }
}
