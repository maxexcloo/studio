import Foundation

/// Why a request failed, in words to show.
public enum StudioError: LocalizedError, Equatable {
  /// Studio said no. `field` names the part of the request it refused, when it says.
  case refused(status: Int, message: String, field: String? = nil)
  case offline
  case unreachable
  /// Studio answered with something this app can't read, with the details for a log.
  case unreadable(String)

  public var errorDescription: String? {
    switch self {
    case .refused(_, let message, _): message
    case .offline: "You're offline."
    case .unreachable: "Can't reach Studio. Try again in a moment."
    case .unreadable: "Studio sent something this app can't read. Update the app or Studio."
    }
  }

  /// Whether the session has ended, so the account must sign in again.
  public var isSignedOut: Bool {
    if case .refused(401, _, _) = self { true } else { false }
  }
}

/// Talks to one Studio, as one account once it has a token.
public final class StudioClient: Sendable {
  public let server: StudioServer
  private let token: String?
  let configuration: @Sendable () -> URLSessionConfiguration
  private let session: URLSession

  public convenience init(server: StudioServer, token: String? = nil) {
    self.init(server: server, token: token) { .default }
  }

  init(server: StudioServer, token: String?, configuration: @escaping @Sendable () -> URLSessionConfiguration) {
    self.server = server
    self.token = token
    self.configuration = configuration
    session = Self.session(configuration())
  }

  deinit { session.finishTasksAndInvalidate() }

  /// A session of its own, whose requests wait for a connection instead of failing without one.
  func waitingSession() -> URLSession {
    let configuration = configuration()
    configuration.waitsForConnectivity = true
    return Self.session(configuration)
  }

  private static func session(_ configuration: URLSessionConfiguration) -> URLSession {
    // Studio takes a cookie over the token, and the caches here are the only copies sign-out clears.
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.httpAdditionalHeaders = ["User-Agent": userAgent]
    return URLSession(configuration: configuration, delegate: Transfer(), delegateQueue: nil)
  }

  /// Studio names the session by this in Settings › Account.
  private static let userAgent: String = {
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1"
    #if os(macOS)
      return "Studio/\(version) (Mac OS)"
    #else
      var system = utsname()
      uname(&system)
      let machine = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
      let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine
      return "Studio/\(version) (\(model.hasPrefix("iPad") ? "iPad" : "iPhone"))"
    #endif
  }()

