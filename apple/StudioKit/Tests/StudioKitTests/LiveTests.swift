import CoreGraphics
import Foundation
import Testing

@testable import StudioKit

/// Runs against a new Studio with `auth.mode: local`, no accounts and `cmd/fake-radiance`, when STUDIO_TEST_URL names it.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["STUDIO_TEST_URL"] != nil))
struct LiveTests {
  @Test(.timeLimit(.minutes(1))) func signsInGeneratesAndUploads() async throws {
    let server = try #require(StudioServer(ProcessInfo.processInfo.environment["STUDIO_TEST_URL"]!))
    let visitor = StudioClient(server: server)
    try await visitor.send(API.postSignInSetUp(body: HttpapiCredentialsInput(password: "a long password", username: "tester")))
    await #expect(throws: StudioError.self) {
      try await visitor.signIn(.password(username: "tester", password: "wrong password"))
    }
    let session = try await visitor.signIn(.password(username: "tester", password: "a long password"))
    let account = StudioAccount(session)

    let job = Task {
      for try await update in account.events.updates() {
        if update == .opened {
          let form = HttpapiJobFormInput(kind: "image", model: "fixture-image", request: StoreJobInputInput(prompt: "a gum tree"))
          try await account.client.send(API.postJobs(body: form))
        }
        if case .event(.jobDone(let job)) = update { return job }
      }
      throw CancellationError()
    }
    #expect(try await job.value.results.isEmpty == false)

    let page = try await account.client.send(API.getMedia())
    let item = try #require(page.items.first)
    let thumb = try await account.images.image(ImageRequest(media: item.id, .thumb, pixels: CGSize(width: 64, height: 64)))
    #expect(thumb.width >= 64 && thumb.height >= 64)

    let file = try await account.client.download(API.getMediaFile(id: String(item.id)))
    let sent = try await account.client.send(API.postMediaImport(files: [UploadFile(file, name: "a \"quoted\" é.png")])) { #expect($0 <= 1) }
    #expect(sent.first?.media != nil && sent.first?.error == nil)
    await #expect(throws: StudioError.refused(status: 404, message: "Item not found")) {
      try await account.client.send(API.getMedia(id: 999_999))
    }

    try await account.client.send(API.postAuthLogout())
    await #expect(throws: StudioError.refused(status: 401, message: "Sign in to Studio")) {
      try await account.client.send(API.getMe())
    }
    // The stream says the same rather than retrying for ever.
    await #expect(throws: StudioError.self) { for try await _ in account.events.updates() {} }
    await account.images.close()
  }
}
