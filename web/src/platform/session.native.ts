// Native sign-in runs Studio's OpenID Connect login in the system authentication browser, whose
// cookies never reach the app, so Studio hands back a one-time code that the app redeems with its
// PKCE verifier for a session token (RFC 8252).
import { mutationOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { CryptoDigestAlgorithm, digest, getRandomBytes } from "expo-crypto";
import { createURL } from "expo-linking";
import { openAuthSessionAsync } from "expo-web-browser";

import { api } from "../api/client.ts";
import { setSessionToken } from "./credentials.native.ts";
import { disablePush } from "./push.native.ts";

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Resolves false when the user closes the sign-in browser. */
async function signIn() {
  const verifier = base64url(getRandomBytes(32));
  const hashed = await digest(CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(verifier));
  const redirect = createURL("auth");
  // Studio accepts only redirect URIs listed in `auth.native-redirect-uris`, exactly as written.
  const login = api.url("GET /api/auth/login", {
    query: {
      code_challenge: base64url(new Uint8Array(hashed)),
      code_challenge_method: "S256",
      redirect_uri: redirect,
    },
  });
  const result = await openAuthSessionAsync(login, redirect);
  if (result.type !== "success") return false;
  const answer = new URL(result.url).searchParams;
  const code = answer.get("code");
  if (!code) throw new Error(answer.get("error_description") ?? "Could not sign in to Studio");
  const { token } = await api.request("POST /api/auth/token", {
    body: { code, codeVerifier: verifier },
  });
  setSessionToken(token);
  return true;
}

/**
 * Asks Studio to drop this device's push registration and the session while the token still
 * works, then forgets both here even when Studio cannot be reached.
 */
async function signOut() {
  await disablePush().catch(() => {});
  await api.request("POST /api/auth/logout").catch(() => {});
  setSessionToken(null);
}

export function useSignIn() {
  const client = useQueryClient();
  return useMutation(
    mutationOptions({
      mutationFn: signIn,
      onSuccess: (signedIn) => signedIn && client.resetQueries(),
    }),
  );
}

export function useSignOut() {
  const client = useQueryClient();
  return useMutation(
    mutationOptions({ mutationFn: signOut, onSuccess: () => client.resetQueries() }),
  );
}
