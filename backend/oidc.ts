import * as oauth from "oauth4webapi";

const flowLifetimeMs = 10 * 60 * 1000;
// Each client's newest unfinished sign-ins, so one client can't push out another's; past the
// overall ceiling, new sign-ins wait for older ones to finish or expire.
const maxClientFlows = 5;
const maxPendingFlows = 10_000;

export function oidcConfigFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const issuer = String(env.STUDIO_OIDC_ISSUER || "");
  const clientId = String(env.STUDIO_OIDC_CLIENT_ID || "");
  const redirectUri = String(env.STUDIO_OIDC_REDIRECT_URI || "");
  const required = {
    STUDIO_OIDC_ISSUER: issuer,
    STUDIO_OIDC_CLIENT_ID: clientId,
    STUDIO_OIDC_REDIRECT_URI: redirectUri,
  };
  const optional = ["STUDIO_OIDC_CLIENT_SECRET", "STUDIO_OIDC_LABEL"].filter((name) => env[name]);
  const missing = Object.entries(required)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length === 3 && !optional.length) return null;
  // A partial set would quietly turn single sign-on off.
  if (missing.length)
    throw new Error(`Single sign-on is partly configured: set ${missing.join(", ")}.`);
  for (const value of [issuer, redirectUri]) {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
      throw new Error("STUDIO_OIDC_ISSUER and STUDIO_OIDC_REDIRECT_URI must use HTTPS.");
  }
  return {
    issuer,
    clientId,
    clientSecret: String(env.STUDIO_OIDC_CLIENT_SECRET || ""),
    redirectUri,
    label: String(env.STUDIO_OIDC_LABEL || "Single Sign-On").slice(0, 40),
    scopes: "openid email profile",
  };
}

type OidcConfig = NonNullable<ReturnType<typeof oidcConfigFromEnv>>;
type SignInFlow = { nonce: string; verifier: string; client: string; createdAt: number };

export function createOidcClient(
  config: OidcConfig,
  { fetchImpl = fetch, now = () => Date.now() } = {},
) {
  const issuer = new URL(config.issuer);
  const client = { client_id: config.clientId };
  const authenticate = config.clientSecret
    ? oauth.ClientSecretBasic(config.clientSecret)
    : oauth.None();
  const requestOptions = () => ({
    [oauth.customFetch]: fetchImpl,
    [oauth.allowInsecureRequests]: issuer.protocol === "http:",
    signal: AbortSignal.timeout(10_000),
  });
  const flows = new Map<string, SignInFlow>();
  let metadata: { at: number; value: oauth.AuthorizationServer } | undefined;

  async function discover() {
    if (metadata && now() - metadata.at < flowLifetimeMs) return metadata.value;
    const response = await oauth.discoveryRequest(issuer, requestOptions());
    const value = await oauth.processDiscoveryResponse(issuer, response);
    if (value.issuer !== config.issuer)
      throw new Error("The sign-in provider reported a different issuer.");
    metadata = { at: now(), value };
    return value;
  }

  /** A sign-in for `client` (the caller's rate-limit lane), replacing its oldest past its cap. */
  async function start(client = "") {
    const provider = await discover();
    const state = oauth.generateRandomState();
    const nonce = oauth.generateRandomNonce();
    const verifier = oauth.generateRandomCodeVerifier();
    const url = new URL(String(provider.authorization_endpoint));
    if (url.protocol !== "https:" && !(url.protocol === "http:" && issuer.protocol === "http:"))
      throw new Error("The sign-in provider's authorization endpoint must use HTTPS.");
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      scope: config.scopes,
      state,
      nonce,
      code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    }))
      url.searchParams.set(key, value);
    for (const [key, flow] of flows) if (now() - flow.createdAt > flowLifetimeMs) flows.delete(key);
    const own = [...flows].filter(([, flow]) => flow.client === client);
    for (const [key] of own.slice(0, own.length - maxClientFlows + 1)) flows.delete(key);
    if (flows.size >= maxPendingFlows) throw new Error("Too many sign-ins are under way.");
    flows.set(state, { nonce, verifier, client, createdAt: now() });
    return { url: url.href, state };
  }

  async function finish({
    parameters,
    expectedState,
  }: {
    parameters: URLSearchParams | URL;
    expectedState: string;
  }) {
    const provider = await discover();
    const flow = flows.get(expectedState);
    if (!flow || now() - flow.createdAt > flowLifetimeMs)
      throw new Error("This sign-in expired or was started elsewhere. Try again.");

    const callback = oauth.validateAuthResponse(provider, client, parameters, expectedState);
    flows.delete(expectedState);
    const response = await oauth.authorizationCodeGrantRequest(
      provider,
      client,
      authenticate,
      callback,
      config.redirectUri,
      flow.verifier,
      requestOptions(),
    );
    const result = await oauth.processAuthorizationCodeResponse(provider, client, response, {
      expectedNonce: flow.nonce,
    });
    await oauth.validateApplicationLevelSignature(provider, response, requestOptions());
    const claims = oauth.getValidatedIdTokenClaims(result)!;
    return {
      // Stored account links already use this issuer key.
      issuer: config.issuer.replace(/\/+$/, ""),
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email.trim() : "",
      emailVerified: claims.email_verified === true,
    };
  }

  return { start, finish, label: config.label };
}
