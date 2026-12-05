// Native sign-in runs Studio's OpenID Connect login in the system authentication browser, whose
// cookies never reach the app, so Studio hands back a one-time code that the app redeems with its
// PKCE verifier for a session token (RFC 8252).
import { mutationOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { CryptoDigestAlgorithm, digest, getRandomBytes } from "expo-crypto";
import { createURL } from "expo-linking";
import { openAuthSessionAsync } from "expo-web-browser";

import { api, StudioError } from "../api/client.ts";
import { setSessionToken } from "./credentials.native.ts";
import { origin, postJSON } from "./http.native.ts";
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
  const query = new URLSearchParams({
    code_challenge: base64url(new Uint8Array(hashed)),
    redirect_uri: redirect,
  });
  const result = await openAuthSessionAsync(`${origin}/api/auth/login?${query}`, redirect);
  if (result.type !== "success") return false;
  const code = new URL(result.url).searchParams.get("code");
  if (!code) throw new Error("Studio did not return a sign-in code");
  const { token } = await postJSON<{ token: string }>("/api/auth/token", {
    code,
    codeVerifier: verifier,
  });
  setSessionToken(token);
  return true;
}

/** An expired session is already signed out on the server. */
function unlessSignedOut(error: unknown) {
  if (!(error instanceof StudioError && error.status === 401)) throw error;
}

/** Removes this device's push registration while the session can still do so. */
async function signOut() {
  await disablePush().catch(unlessSignedOut);
  await api.request("POST /api/auth/logout").catch(unlessSignedOut);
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
