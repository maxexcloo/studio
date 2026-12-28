extension StudioClient {
  /// Talks to Studio as a signed-in account.
  public convenience init(_ session: StudioSession) {
    self.init(server: session.server, token: session.token)
  }
}
