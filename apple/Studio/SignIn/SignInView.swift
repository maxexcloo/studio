import AuthenticationServices
import StudioKit
import SwiftUI

/// Connects the app to any Studio: its address first, then however that Studio signs people in.
struct SignInView: View {
  @Environment(AppModel.self) private var app
  @Environment(\.webAuthenticationSession) private var browser
  let notice: String?

  private enum Field { case address, username, password, confirmation }

  @State private var address = ""
  @State private var server: StudioServer?
  @State private var options: HttpapiSignInOptions?
  @State private var username = ""
  @State private var password = ""
  @State private var confirmation = ""
  /// An administrator signing in with a password beside single sign-on.
  @State private var withPassword = false
  @State private var busy = false
  @State private var problem: String?
  @FocusState private var focus: Field?

  private var asksPassword: Bool { options?.mode == "local" || withPassword }

  var body: some View {
    Form {
      Section {
        VStack(spacing: 8) {
          Image(.studioMark)
            .resizable()
            .scaledToFit()
            .frame(width: 72, height: 72)
            .clipShape(.card)
            .accessibilityHidden(true)
          Text(title).font(.title2.bold())
          Text(subtitle)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
      }
      if let message = problem ?? notice {
        Section {
          Label(message, systemImage: "exclamationmark.triangle")
            .foregroundStyle(problem == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red))
        }
      }
      if options == nil { addressFields } else { signInFields }
      Section {
        Button(action: proceed) {
          Group {
            if busy { ProgressView() } else { Text(action).fontWeight(.semibold) }
          }
          .frame(maxWidth: .infinity)
        }
        .prominent(glass: false)
        .controlSize(.large)
        .disabled(busy || !ready)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
        if options != nil {
          VStack(spacing: 12) {
            if options?.mode == "oidc", options?.password == true {
              Button(withPassword ? "Use Single Sign-On" : "Use a Password") {
                withPassword.toggle()
                problem = nil
              }
            }
            Button("Use Another Server") { reset() }
          }
          .buttonStyle(.borderless)
          .frame(maxWidth: .infinity)
          .listRowBackground(Color.clear)
          .disabled(busy)
        }
      }
    }
    .formStyle(.grouped)
    .frame(maxWidth: 480)
    .frame(maxWidth: .infinity)
    #if os(iOS)
      .background(Color(.systemGroupedBackground))
    #endif
    .onAppear {
      address = app.address
      focus = .address
    }
  }

  private var addressFields: some View {
    Section {
      TextField("Server", text: $address, prompt: Text(verbatim: "studio.example.org"))
        .focused($focus, equals: .address)
        .textContentType(.URL)
        .autocorrectionDisabled()
        #if os(iOS)
          .keyboardType(.URL)
          .textInputAutocapitalization(.never)
        #endif
        .submitLabel(.continue)
        .onSubmit(proceed)
        .accessibilityIdentifier("server")
    } footer: {
      Text("The address you open Studio at in a browser.")
    }
  }

  @ViewBuilder private var signInFields: some View {
    if asksPassword {
      Section {
        TextField("Username", text: $username)
          .focused($focus, equals: .username)
          .textContentType(.username)
          .autocorrectionDisabled()
          #if os(iOS)
            .textInputAutocapitalization(.never)
          #endif
          .submitLabel(.next)
          .onSubmit { focus = .password }
        SecureField("Password", text: $password)
          .focused($focus, equals: .password)
          .textContentType(options?.setUp == true ? .newPassword : .password)
          .submitLabel(options?.setUp == true ? .next : .go)
          .onSubmit { if options?.setUp == true { focus = .confirmation } else { proceed() } }
        if options?.setUp == true {
          SecureField("Confirm Password", text: $confirmation)
            .focused($focus, equals: .confirmation)
            .textContentType(.newPassword)
            .submitLabel(.go)
            .onSubmit(proceed)
        }
      } footer: {
        if options?.setUp == true, !confirmation.isEmpty, confirmation != password {
          Text("The passwords don't match.").foregroundStyle(.red)
        } else if options?.setUp == true {
          Text("Use letters, digits, dots, dashes or underscores. Passwords need at least 8 characters.")
        }
      }
    }
  }

  private var title: String {
    guard options != nil else { return "Welcome to Studio" }
    return options?.setUp == true ? "Set Up Studio" : "Welcome Back"
  }

  private var subtitle: String {
    if options?.setUp == true { return "Create the first account. It will be the administrator." }
    return server.map { "Sign in to \($0.name)." } ?? "Connect to your Studio server."
  }

  private var action: String {
    guard options != nil else { return "Continue" }
    return options?.setUp == true ? "Create Account" : "Sign In"
  }

  private var ready: Bool {
    guard options != nil else { return !address.trimmingCharacters(in: .whitespaces).isEmpty }
    guard asksPassword else { return true }
    return !username.isEmpty && !password.isEmpty && (options?.setUp != true || (password.count >= 8 && confirmation == password))
  }

  private func reset() {
    options = nil
    server = nil
    withPassword = false
    problem = nil
    password = ""
    confirmation = ""
    focus = .address
  }

  private func proceed() {
    guard ready, !busy else { return }
    busy = true
    problem = nil
    Task {
      do {
        if options == nil { try await connect() } else { try await signIn() }
      } catch is CancellationError {
      } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
      } catch {
        problem = error.localizedDescription
      }
      busy = false
    }
  }

  private func connect() async throws {
    guard let server = StudioServer(address) else {
      problem = "That isn't an address. Try one like studio.example.org."
      return
    }
    let options = try await StudioClient(server: server).send(API.getSignIn())
    self.server = server
    if options.mode == "single-user" {
      try await app.signIn(to: server, with: .thisComputer)
      return
    }
    self.options = options
    if asksPassword { focus = .username } else { try await signIn() }
  }

  private func signIn() async throws {
    guard let server else { return }
    if asksPassword {
      if options?.setUp == true {
        _ = try await StudioClient(server: server).send(
          API.postSignInSetUp(body: HttpapiCredentialsInput(password: password, username: username)))
        // The account exists now, so trying again only signs in.
        options?.setUp = false
      }
      try await app.signIn(to: server, with: .password(username: username, password: password))
      return
    }
    let signOn = SingleSignOn()
    let callback = try await browser.authenticate(using: signOn.url(for: server), callbackURLScheme: SingleSignOn.scheme)
    try await app.signIn(to: server, with: .singleSignOn(signOn, callback: callback))
  }
}
