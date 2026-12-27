#if os(iOS)
  import SwiftUI
  import UniformTypeIdentifiers

  /// Takes a picture or a clip to bring into Studio.
  struct Camera: UIViewControllerRepresentable {
    let type: UTType
    let took: (Result<BroughtFile, Error>) -> Void
    @Environment(\.dismiss) private var dismiss

    static var here: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
      let camera = UIImagePickerController()
      camera.sourceType = .camera
      camera.mediaTypes = [type.identifier]
      camera.videoQuality = .typeHigh
      camera.delegate = context.coordinator
      return camera
    }

    func updateUIViewController(_ camera: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
      private let camera: Camera
      init(_ camera: Camera) { self.camera = camera }

      func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        camera.dismiss()
        camera.took(
          Result {
            if let clip = info[.mediaURL] as? URL { return try BroughtFile(copying: clip) }
            guard let picture = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.95) else { throw CocoaError(.fileReadUnknown) }
            return try BroughtFile(picture, name: "Photo.jpg")
          })
      }

      func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { camera.dismiss() }
    }
  }
#endif