  /// The session as the cookie Studio's own pages and AVFoundation sign in with.
  public var cookie: HTTPCookie? {
    guard let token else { return nil }
    // Read as Studio sends it, since a cookie made from properties can't be kept from a page's scripts.
    let secure = server.url.scheme == "https" ? "; Secure" : ""
    let header = "studio_session=\(token); Path=/; HttpOnly; SameSite=Lax\(secure)"
    return HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: server.url).first
  }

  public func urlRequest<Response>(_ request: StudioRequest<Response>) -> URLRequest {
    var result = URLRequest(url: URL(string: request.address, relativeTo: server.url)!.absoluteURL)
    result.httpMethod = request.method
    // A write may convert an upload or start a model before it answers.
    result.timeoutInterval = request.method == "GET" ? 60 : 300
    // A picture elsewhere, such as Civitai's own, never learns the session.
    if let token, let url = result.url, server.owns(url) { result.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return result
  }

  /// Sends a request, reporting how much of an upload has gone, from 0 to 1. Cancelling its task stops
  /// it with a `CancellationError`; every other failure is a `StudioError`.
  @concurrent @discardableResult public func send<Response>(
    _ request: StudioRequest<Response>, progress: (@Sendable (Double) -> Void)? = nil
  ) async throws -> Response {
    var prepared = urlRequest(request)
    var upload: URL?
    var form: URL?
    defer { if let form { try? FileManager.default.removeItem(at: form) } }
    switch request.body {
    case .none: break
    case .json(let value):
      prepared.httpBody = try JSONEncoder().encode(value)
      prepared.setValue("application/json", forHTTPHeaderField: "Content-Type")
    case .file(let file):
      upload = file
      prepared.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    case .form(let files):
      let boundary = UUID().uuidString
      form = try multipart(files, boundary: boundary)
      upload = form
      prepared.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    }
    let transfer = Transfer(progress: progress, roams: prepared.url.map { !server.owns($0) } ?? false)
    let data = try await answered(prepared) { [session, prepared, upload] in
      if let upload { return try await session.upload(for: prepared, fromFile: upload, delegate: transfer) }
      return try await session.data(for: prepared, delegate: transfer)
    }
    do {
      return try Wire.decode(Response.self, from: data)
    } catch {
      throw StudioError.unreadable("\(request.method) \(request.address): \(error)")
    }
  }

  /// Saves a file too large to hold in memory, such as a video, to a temporary file that is the caller's to move.
  @concurrent public func download(_ request: StudioRequest<Data>) async throws -> URL {
    try await saved(urlRequest(request)).file
  }

  /// Saves what one of Studio's own pages links to, with the name Studio gives it.
  @concurrent public func download(from page: URL) async throws -> (file: URL, name: String?) {
    guard server.owns(page) else { throw StudioError.unreachable }
    var request = URLRequest(url: page)
    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return try await saved(request)
  }

  private func saved(_ prepared: URLRequest) async throws -> (file: URL, name: String?) {
    try await answered(prepared) { [session] in
      let (file, response) = try await session.download(for: prepared, delegate: Transfer())
      if (response as? HTTPURLResponse)?.statusCode == 200 { return ((file, response.suggestedFilename), response) }
      defer { try? FileManager.default.removeItem(at: file) }
      throw try Refusal(data: Data(contentsOf: file), response: response)
    }
  }

  /// Tries a request until it is answered, riding out a restart of Studio for 20 seconds where it is safe
  /// to send again: a write that may have been handled is not.
  private func answered<Value>(_ request: URLRequest, _ attempt: () async throws -> (Value, URLResponse)) async throws -> Value {
    let repeatable = ["DELETE", "GET", "PUT"].contains(request.httpMethod)
    let deadline = ContinuousClock.now + .seconds(20)
    var wait = Duration.milliseconds(500)
    while true {
      let again = ContinuousClock.now + wait <= deadline
      let refusal: Refusal
      do {
        let (value, response) = try await attempt()
        guard let status = (response as? HTTPURLResponse)?.statusCode, !(200..<300).contains(status) else { return value }
        refusal = Refusal(data: value as? Data ?? Data(), response: response)
      } catch let error as Refusal {
        refusal = error
      } catch {
        try Task.checkCancellation()
        guard let error = error as? URLError else { throw error }
        if error.code == .cancelled { throw CancellationError() }
        if error.code == .notConnectedToInternet { throw StudioError.offline }
        guard again, repeatable else { throw StudioError.unreachable }
        try await Task.sleep(for: wait)
        wait = min(wait * 2, .seconds(4))
        continue
      }
      guard again, refusal.fromGateway, repeatable || refusal.status == 503 else { throw refusal.error }
      try await Task.sleep(for: wait)
      wait = min(wait * 2, .seconds(4))
    }
  }

  /// A failure's own words, when Studio gave them.
  static func error(status: Int, data: Data) -> StudioError {
    struct Problem: Decodable { let error, field: String? }
    let problem = try? JSONDecoder().decode(Problem.self, from: data)
    let fallback =
      [502, 503, 504].contains(status) ? "Studio is restarting. Try again in a moment." : "Request failed (\(status))."
    return .refused(status: status, message: problem?.error ?? fallback, field: problem?.field)
  }

  private struct Refusal: Error {
    let data: Data
    let response: URLResponse
    var status: Int { (response as? HTTPURLResponse)?.statusCode ?? 0 }
    var error: StudioError { StudioClient.error(status: status, data: data) }
    /// Whether the gateway answered while Studio restarts. Studio's own answers with these statuses are final.
    var fromGateway: Bool {
      guard [502, 503, 504].contains(status), let response = response as? HTTPURLResponse else { return false }
      return response.value(forHTTPHeaderField: "Retry-After") != nil || response.mimeType?.contains("json") != true
    }
  }
}

/// Reports an upload's progress and keeps the token from following a redirect to another server.
private final class Transfer: NSObject, URLSessionTaskDelegate {
  private let progress: (@Sendable (Double) -> Void)?
  /// Whether the request carries no token, so it may follow a site to its picture host.
  private let roams: Bool

  init(progress: (@Sendable (Double) -> Void)? = nil, roams: Bool = false) {
    self.progress = progress
    self.roams = roams
  }

  func urlSession(
    _: URLSession, task: URLSessionTask, didSendBodyData _: Int64, totalBytesSent sent: Int64,
    totalBytesExpectedToSend total: Int64
  ) {
    if total > 0 { progress?(Double(sent) / Double(total)) }
  }

  func urlSession(
    _: URLSession, task: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest request: URLRequest
  ) async -> URLRequest? {
    let from = task.originalRequest?.url, to = request.url
    return roams && to?.scheme == "https" || from?.scheme == to?.scheme && from?.host() == to?.host() && from?.port == to?.port ? request : nil
  }
}

/// Writes a multipart form to a temporary file, so uploads of any size stream from disk.
private func multipart(_ files: [UploadFile], boundary: String) throws -> URL {
  let form = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try Data().write(to: form)
  do {
    let output = try FileHandle(forWritingTo: form)
    defer { try? output.close() }
    for file in files {
      let name = file.name.replacing("\"", with: "%22").replacing("\r", with: "%0D").replacing("\n", with: "%0A")
      try output.write(
        contentsOf: Data(
          "--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(name)\"\r\nContent-Type: application/octet-stream\r\n\r\n"
            .utf8))
      let input = try FileHandle(forReadingFrom: file.url)
      defer { try? input.close() }
      while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { try output.write(contentsOf: chunk) }
      try output.write(contentsOf: Data("\r\n".utf8))
    }
    try output.write(contentsOf: Data("--\(boundary)--\r\n".utf8))
  } catch {
    try? FileManager.default.removeItem(at: form)
    throw error
  }
  return form
}
