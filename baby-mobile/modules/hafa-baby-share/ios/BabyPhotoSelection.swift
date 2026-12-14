import PhotosUI
import ImageIO
import UniformTypeIdentifiers

// The system owns the originals. Retain only item providers until the editor
// asks for each image. Nothing enters the share extension or its app group.
final class BabyPhotoSelection: NSObject, PHPickerViewControllerDelegate {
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
    picker.delegate = self
    host.present(picker, animated: true)
    return true
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    selection = results
    let callback = finish
    finish = nil
    picker.dismiss(animated: true) { callback?(results.map { $0.assetIdentifier ?? "" }) }
  }

  func close(_ token: String) {
    guard self.token == token else { return }
    selection.removeAll()
    finish = nil
    self.token = nil
  }

  func export(_ token: String, index: Int, finish: @escaping (String?) -> Void) {
    guard self.token == token, selection.indices.contains(index) else { return finish(nil) }
    let provider = selection[index].itemProvider
    provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
      // The provider's URL is valid only inside this callback.
      guard let url else { return finish(nil) }
      finish(autoreleasepool { Self.thumbnail(url) })
    }
  }

  private static func thumbnail(_ url: URL) -> String? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 2000
    ]
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
    guard let dest = CGImageDestinationCreateWithURL(file as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
      try? FileManager.default.removeItem(at: file)
      return nil
    }
    return file.absoluteString
  }
}
