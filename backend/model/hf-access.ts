/**
 * How Studio reaches Hugging Face for model downloads, the way the Hugging Face
 * tools themselves do it:
 *   - a token (HF_TOKEN or HUGGING_FACE_HUB_TOKEN, from the environment or
 *     .env) opens gated repos. It goes to huggingface.co over HTTPS and
 *     nowhere else: not to a mirror, not to the CDN a download redirects to.
 *   - HF_ENDPOINT points downloads at a mirror (hf-mirror.com, a company
 *     proxy) instead of huggingface.co.
 */

import { limitedBody } from "../civitai/access.ts";

const tokenKeys = ["HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"];

/** The credential for Hugging Face downloads, or "". */
export function hfTokenValue(env = process.env) {
  for (const key of tokenKeys) {
    const value = String(env[key] || "").trim();
    if (value) return value;
  }
  return "";
}

/** What a refusal from a Hugging Face repository asks of the administrator. */
export function hfAccessNote(repo: string, env = process.env) {
  const page = `https://huggingface.co/${repo}`;
  return hfTokenValue(env)
    ? `Hugging Face needs access to this gated repository: accept its terms at ${page} with the account the deployment's token belongs to.`
    : `Hugging Face needs a token for this repository: add HF_TOKEN to the deployment and accept its terms at ${page}.`;
}

/** Whether downloads go to a mirror instead of huggingface.co. */
export function hfMirrored(env = process.env) {
  return Boolean(hfEndpoint(env));
}

/** The mirror downloads go to instead of huggingface.co, or null. */
function hfEndpoint(env = process.env) {
  const raw = String(env.HF_ENDPOINT || "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.hostname === "huggingface.co") return null;
    return url;
  } catch {
    return null;
  }
}

/** A catalogue URL, pointed at the mirror when one is set. Only huggingface.co addresses move. */
export function mirroredUrl(value: string | URL, env = process.env) {
  const url = new URL(String(value));
  const mirror = hfEndpoint(env);
  if (!mirror || url.hostname !== "huggingface.co") return url;
  const base = mirror.pathname.replace(/\/+$/, "");
  return new URL(`${mirror.protocol}//${mirror.host}${base}${url.pathname}${url.search}`);
}

/* ------------------------------------------------------------ Fetch */

const redirects = new Set([301, 302, 303, 307, 308]);
export type HfRequest = (url: string | URL, init?: RequestInit) => Promise<Response>;
type RequestOptions = { env?: NodeJS.ProcessEnv; transport?: HfRequest | null };

/**
 * fetch for Hugging Face downloads: mirror and token applied, and
 * redirects followed by hand so the token never leaves huggingface.co.
 * `transport` replaces the network in tests.
 */
export async function hfFetch(
  input: string | URL,
  init: RequestInit = {},
  { env = process.env, transport = null }: RequestOptions = {},
) {
  let url = mirroredUrl(input, env);
  const token = hfTokenValue(env);
  for (let hop = 0; hop <= 10; hop += 1) {
    const headers = new Headers(init.headers || {});
    headers.delete("authorization");
    if (token && url.protocol === "https:" && url.hostname === "huggingface.co")
      headers.set("authorization", `Bearer ${token}`);
    const options: RequestInit = { ...init, headers, redirect: "manual" };
    const response = await (transport || fetch)(url, options);
    const location = response.headers.get("location");
    if (!redirects.has(response.status) || !location) return response;
    await response.body?.cancel().catch(() => {});
    url = new URL(location, url);
  }
  throw new Error("Hugging Face kept redirecting the download.");
}

export type HfFile = { rfilename: string; size?: number; lfs?: { sha256?: string; size?: number } };
type HubRevision = {
  sha?: string;
  siblings?: HfFile[];
  tags?: string[];
  cardData?: { base_model?: string | string[]; description?: string; instance_prompt?: string };
  gated?: boolean | string;
};

/**
 * A Hugging Face repository's revision (`owner/name`, a branch or commit) with its files' blobs,
 * through `request` (hfFetch with the saved token).
 */
export async function hfRevision(
  repo: string,
  revision: string,
  { request = hfFetch }: { request?: HfRequest } = {},
): Promise<HubRevision> {
  const [owner, name] = String(repo).split("/");
  const response = await request(
    `https://huggingface.co/api/models/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/revision/${encodeURIComponent(revision)}?blobs=true`,
    { signal: AbortSignal.timeout(30000) },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      [401, 403].includes(response.status)
        ? hfAccessNote(repo)
        : response.status === 404
          ? "That Hugging Face repository or revision doesn't exist."
          : `Hugging Face metadata is unavailable (HTTP ${response.status}).`,
    );
  }
  return JSON.parse((await limitedBody(response, 8 * 1024 * 1024)).toString());
}
